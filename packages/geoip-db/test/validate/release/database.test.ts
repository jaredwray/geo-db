import { appendFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { inspectDatabase } from "../../../src/validate/release/database.js";
import { fixture, toSchema2 } from "../../export/fixture.js";

let directory: string, path: string;
let expected: Parameters<typeof inspectDatabase>[1];
beforeEach(async () => {
	directory = mkdtempSync(join(tmpdir(), "release-database-test-"));
	path = (await fixture(directory)).path;
	const db = new Database(path);
	const metadata = Object.fromEntries(
		(
			db.prepare("SELECT key,value FROM release_metadata").all() as {
				key: string;
				value: string;
			}[]
		).map((row) => [row.key, row.value]),
	);
	db.close();
	expected = {
		releaseId: metadata.releaseId,
		sqliteSchemaVersion: metadata.sqliteSchemaVersion,
		sourceSetSha256: metadata.sourceSetSha256,
		sources: JSON.parse(metadata.sources),
	};
});
afterEach(() => rmSync(directory, { recursive: true, force: true }));
const mutate = (sql: string) => {
	const db = new Database(path);
	db.exec("PRAGMA ignore_check_constraints=ON");
	db.exec(sql);
	db.close();
};
describe("full canonical database validation", () => {
	it("counts every family and unknown field without treating zero coordinates as missing", () => {
		const result = inspectDatabase(path, expected);
		try {
			expect(result.statistics.locations4.rows).toBe(5);
			expect(result.statistics.locations4.unknown.country.rows).toBe(1);
			expect(result.statistics.locations4.unknown.lat.rows).toBe(2);
			expect(result.statistics.locations4.addresses).toBe("272");
			expect(result.statistics.locations4.unknown.postalCode.rows).toBe(3);
			expect(result.statistics.locations4.unknown.timezone.rows).toBe(3);
			expect(BigInt(result.statistics.asns6.addresses)).toBeGreaterThan(0n);
		} finally {
			result.db.close();
		}
	});
	it("reads a schema 2 release only as schema 2", async () => {
		await toSchema2(path);
		expect(() => inspectDatabase(path, expected)).toThrow(
			"Unexpected public SQLite schema",
		);
		const result = inspectDatabase(path, {
			...expected,
			sqliteSchemaVersion: "2",
		});
		result.db.close();
		expect(result.statistics.locations4.unknown.timezone.rows).toBe(5);
		mutate(
			"UPDATE locations SET postalCode='90012', provenance=json_set(provenance, '$.postalCode', json('[\"dbip\",\"geonames_postal\"]')) WHERE countryCode='US' AND lat IS NOT NULL",
		);
		expect(() =>
			inspectDatabase(path, { ...expected, sqliteSchemaVersion: "2" }),
		).toThrow("without its evidence");
	});
	it("rejects a schema version that this code cannot read", () => {
		mutate("PRAGMA user_version=4");
		expect(() =>
			inspectDatabase(path, { ...expected, sqliteSchemaVersion: "4" }),
		).toThrow("Unexpected public SQLite schema");
	});
	it.each([
		["version", "PRAGMA user_version=1"],
		["extra table", "CREATE TABLE secrets(value TEXT)"],
		["extra column", "ALTER TABLE locations ADD COLUMN private_value TEXT"],
		["view", "CREATE VIEW private_view AS SELECT * FROM locations"],
		[
			"free pages",
			"CREATE TABLE discarded(value BLOB); INSERT INTO discarded VALUES(zeroblob(100000)); DROP TABLE discarded",
		],
		["WAL", "PRAGMA journal_mode=WAL"],
		[
			"release identity",
			"UPDATE release_metadata SET value='wrong' WHERE key='releaseId'",
		],
		[
			"schema metadata",
			"UPDATE release_metadata SET value='1' WHERE key='sqliteSchemaVersion'",
		],
		[
			"extra metadata",
			"INSERT INTO release_metadata VALUES('private','secret')",
		],
		[
			"source set",
			"UPDATE release_metadata SET value='wrong' WHERE key='sourceSetSha256'",
		],
		["sources", "UPDATE release_metadata SET value='[]' WHERE key='sources'"],
		["counts", "UPDATE release_metadata SET value='{}' WHERE key='counts'"],
		[
			"timestamp",
			"UPDATE release_metadata SET value='bad' WHERE key='sourceArchiveCreatedAt'",
		],
		["family", "UPDATE asns SET family=5 WHERE family=4"],
		["empty family", "DELETE FROM asns WHERE family=6"],
		[
			"range overlap",
			"UPDATE locations SET start=x'01000005' WHERE start=x'01000007'",
		],
		[
			"reserved v4",
			"UPDATE locations SET start=x'00000001' WHERE start=x'01000001'",
		],
		[
			"reserved v6",
			"UPDATE asns SET end=x'ff000000000000000000000000000001' WHERE asn=444",
		],
		[
			"unknown country",
			"UPDATE locations SET countryCode='ZZ' WHERE countryCode='US'",
		],
		[
			"unrecognized ASN country",
			"UPDATE asns SET registrationCountryCode='AA' WHERE family=4",
		],
		[
			"padded ASN country",
			"UPDATE asns SET registrationCountryCode=' US' WHERE family=4",
		],
		[
			"macroregion ASN country",
			"UPDATE asns SET registrationCountryCode='EU' WHERE family=4",
		],
		[
			"country name",
			"UPDATE locations SET country='Wrong' WHERE countryCode='US'",
		],
		["latitude", "UPDATE locations SET lat=95 WHERE countryCode='US'"],
		[
			"missing latitude",
			"UPDATE locations SET lat=NULL WHERE countryCode='US'",
		],
		[
			"missing longitude",
			"UPDATE locations SET lng=NULL WHERE countryCode='US'",
		],
		[
			"postal code without provenance",
			"UPDATE locations SET postalCode='00233' WHERE countryCode='GH'",
		],
		[
			"postal code without coordinates",
			"UPDATE locations SET postalCode='90012', provenance=json_set(provenance, '$.postalCode', json('[\"dbip\",\"geonames_postal\"]')) WHERE lat IS NULL",
		],
		[
			"time zone without a matched place",
			"UPDATE locations SET timezone='Africa/Accra', provenance=json_set(provenance, '$.timezone', json('[\"dbip\",\"geonames\"]')) WHERE countryCode='GH'",
		],
		[
			"time zone that is not an IANA name",
			"UPDATE locations SET timezone='Pacific time' WHERE timezone IS NOT NULL",
		],
		[
			"location provenance",
			"UPDATE locations SET provenance='{}' WHERE countryCode='US'",
		],
		["ASN provenance", "UPDATE asns SET sourceIds='[\"dbip\"]' WHERE family=4"],
		["ASN number", "UPDATE asns SET asn=0 WHERE family=4"],
	])("rejects %s before it can support publication", (_name, sql) => {
		mutate(sql);
		expect(() => inspectDatabase(path, expected)).toThrow();
	});
	it("rejects trailing bytes that integrity_check would ignore", () => {
		appendFileSync(path, "private trailing data");
		expect(() => inspectDatabase(path, expected)).toThrow(
			"compact and standalone",
		);
	});
});
