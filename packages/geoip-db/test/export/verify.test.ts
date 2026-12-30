import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import Database from "better-sqlite3";
import * as maxmind from "maxmind";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { exportPublicDatabase } from "../../src/export/build.js";
import type { ExportRecord } from "../../src/export/records.js";
import {
	coalesce,
	databaseType,
	description,
	verifyMMDB,
} from "../../src/export/verify.js";
import * as workers from "../../src/export/worker.js";
import { writeHashedStream } from "../../src/hashed-stream.js";
import { buildEpoch, fixture, mutate, releaseId } from "./fixture.js";

vi.mock("maxmind", async (importOriginal) => {
	const actual = await importOriginal<typeof import("maxmind")>();
	return { ...actual, open: vi.fn(actual.open) };
});
const actualMaxmind =
	await vi.importActual<typeof import("maxmind")>("maxmind");
let directory: string;
let path: string;
let database: Database.Database;
beforeEach(async () => {
	directory = mkdtempSync(join(tmpdir(), "mmdb-parity-"));
	vi.spyOn(console, "log").mockImplementation(() => {});
	const sqlite = await fixture(directory);
	await exportPublicDatabase({
		releaseId,
		buildEpoch,
		sqlite,
		outputDirectory: join(directory, "output"),
	});
	path = join(directory, "output/city.mmdb");
	database = new Database(sqlite.path);
});
afterEach(() => {
	vi.restoreAllMocks();
	vi.mocked(maxmind.open).mockImplementation(actualMaxmind.open);
	database.close();
	rmSync(directory, { recursive: true, force: true });
});

describe("MMDB parity failure gates", () => {
	it("probes every original boundary even when equal neighboring rows merge", async () => {
		const reader = await actualMaxmind.open(path);
		const get = vi.spyOn(reader, "get");
		vi.mocked(maxmind.open).mockResolvedValueOnce(reader);
		await verifyMMDB(database, "city", path, releaseId, buildEpoch);
		expect(get).toHaveBeenCalledWith("1.0.0.6");
		expect(get).toHaveBeenCalledWith("1.0.0.7");
	});
	it("rejects wrong release metadata and corrupt databases", async () => {
		await expect(
			verifyMMDB(database, "city", path, "wrong-release", buildEpoch),
		).rejects.toThrow("metadata mismatch");
		await expect(
			verifyMMDB(
				database,
				"city",
				join(directory, "geonames"),
				releaseId,
				buildEpoch,
			),
		).rejects.toThrow();
	});
	it.each([
		"DELETE FROM locations",
		"UPDATE locations SET country='Different country' WHERE family=4",
		"UPDATE locations SET end=x'0100000B' WHERE family=4 AND start=x'01000007'",
	])(
		"rejects extra, changed, or differently bounded networks: %s",
		async (sql) => {
			database.exec(sql);
			await expect(
				verifyMMDB(database, "city", path, releaseId, buildEpoch),
			).rejects.toThrow("coverage differs");
		},
	);
	it("rejects missing canonical ranges after otherwise correct coverage", async () => {
		database.exec(
			"INSERT INTO locations SELECT  country,countryCode,region,city,lat,lng,postalCode,timezone,geonameId,provenance,6,x'30010000000000000000000000000001',x'30010000000000000000000000000002' FROM locations WHERE family=6 LIMIT 1",
		);
		await expect(
			verifyMMDB(database, "city", path, releaseId, buildEpoch),
		).rejects.toThrow("missing canonical");
	});
	it("fails when the Node reader disagrees with the independent decoded records", async () => {
		vi.mocked(maxmind.open).mockImplementationOnce(async (...args) => {
			const reader = await actualMaxmind.open(...args);
			vi.spyOn(reader, "get").mockReturnValue(null);
			return reader;
		});
		await expect(
			verifyMMDB(database, "city", path, releaseId, buildEpoch),
		).rejects.toThrow("lookup mismatch");
	});
	it("checks metadata independently in the Go reader", async () => {
		vi.spyOn(workers, "worker").mockImplementationOnce(
			async (_args, _input, consume) =>
				consume(
					Readable.from([`${JSON.stringify({ DatabaseType: "wrong" })}\n`]),
				),
		);
		await expect(
			verifyMMDB(database, "city", path, releaseId, buildEpoch),
		).rejects.toThrow();
	});
	it("reports empty coverage accurately so the caller can reject an empty family", async () => {
		database.exec("DELETE FROM locations");
		const empty = join(directory, "empty.mmdb");
		await workers.worker(
			["build"],
			Readable.from([
				`${JSON.stringify({
					schemaVersion: "1",
					databaseType: databaseType("city"),
					releaseId,
					buildEpoch,
				})}\n`,
			]),
			(stream) => writeHashedStream(stream, empty),
		);
		const result = await verifyMMDB(
			database,
			"city",
			empty,
			releaseId,
			buildEpoch,
		);
		expect(result).toMatchObject({
			networks: 0,
			lookups: 0,
			addressesV4: "0",
			addressesV6: "0",
		});
	});
	it("checks full-width last addresses without inventing a tail gap", async () => {
		const sqlite = await mutate(
			database.name,
			"UPDATE locations SET end=x'FFFFFFFF' WHERE family=4 AND start=x'C000000A'; UPDATE locations SET end=x'FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF' WHERE family=6 AND start=x'20020808080800000000000000000001'",
			true,
		);
		const result = await exportPublicDatabase({
			releaseId,
			buildEpoch,
			sqlite,
			outputDirectory: join(directory, "last"),
		});
		expect(BigInt(result.parity.city.addressesV6)).toBeGreaterThan(1n << 127n);
	});
});

describe("coverage normalization", () => {
	it("coalesces only adjacent equal records and rejects overlapping or reversed families", async () => {
		const one: ExportRecord = {
			family: 4,
			start: 1n,
			end: 3n,
			data: { country: { iso_code: "US" } },
		};
		expect(await Array.fromAsync(coalesce([]))).toEqual([]);
		expect(
			await Array.fromAsync(coalesce([one, { ...one, start: 4n, end: 8n }])),
		).toEqual([{ ...one, end: 8n }]);
		await expect(
			Array.fromAsync(coalesce([one, { ...one, start: 3n, end: 5n }])),
		).rejects.toThrow("overlapping");
		await expect(
			Array.fromAsync(coalesce([{ ...one, family: 6 }, one])),
		).rejects.toThrow("unordered");
		expect(description("asn", "release")).toContain(
			"NetInfo-ASN; release=release;",
		);
	});
});
