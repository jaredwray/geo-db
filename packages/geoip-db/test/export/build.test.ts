import {
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { Reader as GeoIPReader } from "@maxmind/geoip2-node";
import Database from "better-sqlite3";
import { open } from "maxmind";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	ExportFailure,
	type ExportOptions,
	exportPublicDatabase,
} from "../../src/export/build.js";
import * as gzip from "../../src/export/gzip.js";
import { asnRecord, cityRecord } from "../../src/export/records.js";
import * as verify from "../../src/export/verify.js";
import { exporterPath } from "../../src/export/worker.js";
import { snapshotFile } from "../../src/sources/snapshot.js";
import { buildEpoch, fixture, hash, mutate, releaseId } from "./fixture.js";

let directory: string;
let options: ExportOptions;
beforeEach(async () => {
	directory = mkdtempSync(join(tmpdir(), "mmdb-export-"));
	vi.spyOn(console, "log").mockImplementation(() => {});
	options = {
		releaseId,
		buildEpoch,
		sqlite: await fixture(directory),
		outputDirectory: join(directory, "output"),
	};
});
afterEach(() => {
	vi.restoreAllMocks();
	rmSync(directory, { recursive: true, force: true });
});

describe("SQLite to MMDB export", () => {
	it("builds deterministic City, ASN and gzip artifacts with complete two-reader parity", async () => {
		const result = await exportPublicDatabase(options);
		expect(readdirSync(options.outputDirectory).sort()).toEqual([
			"asn.mmdb",
			"city.mmdb",
			"database.sqlite.gz",
			"export.json",
		]);
		expect(statSync(options.outputDirectory).mode & 0o777).toBe(0o700);
		for (const artifact of Object.values(result.artifacts)) {
			const bytes = readFileSync(join(options.outputDirectory, artifact.name));
			expect({ bytes: bytes.length, sha256: hash(bytes) }).toEqual({
				bytes: artifact.bytes,
				sha256: artifact.sha256,
			});
		}
		expect(
			gunzipSync(
				readFileSync(join(options.outputDirectory, "database.sqlite.gz")),
			),
		).toEqual(readFileSync(options.sqlite.path));
		expect(result.input.sha256).toBe(options.sqlite.sha256);
		const executable = await snapshotFile(exporterPath);
		expect(result.toolchain).toMatchObject({
			go: "go1.26.12",
			modules: {
				"github.com/maxmind/mmdbwriter": "v1.2.0",
				"github.com/oschwald/maxminddb-golang/v2": "v2.9.1",
			},
			executable: { sha256: executable.sha256, bytes: executable.bytes },
		});
		expect(result.parity.city.networks).toBeGreaterThan(0);
		expect(result.parity.asn.readers).toEqual([
			"maxmind@5.1.0/mmdb-lib@3.0.3",
			"maxminddb-golang/v2@2.9.1",
		]);
		expect(result.timingsMs.total).toBeGreaterThan(0);
		expect(
			JSON.parse(
				readFileSync(join(options.outputDirectory, "export.json"), "utf8"),
			),
		).toEqual(result);
		const repeat = await exportPublicDatabase({
			...options,
			outputDirectory: join(directory, "repeat"),
		});
		expect(repeat.artifacts).toEqual(result.artifacts);
		const city = await open(join(options.outputDirectory, "city.mmdb"));
		const asn = await open(join(options.outputDirectory, "asn.mmdb"));
		expect(city.metadata.databaseType).toBe("geo-db-City");
		expect(asn.metadata.databaseType).toBe("geo-db-ASN");
		expect(city.get("1.0.0.1")).toMatchObject({
			city: { names: { en: "Los Angeles" } },
			country: { iso_code: "US" },
			location: {
				latitude: 34.05223,
				longitude: -118.24368,
				time_zone: "America/Los_Angeles",
			},
			postal: { code: "90012" },
		});
		expect(city.get("1.0.0.10")).toEqual(city.get("1.0.0.1"));
		expect(city.get("1.0.0.11")).toBeNull();
		expect(asn.get("1.0.0.3")).toMatchObject({ autonomous_system_number: 123 });
		expect(asn.get("1.0.0.4")).toMatchObject({ autonomous_system_number: 456 });
		expect(asn.get("1.0.0.11")).toMatchObject({
			autonomous_system_number: 456,
		});
		expect(city.get("2.0.0.0")).toEqual({});
		// The record omits an unknown time zone and an unknown postal code.
		expect(city.get("9.0.0.1")).toEqual({
			country: { iso_code: "GH", names: { en: "Ghana" } },
			city: { names: { en: "Zero Place" } },
			location: { latitude: 0, longitude: 0 },
		});
		expect(asn.get("9.0.0.1")).toEqual({
			autonomous_system_number: 4294967295,
		});
		expect(city.get("192.0.0.9")).toMatchObject({
			country: { iso_code: "US" },
		});
		expect(city.get("192.0.0.8")).toBeNull();
		expect(asn.get("2001::1")).toMatchObject({ autonomous_system_number: 111 });
		expect(asn.get("2002:808:808::1")).toMatchObject({
			autonomous_system_number: 444,
		});
		expect(asn.get("::ffff:8.8.8.8")).toBeNull();
		expect(city.get("::1:0:0")).toMatchObject({ country: { iso_code: "US" } });
		expect(asn.get("::1:0:1")).toMatchObject({ autonomous_system_number: 555 });
		expect(asn.get("::1:0:2")).toBeNull();
		expect(asn.get("2001:4860::ffff:ffff:ffff:fffe")).toMatchObject({
			autonomous_system_number: 333,
		});
		expect(asn.get("2001:4860:0:1::1")).toMatchObject({
			autonomous_system_number: 333,
		});
		const typed = await GeoIPReader.open(
			join(options.outputDirectory, "city.mmdb"),
		);
		const location = typed.city("1.0.0.1");
		expect(location.city?.names?.en).toBe("Los Angeles");
		expect(location.location?.timeZone).toBe("America/Los_Angeles");
		expect(location.postal?.code).toBe("90012");
		const typedAsn = await GeoIPReader.open(
			join(options.outputDirectory, "asn.mmdb"),
		);
		expect(typedAsn.asn("1.0.0.3").autonomousSystemNumber).toBe(123);
	});
	it("binds MMDB timestamps to the frozen build epoch", async () => {
		const first = await exportPublicDatabase(options);
		const second = await exportPublicDatabase({
			...options,
			buildEpoch: buildEpoch + 1,
			outputDirectory: join(directory, "later"),
		});
		expect(first.artifacts.city.sha256).not.toBe(second.artifacts.city.sha256);
		expect(first.artifacts.sqlite).toEqual(second.artifacts.sqlite);
	});
	it("rejects existing destinations and invalid identifiers before writing", async () => {
		await exportPublicDatabase(options);
		const marker = readFileSync(join(options.outputDirectory, "export.json"));
		await expect(exportPublicDatabase(options)).rejects.toThrow("EEXIST");
		expect(readFileSync(join(options.outputDirectory, "export.json"))).toEqual(
			marker,
		);
		await expect(
			exportPublicDatabase({ ...options, releaseId: "../bad" }),
		).rejects.toThrow();
		await expect(
			exportPublicDatabase({ ...options, buildEpoch: 0 }),
		).rejects.toThrow();
	});
	it.each(["missing", "digest", "size", "corrupt"])(
		"retains private failure evidence for %s input",
		async (kind) => {
			if (kind === "missing") options.sqlite.path = join(directory, "missing");
			if (kind === "digest") options.sqlite.sha256 = "0".repeat(64);
			if (kind === "size") options.sqlite.bytes++;
			if (kind === "corrupt") {
				writeFileSync(options.sqlite.path, "not sqlite");
				options.sqlite = {
					path: options.sqlite.path,
					...(await snapshotFile(options.sqlite.path)),
				};
			}
			const error = await exportPublicDatabase(options).catch((error) => error);
			expect(error).toBeInstanceOf(ExportFailure);
			expect(error.directory).toBe(options.outputDirectory);
			expect(readdirSync(options.outputDirectory)).not.toContain("export.json");
		},
	);
	it.each([
		["PRAGMA user_version=2", false, "schema 3"],
		["CREATE TABLE raw_private (secret TEXT)", false, "schema 3"],
		[
			"UPDATE release_metadata SET value='other' WHERE key='releaseId'",
			false,
			"identity",
		],
		[
			"UPDATE release_metadata SET value='1' WHERE key='sqliteSchemaVersion'",
			false,
			"identity",
		],
		[
			"UPDATE release_metadata SET value='{}' WHERE key='counts'",
			false,
			"counts",
		],
		["DELETE FROM asns WHERE family=6", true, "counts"],
		[
			"UPDATE release_metadata SET value='bad' WHERE key='sourceSetSha256'",
			false,
			"Invalid string",
		],
		[
			"UPDATE locations SET end=x'01000020' WHERE family=4 AND start=x'01000001'",
			false,
			"Overlapping",
		],
		[
			"UPDATE locations SET start=x'00000000000000000000000000000002',end=x'00000000000000000000000000000003' WHERE family=6 AND start=x'20010000000000000000000000000001'",
			false,
			"subtree",
		],
		[
			"UPDATE asns SET start=x'000000000000000000000000FFFFFFFF',end=x'00000000000000000000000100000000' WHERE family=6 AND start=x'20010000000000000000000000000001'",
			false,
			"subtree",
		],
	] as const)(
		"rejects changed canonical data: %s",
		async (sql, counts, message) => {
			options.sqlite = await mutate(options.sqlite.path, sql, counts);
			await expect(exportPublicDatabase(options)).rejects.toThrow(message);
			expect(readdirSync(options.outputDirectory)).not.toContain("export.json");
			expect(readdirSync(options.outputDirectory)).not.toContain("city.mmdb");
		},
	);
	it("keeps the verified copy stable if the caller replaces the original", async () => {
		const original = verify.verifyMMDB;
		vi.spyOn(verify, "verifyMMDB").mockImplementationOnce(async (...args) => {
			writeFileSync(options.sqlite.path, "changed");
			return original(...args);
		});
		const result = await exportPublicDatabase(options);
		expect(
			await gzip.verifyGzip(
				join(options.outputDirectory, "database.sqlite.gz"),
			),
		).toEqual({ sha256: options.sqlite.sha256, bytes: options.sqlite.bytes });
		expect(result.input.sha256).toBe(options.sqlite.sha256);
	});
	it("refuses completion if gzip does not round-trip", async () => {
		vi.spyOn(gzip, "verifyGzip").mockResolvedValueOnce({
			sha256: "0".repeat(64),
			bytes: 1,
		});
		await expect(exportPublicDatabase(options)).rejects.toThrow("round-trip");
		expect(readdirSync(options.outputDirectory)).not.toContain("export.json");
	});
	it("propagates gzip input and decompression failures", async () => {
		await expect(
			gzip.gzipSQLite(join(directory, "missing"), join(directory, "bad.gz")),
		).rejects.toThrow();
		writeFileSync(join(directory, "bad.gz"), "not gzip");
		await expect(gzip.verifyGzip(join(directory, "bad.gz"))).rejects.toThrow();
	});
	it("omits unknown fields and refuses half coordinates", () => {
		const db = new Database(options.sqlite.path);
		const row = db
			.prepare("SELECT * FROM locations WHERE family=4 LIMIT 1")
			.get() as Parameters<typeof cityRecord>[0];
		db.close();
		expect(() => cityRecord({ ...row, lat: null, lng: 1 })).toThrow(
			"Incomplete",
		);
		expect(() => cityRecord({ ...row, lat: 1, lng: null })).toThrow(
			"Incomplete",
		);
		expect(
			cityRecord({
				...row,
				countryCode: null,
				country: null,
				region: null,
				city: null,
				geonameId: 42,
				lat: null,
				lng: null,
				postalCode: null,
				timezone: null,
			}),
		).toEqual({ city: { geoname_id: 42 } });
		expect(
			asnRecord({
				asn: 123,
				organization: null,
				registrationCountryCode: null,
			} as Parameters<typeof asnRecord>[0]),
		).toEqual({ autonomous_system_number: 123 });
	});
});
