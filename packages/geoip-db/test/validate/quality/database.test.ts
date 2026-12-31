import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openQualityDatabase } from "../../../src/validate/quality/database.js";
import { fixture, toSchema2 } from "../../export/fixture.js";

let directory: string;
let path: string;
beforeEach(async () => {
	directory = mkdtempSync(join(tmpdir(), "quality-database-test-"));
	path = (await fixture(directory)).path;
});
afterEach(() => {
	vi.restoreAllMocks();
	rmSync(directory, { recursive: true, force: true });
});

describe("canonical benchmark lookup", () => {
	it("uses exact boundaries, independent ASN ranges, physical country, and zero coordinates", () => {
		const reader = openQualityDatabase(path);
		try {
			expect(reader.releaseId).toBe("test-export");
			expect(reader.lookup("0.0.0.0")).toEqual({
				found: false,
				country: null,
				region: null,
				city: null,
				asn: null,
				coordinates: null,
			});
			expect(reader.lookup("1.0.0.4")).toMatchObject({
				found: true,
				country: "US",
				asn: 456,
				city: "Los Angeles",
			});
			expect(reader.lookup("1.0.0.10").found).toBe(true);
			expect(reader.lookup("1.0.0.11")).toMatchObject({
				found: false,
				asn: 456,
			});
			expect(reader.lookup("2.0.0.1")).toMatchObject({
				found: true,
				country: null,
				region: null,
				city: null,
				coordinates: null,
			});
			expect(reader.lookup("8.8.8.8")).toMatchObject({
				found: false,
				asn: 15169,
			});
			expect(reader.lookup("9.0.0.1")).toMatchObject({
				found: true,
				coordinates: { lat: 0, lng: 0 },
				asn: 4294967295,
			});
			expect(reader.lookup("2001:4860::3")).toMatchObject({
				found: true,
				country: "GB",
				asn: 222,
			});
			expect(reader.lookup("2001:4860::4")).toMatchObject({
				found: false,
				asn: null,
			});
			expect(reader.lookup("2001:4860:0:1::1")).toMatchObject({
				found: false,
				asn: 333,
			});
			expect(reader.lookup("2001:4860:0:1::2")).toMatchObject({
				found: false,
				asn: null,
			});
			expect(() => reader.lookup("bad-address")).toThrow(
				"Invalid benchmark IP",
			);
		} finally {
			reader.close();
		}
	});
	it("reads the schema 2 database of an earlier release", async () => {
		await toSchema2(path);
		const reader = openQualityDatabase(path);
		expect(reader.lookup("1.0.0.1")).toMatchObject({
			country: "US",
			city: "Los Angeles",
		});
		reader.close();
	});
	it.each([
		"PRAGMA user_version=1",
		"CREATE TABLE private_data(secret TEXT)",
		"DELETE FROM release_metadata WHERE key='releaseId'",
	])("rejects an invalid public schema/identity and closes it: %s", (sql) => {
		const db = new Database(path);
		db.exec(sql);
		db.close();
		const close = vi.spyOn(Database.prototype, "close");
		expect(() => openQualityDatabase(path)).toThrow();
		expect(close).toHaveBeenCalledOnce();
	});
	it("rejects a corrupt database rather than returning missing locations", () => {
		writeFileSync(path, "corrupt SQLite bytes");
		expect(() => openQualityDatabase(path)).toThrow();
	});
	it("rejects integrity failures before looking up observations", () => {
		const db = new Database(path);
		db.exec(
			"PRAGMA foreign_keys=OFF; ALTER TABLE asns ADD COLUMN ref TEXT REFERENCES release_metadata(key); UPDATE asns SET ref='missing-key'",
		);
		db.close();
		expect(() => openQualityDatabase(path)).toThrow(
			"SQLite integrity check failed",
		);
	});
	it.each(["lat", "lng"])(
		"rejects incomplete coordinate pairs even in an altered schema: %s",
		(column) => {
			const db = new Database(path);
			db.exec(
				`CREATE TABLE replacement AS SELECT * FROM locations; DROP TABLE locations; ALTER TABLE replacement RENAME TO locations; UPDATE locations SET ${column}=NULL WHERE countryCode='US'`,
			);
			db.close();
			const reader = openQualityDatabase(path);
			try {
				expect(() => reader.lookup("1.0.0.1")).toThrow(
					"Incomplete canonical coordinates",
				);
			} finally {
				reader.close();
			}
		},
	);
});
