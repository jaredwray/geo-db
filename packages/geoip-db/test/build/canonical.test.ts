import { Readable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../src/derive/timezone.js", () => ({
	lookupTimezone: vi.fn().mockReturnValue("America/New_York"),
}));

vi.mock("../../src/derive/geonameId.js", () => ({
	createGeonameIdResolver: vi.fn().mockReturnValue({
		resolve: vi.fn().mockReturnValue(5128581),
	}),
}));

vi.mock("../../src/derive/cityAliases.js", () => ({
	createCityAliasResolver: vi.fn().mockReturnValue({
		resolve: vi.fn().mockReturnValue(["Mountain View City"]),
	}),
}));

vi.mock("../../src/derive/postalCode.js", () => ({
	createPostalCodeResolver: vi.fn().mockReturnValue({
		resolve: vi.fn().mockReturnValue("94043"),
	}),
}));

const { buildCanonical, enrichRecord } = await import(
	"../../src/build/canonical.js"
);
const { lookupTimezone } = await import("../../src/derive/timezone.js");

import { close, open } from "../../src/db.js";
import { createInMemoryAsnResolver } from "../../src/derive/asn.js";
import { toUint32 } from "../../src/ip/ipv4.js";
import { to16ByteBEBuffer } from "../../src/ip/ipv6.js";

/** Create a readable stream from CSV rows */
function csvStream(rows: string[][]): NodeJS.ReadableStream {
	const csvContent = rows.map((r) => r.join(",")).join("\n");
	return Readable.from([csvContent]);
}

/** Build a CSV row for an IPv4 range: startIp, endIp, continent, country, region, city, lat, lng */
function v4Row(
	startIp: string,
	endIp: string,
	country: string,
	region: string,
	city: string,
	lat: number,
	lng: number,
): string[] {
	return [startIp, endIp, "", country, region, city, String(lat), String(lng)];
}

/** Build a CSV row for an IPv6 range */
function v6Row(
	startIp: string,
	endIp: string,
	country: string,
	region: string,
	city: string,
	lat: number,
	lng: number,
): string[] {
	return [startIp, endIp, "", country, region, city, String(lat), String(lng)];
}

const mockAsnResolver = {
	resolveV4: vi.fn().mockReturnValue({
		asn: 15169,
		asnOrg: "GOOGLE",
		asnCountry: "US",
		networkType: "hosting",
	}),
	resolveV6: vi.fn().mockReturnValue({
		asn: 15169,
		asnOrg: "GOOGLE",
		asnCountry: "US",
		networkType: "hosting",
	}),
};

describe("buildCanonical", () => {
	let db: ReturnType<typeof open>;

	it("never locates rows inside special-purpose address space", async () => {
		const run = await buildCanonical(db, {
			csvStream: csvStream([
				v4Row("10.0.0.0", "10.255.255.255", "US", "", "", 0, 0),
				v4Row("192.0.2.0", "192.0.2.255", "US", "", "", 0, 0),
				v6Row(
					"2001:db8::",
					"2001:db8:ffff:ffff:ffff:ffff:ffff:ffff",
					"US",
					"",
					"",
					0,
					0,
				),
				v4Row("198.41.0.0", "198.41.0.255", "US", "", "", 0, 0),
			]),
			enrichTimezone: false,
			enrichGeonameId: false,
			enrichCityAliases: false,
			enrichPostalCode: false,
			enrichAsn: false,
		});
		expect(run.status).toBe("completed");
		expect(run.recordsProcessed).toBe(1);
		expect(run.recordsSkipped).toBe(3);
		expect(
			db
				.prepare(
					"SELECT recordsProcessed, recordsSkipped FROM ingest_runs WHERE id = ?",
				)
				.get(run.id),
		).toEqual({ recordsProcessed: 1, recordsSkipped: 3 });
		expect(
			db.prepare('SELECT start, "end" FROM geoip_v4_ranges').all(),
		).toEqual([
			{ start: toUint32("198.41.0.0"), end: toUint32("198.41.0.255") },
		]);
		expect(
			db.prepare("SELECT COUNT(*) AS count FROM geoip_v6_ranges").get(),
		).toEqual({ count: 0 });
	});

	it("keeps only the global part of a row that crosses into special-purpose space", async () => {
		// Shared address space (100.64.0.0/10) begins inside this row.
		const run = await buildCanonical(db, {
			csvStream: csvStream([
				v4Row("100.0.0.0", "100.127.255.255", "US", "", "", 0, 0),
			]),
			enrichTimezone: false,
			enrichGeonameId: false,
			enrichCityAliases: false,
			enrichPostalCode: false,
			enrichAsn: false,
		});
		expect(run.status).toBe("completed");
		expect(run.recordsProcessed).toBe(1);
		expect(run.recordsSkipped).toBe(0);
		expect(
			db.prepare('SELECT start, "end" FROM geoip_v4_ranges').all(),
		).toEqual([
			{ start: toUint32("100.0.0.0"), end: toUint32("100.63.255.255") },
		]);
	});

	it("splits a row that spans a special-purpose block into its global pieces", async () => {
		const run = await buildCanonical(db, {
			csvStream: csvStream([
				v4Row(
					"192.0.1.0",
					"192.0.3.255",
					"DE",
					"Berlin",
					"Berlin",
					52.52,
					13.405,
				),
				v6Row(
					"2001:db7::",
					"2001:db9::",
					"DE",
					"Berlin",
					"Berlin",
					52.52,
					13.405,
				),
			]),
			enrichTimezone: false,
			enrichGeonameId: false,
			enrichCityAliases: false,
			enrichPostalCode: false,
			enrichAsn: false,
		});
		expect(run.status).toBe("completed");
		expect(run.recordsProcessed).toBe(4);
		expect(run.recordsSkipped).toBe(0);
		expect(
			db
				.prepare(
					'SELECT start, "end", city FROM geoip_v4_ranges ORDER BY start',
				)
				.all(),
		).toEqual([
			{
				start: toUint32("192.0.1.0"),
				end: toUint32("192.0.1.255"),
				city: "Berlin",
			},
			{
				start: toUint32("192.0.3.0"),
				end: toUint32("192.0.3.255"),
				city: "Berlin",
			},
		]);
		expect(
			db
				.prepare(
					'SELECT hex(startBin) AS start, hex(endBin) AS "end" FROM geoip_v6_ranges ORDER BY startBin',
				)
				.all(),
		).toEqual([
			{
				start: to16ByteBEBuffer("2001:db7::").toString("hex").toUpperCase(),
				end: to16ByteBEBuffer("2001:db7:ffff:ffff:ffff:ffff:ffff:ffff")
					.toString("hex")
					.toUpperCase(),
			},
			{
				start: to16ByteBEBuffer("2001:db9::").toString("hex").toUpperCase(),
				end: to16ByteBEBuffer("2001:db9::").toString("hex").toUpperCase(),
			},
		]);
	});

	it("does not spread the first address's ASN across a location range", async () => {
		const result = {
			asn: 64512,
			asnOrg: "Example",
			asnCountry: "US",
			networkType: "",
		};
		const asnResolver = createInMemoryAsnResolver(
			[
				{
					start: toUint32("198.41.0.0"),
					end: toUint32("198.41.0.127"),
					result,
				},
			],
			[
				{
					startBin: to16ByteBEBuffer("2001:4860::"),
					endBin: to16ByteBEBuffer("2001:4860::7f"),
					result,
				},
			],
		);
		const run = await buildCanonical(db, {
			asnResolver,
			csvStream: csvStream([
				v4Row(
					"198.41.0.0",
					"198.41.0.255",
					"DE",
					"Berlin",
					"Berlin",
					52.52,
					13.405,
				),
				v6Row(
					"2001:4860::",
					"2001:4860::ff",
					"DE",
					"Berlin",
					"Berlin",
					52.52,
					13.405,
				),
			]),
			enrichTimezone: false,
			enrichGeonameId: false,
			enrichCityAliases: false,
			enrichPostalCode: false,
		});
		expect(run.status).toBe("completed");
		for (const table of ["geoip_v4_ranges", "geoip_v6_ranges"]) {
			expect(
				db
					.prepare(`SELECT country, asn, asnOrg, asnCountry FROM ${table}`)
					.get(),
			).toEqual({ country: "DE", asn: 0, asnOrg: "", asnCountry: "" });
		}
	});

	it("persists physical location independently of hosting registration for both families", async () => {
		const run = await buildCanonical(db, {
			csvStream: csvStream([
				v4Row(
					"198.41.0.0",
					"198.41.0.255",
					"DE",
					"Berlin",
					"Berlin",
					52.52,
					13.405,
				),
				v6Row(
					"2001:4860::",
					"2001:4860::ff",
					"DE",
					"Berlin",
					"Berlin",
					52.52,
					13.405,
				),
			]),
			asnResolver: mockAsnResolver,
			enrichTimezone: false,
			enrichGeonameId: false,
			enrichCityAliases: false,
			enrichPostalCode: false,
		});
		expect(run.status).toBe("completed");
		expect(run.recordsProcessed).toBe(2);
		for (const table of ["geoip_v4_ranges", "geoip_v6_ranges"]) {
			expect(
				db
					.prepare(
						`SELECT country, region, city, lat, lng, asnCountry, networkType, locationConfidence FROM ${table}`,
					)
					.get(),
			).toEqual({
				country: "DE",
				region: "Berlin",
				city: "Berlin",
				lat: 52.52,
				lng: 13.405,
				asnCountry: "US",
				networkType: "hosting",
				locationConfidence: "",
			});
		}
	});

	beforeEach(() => {
		db = open(":memory:");
		vi.clearAllMocks();
	});

	afterEach(() => {
		if (db?.open) close(db);
		vi.restoreAllMocks();
	});

	it("should build canonical collections with enrichment", async () => {
		// Seed alternate names so the alias resolver activates
		db.prepare(
			"INSERT INTO geonames_alternate_names (alternateNameId, geonameId, isoLanguage, alternateName, isPreferredName, isShortName, isColloquial, isHistoric) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
		).run(1, 5128581, "en", "Mountain View City", 0, 0, 0, 0);

		const stream = csvStream([
			v4Row(
				"8.8.8.0",
				"8.8.8.255",
				"US",
				"California",
				"Mountain View",
				37.386,
				-122.0838,
			),
			v4Row(
				"1.0.0.0",
				"1.0.0.255",
				"AU",
				"Queensland",
				"Brisbane",
				-27.47,
				153.02,
			),
			v4Row(
				"8.8.9.0",
				"8.8.9.255",
				"US",
				"California",
				"Mountain View",
				37.386,
				-122.0838,
			),
			v6Row(
				"2001:4860::",
				"2001:4860:ffff:ffff:ffff:ffff:ffff:ffff",
				"JP",
				"Tokyo",
				"Tokyo",
				35.6762,
				139.6503,
			),
		]);

		const run = await buildCanonical(db, {
			batchSize: 10,
			asnResolver: mockAsnResolver,
			csvStream: stream,
		});

		expect(run.status).toBe("completed");
		expect(run.recordsProcessed).toBe(4);

		const v4Rows = db.prepare("SELECT * FROM geoip_v4_ranges").all() as Record<
			string,
			unknown
		>[];
		expect(v4Rows).toHaveLength(3);
		expect(v4Rows[0].timezone).toBe("America/New_York");
		expect(v4Rows[0].geonameId).toBe(5128581);
		expect(JSON.parse(v4Rows[0].cityAliases as string)).toEqual([
			"Mountain View City",
		]);

		const v6Rows = db.prepare("SELECT * FROM geoip_v6_ranges").all();
		expect(v6Rows).toHaveLength(1);
	});

	it("should skip timezone enrichment when disabled", async () => {
		const stream = csvStream([
			v4Row(
				"8.8.8.0",
				"8.8.8.255",
				"US",
				"California",
				"Mountain View",
				37.386,
				-122.0838,
			),
		]);

		const run = await buildCanonical(db, {
			batchSize: 10,
			enrichTimezone: false,
			asnResolver: mockAsnResolver,
			csvStream: stream,
		});

		expect(run.status).toBe("completed");
		expect(lookupTimezone).not.toHaveBeenCalled();
	});

	it("should skip geonameId enrichment when disabled", async () => {
		const stream = csvStream([
			v4Row(
				"8.8.8.0",
				"8.8.8.255",
				"US",
				"California",
				"Mountain View",
				37.386,
				-122.0838,
			),
		]);

		const run = await buildCanonical(db, {
			batchSize: 10,
			enrichGeonameId: false,
			asnResolver: mockAsnResolver,
			csvStream: stream,
		});

		expect(run.status).toBe("completed");
		expect(run.recordsProcessed).toBe(1);
	});

	it("should handle errors gracefully", async () => {
		const run = await buildCanonical(db, {});

		expect(run.status).toBe("failed");
		expect(run.errors.length).toBeGreaterThan(0);
	});

	it("should handle non-Error throws", async () => {
		const origPrepare = db.prepare.bind(db);
		let callCount = 0;
		vi.spyOn(db, "prepare").mockImplementation((sql: string) => {
			callCount++;
			if (callCount === 3) {
				throw "string error value";
			}

			return origPrepare(sql);
		});

		const stream = csvStream([
			v4Row(
				"8.8.8.0",
				"8.8.8.255",
				"US",
				"California",
				"Mountain View",
				37.386,
				-122.0838,
			),
		]);

		const run = await buildCanonical(db, {
			asnResolver: mockAsnResolver,
			csvStream: stream,
		});

		expect(run.status).toBe("failed");
		expect(run.errors[0]).toContain("string error value");
	});

	it("fails the run when the source stream errors instead of crashing", async () => {
		const stream = new Readable({
			read() {
				this.push("198.41.0.0,198.41.0.255,NA,US,,Example,0,0\n");
				this.destroy(new Error("disk read failed"));
			},
		});
		const run = await buildCanonical(db, {
			csvStream: stream,
			enrichTimezone: false,
			enrichGeonameId: false,
			enrichCityAliases: false,
			enrichPostalCode: false,
		});
		expect(run.status).toBe("failed");
		expect(run.errors).toEqual(["disk read failed"]);
	});

	it("should use timezone cache for same coordinates", async () => {
		const stream = csvStream([
			v4Row(
				"8.8.8.0",
				"8.8.8.255",
				"US",
				"California",
				"Mountain View",
				37.386,
				-122.0838,
			),
			v4Row(
				"8.8.9.0",
				"8.8.9.255",
				"US",
				"California",
				"Mountain View",
				37.386,
				-122.0838,
			),
		]);

		const run = await buildCanonical(db, {
			batchSize: 10,
			asnResolver: mockAsnResolver,
			csvStream: stream,
		});

		expect(run.status).toBe("completed");
		expect(lookupTimezone).toHaveBeenCalledTimes(1);
	});

	it("should handle records with existing timezone", async () => {
		// CSV rows don't have timezone, so timezone enrichment should be called
		// unless we set enrichTimezone to false
		const stream = csvStream([
			v4Row(
				"8.8.8.0",
				"8.8.8.255",
				"US",
				"California",
				"Mountain View",
				37.386,
				-122.0838,
			),
		]);

		vi.mocked(lookupTimezone).mockClear();
		const run = await buildCanonical(db, {
			batchSize: 10,
			enrichTimezone: false,
			asnResolver: mockAsnResolver,
			csvStream: stream,
		});

		expect(run.status).toBe("completed");
		expect(lookupTimezone).not.toHaveBeenCalled();
	});

	it("fails instead of skipping a row with missing columns", async () => {
		// A row with fewer than 8 columns causes parseDbipRow to return undefined
		const csvContent = [
			["8.8.8.0", "8.8.8.255"].join(","), // only 2 cols — invalid
			v4Row(
				"1.0.0.0",
				"1.0.0.255",
				"AU",
				"QLD",
				"Brisbane",
				-27.47,
				153.02,
			).join(","),
		].join("\n");
		const stream = Readable.from([csvContent]);

		const run = await buildCanonical(db, {
			batchSize: 10,
			asnResolver: mockAsnResolver,
			csvStream: stream,
		});

		expect(run.status).toBe("failed");
		expect(run.recordsProcessed).toBe(0);
		expect(run.errors).toEqual(["Invalid DB-IP row at CSV record 1"]);
		expect(
			db.prepare("SELECT COUNT(*) AS count FROM geoip_v4_ranges").get(),
		).toEqual({ count: 0 });
	});

	it.each([
		["198.41.0.255", "198.41.0.0"],
		["2001:4860::2", "2001:4860::1"],
		["198.41.0.0", "2001:4860::1"],
		["2001:4860::1", "198.41.0.0"],
		["invalid", "198.41.0.255"],
		["198.41.0.0", "invalid"],
	])("persists failure for invalid DB-IP range %s–%s", async (start, end) => {
		// A quoted multiline field makes this a record number, not a physical line.
		const first = '198.41.0.0,198.41.0.1,,US,,"Example\nCity",0,0';
		const invalid = [start, end, "", "US", "", "", "0", "0"].join(",");
		const last = "198.41.0.10,198.41.0.20,,US,,Example,0,0";
		const run = await buildCanonical(db, {
			csvStream: Readable.from([`${first}\n\n${invalid}\n${last}`]),
			batchSize: 10,
			enrichTimezone: false,
		});

		expect(run.status).toBe("failed");
		expect(run.errors).toEqual(["Invalid DB-IP row at CSV record 2"]);
		expect(
			db
				.prepare("SELECT status, errors FROM ingest_runs WHERE id = ?")
				.get(run.id),
		).toEqual({
			status: "failed",
			errors: JSON.stringify(run.errors),
		});
		for (const table of ["geoip_v4_ranges", "geoip_v6_ranges"]) {
			expect(
				db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get(),
			).toEqual({ count: 0 });
		}
	});

	it.each([
		["95", "0"],
		["0", "181"],
		["abc", "0"],
		["0", ""],
	])(
		"persists failure for invalid DB-IP coordinates %s, %s",
		async (lat, lng) => {
			const first = "198.41.0.0,198.41.0.1,,US,,Example,37.386,-122.0838";
			const invalid = [
				"198.41.0.2",
				"198.41.0.3",
				"",
				"US",
				"",
				"",
				lat,
				lng,
			].join(",");
			const last = "198.41.0.10,198.41.0.20,,US,,Example,,";
			const run = await buildCanonical(db, {
				csvStream: Readable.from([`${first}\n${invalid}\n${last}`]),
				batchSize: 10,
				enrichTimezone: false,
			});

			expect(run.status).toBe("failed");
			expect(run.errors).toEqual(["Invalid DB-IP row at CSV record 2"]);
			expect(
				db.prepare("SELECT COUNT(*) AS count FROM geoip_v4_ranges").get(),
			).toEqual({ count: 0 });
		},
	);

	it("persists failure for a DB-IP row whose country is not alpha-2", async () => {
		const run = await buildCanonical(db, {
			csvStream: csvStream([
				v4Row("198.41.0.0", "198.41.0.1", "US", "", "", 0, 0),
				v4Row("198.41.0.2", "198.41.0.3", "usa", "", "", 0, 0),
			]),
			batchSize: 10,
			enrichTimezone: false,
		});
		expect(run.status).toBe("failed");
		expect(run.errors).toEqual(["Invalid DB-IP row at CSV record 2"]);
	});

	it.each(["invalid range", "batch write"])(
		"retains only committed counts after a late %s failure",
		async (failure) => {
			db.exec(`CREATE TRIGGER reject_test_row BEFORE INSERT ON geoip_v4_ranges
				WHEN NEW.city = 'reject' BEGIN SELECT RAISE(ABORT, 'test batch failure'); END`);
			const rows = [
				v4Row("198.41.0.1", "198.41.0.1", "US", "", "", 0, 0),
				v4Row("198.41.0.2", "198.41.0.2", "US", "", "", 0, 0),
				v6Row("2001:4860::1", "2001:4860::1", "US", "", "", 0, 0),
				v6Row("2001:4860::2", "2001:4860::2", "US", "", "", 0, 0),
				v4Row("198.41.0.3", "198.41.0.3", "US", "", "", 0, 0),
				v6Row("2001:4860::3", "2001:4860::3", "US", "", "", 0, 0),
				failure === "invalid range"
					? v4Row("198.41.0.9", "198.41.0.8", "US", "", "", 0, 0)
					: v4Row("198.41.0.4", "198.41.0.4", "US", "", "reject", 0, 0),
			];
			const run = await buildCanonical(db, {
				csvStream: csvStream(rows),
				batchSize: 2,
				enrichTimezone: false,
			});
			expect(run.status).toBe("failed");
			expect(run.recordsProcessed).toBe(4);
			expect(run.errors).toEqual([
				failure === "invalid range"
					? "Invalid DB-IP row at CSV record 7"
					: "test batch failure",
			]);
			expect(
				db
					.prepare(
						"SELECT status, recordsProcessed FROM ingest_runs WHERE id = ?",
					)
					.get(run.id),
			).toEqual({ status: "failed", recordsProcessed: 4 });
			for (const table of ["geoip_v4_ranges", "geoip_v6_ranges"]) {
				expect(
					db
						.prepare(`SELECT COUNT(*) AS count FROM ${table} WHERE runId = ?`)
						.get(run.id),
				).toEqual({ count: 2 });
			}
		},
	);

	it.each([
		[4, false],
		[6, false],
		[4, true],
		[6, true],
	] as const)(
		"fails on IPv%s overlaps (includes prior run: %s)",
		async (family, prior) => {
			const log = vi.spyOn(console, "log").mockImplementation(() => {});
			const first =
				family === 4
					? ["198.41.0.10", "198.41.0.20"]
					: ["2001:4860::a", "2001:4860::14"];
			const second =
				family === 4
					? ["198.41.0.15", "198.41.0.30"]
					: ["2001:4860::f", "2001:4860::1e"];
			if (prior) {
				if (family === 4) {
					db.prepare(
						'INSERT INTO geoip_v4_ranges (start, "end", runId, updatedAt) VALUES (?, ?, ?, 0)',
					).run(toUint32(first[0]), toUint32(first[1]), "prior-run");
				} else {
					db.prepare(
						"INSERT INTO geoip_v6_ranges (startBin, endBin, runId, updatedAt) VALUES (?, ?, ?, 0)",
					).run(
						to16ByteBEBuffer(first[0]),
						to16ByteBEBuffer(first[1]),
						"prior-run",
					);
				}
			}
			const ranges = prior ? [second] : [first, second];
			const run = await buildCanonical(db, {
				csvStream: csvStream(
					ranges.map(([start, end]) => [
						start,
						end,
						"",
						"US",
						"",
						"",
						"0",
						"0",
					]),
				),
				enrichTimezone: false,
			});
			expect(run.status).toBe("failed");
			expect(run.errors).toEqual([
				`Overlapping IPv${family} ranges: rows 1 and 2`,
			]);
			expect(run.recordsProcessed).toBe(prior ? 1 : 2);
			expect(
				db
					.prepare(
						"SELECT status, recordsProcessed, errors FROM ingest_runs WHERE id = ?",
					)
					.get(run.id),
			).toEqual({
				status: "failed",
				recordsProcessed: run.recordsProcessed,
				errors: JSON.stringify(run.errors),
			});
			expect(log).not.toHaveBeenCalledWith(
				expect.stringContaining("Build complete:"),
			);
		},
	);

	it("should flush batches mid-loop with batchSize 1", async () => {
		const stream = csvStream([
			v4Row(
				"8.8.8.0",
				"8.8.8.255",
				"US",
				"California",
				"Mountain View",
				37.386,
				-122.0838,
			),
			v4Row(
				"8.8.9.0",
				"8.8.9.255",
				"US",
				"California",
				"Mountain View",
				37.386,
				-122.0838,
			),
			v4Row(
				"8.8.10.0",
				"8.8.10.255",
				"US",
				"California",
				"Mountain View",
				37.386,
				-122.0838,
			),
		]);

		const run = await buildCanonical(db, {
			batchSize: 1,
			asnResolver: mockAsnResolver,
			csvStream: stream,
		});

		expect(run.status).toBe("completed");
		expect(run.recordsProcessed).toBe(3);
	});

	it("should flush v6 batches mid-loop with batchSize 1", async () => {
		const stream = csvStream([
			v6Row(
				"2001:4860::",
				"2001:4860::ffff",
				"US",
				"California",
				"Mountain View",
				37.386,
				-122.0838,
			),
			v6Row(
				"2001:4861::",
				"2001:4861::ffff",
				"US",
				"California",
				"Mountain View",
				37.386,
				-122.0838,
			),
		]);

		const run = await buildCanonical(db, {
			batchSize: 1,
			asnResolver: mockAsnResolver,
			csvStream: stream,
		});

		expect(run.status).toBe("completed");
		expect(run.recordsProcessed).toBe(2);

		const v6Rows = db.prepare("SELECT * FROM geoip_v6_ranges").all();
		expect(v6Rows).toHaveLength(2);
	});

	it("should handle records with empty fields", async () => {
		const stream = csvStream([
			["1.1.1.1", "1.1.1.2", "", "", "", "", "0", "0"],
		]);

		const run = await buildCanonical(db, {
			batchSize: 10,
			asnResolver: mockAsnResolver,
			csvStream: stream,
		});

		expect(run.status).toBe("completed");
		expect(run.recordsProcessed).toBe(1);
	});

	it("should skip timezone enrichment for zero coordinates", async () => {
		const stream = csvStream([
			["1.1.1.1", "1.1.1.2", "", "US", "California", "Mountain View", "0", "0"],
		]);

		vi.mocked(lookupTimezone).mockClear();
		const run = await buildCanonical(db, {
			batchSize: 10,
			asnResolver: mockAsnResolver,
			csvStream: stream,
		});

		expect(run.status).toBe("completed");
		expect(lookupTimezone).not.toHaveBeenCalled();

		const rows = db
			.prepare("SELECT timezone FROM geoip_v4_ranges")
			.all() as Record<string, unknown>[];
		expect(rows[0].timezone).toBe("");
	});

	it("should handle V6 rows without asnResolver (null fallbacks)", async () => {
		const stream = csvStream([
			v6Row(
				"2001:4860::",
				"2001:4860::ffff",
				"JP",
				"Tokyo",
				"Tokyo",
				35.67,
				139.65,
			),
		]);

		const run = await buildCanonical(db, {
			batchSize: 10,
			enrichAsn: false,
			csvStream: stream,
		});

		expect(run.status).toBe("completed");
		expect(run.recordsProcessed).toBe(1);

		const rows = db
			.prepare(
				"SELECT asn, asnOrg, asnCountry, networkType FROM geoip_v6_ranges",
			)
			.all() as Record<string, unknown>[];
		expect(rows[0].asn).toBe(0);
		expect(rows[0].asnOrg).toBe("");
	});

	it("should skip alias enrichment when enrichCityAliases is false", async () => {
		const stream = csvStream([
			v4Row(
				"8.8.8.0",
				"8.8.8.255",
				"US",
				"CA",
				"Mountain View",
				37.386,
				-122.0838,
			),
		]);

		const run = await buildCanonical(db, {
			batchSize: 10,
			enrichCityAliases: false,
			asnResolver: mockAsnResolver,
			csvStream: stream,
		});

		expect(run.status).toBe("completed");
		expect(run.recordsProcessed).toBe(1);
	});

	it("should handle pre-serialized cityAliases string in batches", async () => {
		// Seed alternate names so aliasResolver is created
		db.prepare(
			"INSERT INTO geonames_alternate_names (alternateNameId, geonameId, isoLanguage, alternateName, isPreferredName, isShortName, isColloquial, isHistoric) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
		).run(1, 5128581, "en", "Alias", 0, 0, 0, 0);

		const { createCityAliasResolver } = await import(
			"../../src/derive/cityAliases.js"
		);
		vi.mocked(createCityAliasResolver).mockReturnValue({
			resolve: vi.fn().mockReturnValue('["pre-serialized"]'),
		});

		const stream = csvStream([
			v4Row(
				"8.8.8.0",
				"8.8.8.255",
				"US",
				"CA",
				"Mountain View",
				37.386,
				-122.0838,
			),
			v6Row(
				"2001:4860::",
				"2001:4860::ffff",
				"JP",
				"Tokyo",
				"Tokyo",
				35.67,
				139.65,
			),
		]);

		const run = await buildCanonical(db, {
			batchSize: 10,
			asnResolver: mockAsnResolver,
			csvStream: stream,
		});

		expect(run.status).toBe("completed");
		expect(run.recordsProcessed).toBe(2);

		const v4Rows = db
			.prepare("SELECT cityAliases FROM geoip_v4_ranges")
			.all() as Record<string, string>[];
		expect(v4Rows[0].cityAliases).toBe('["pre-serialized"]');
	});
});

describe("enrichRecord", () => {
	it("should enrich timezone and geonameId", () => {
		const doc: Record<string, unknown> = {
			lat: 37.386,
			lng: -122.0838,
			country: "US",
			region: "California",
			city: "Mountain View",
			timezone: "",
			geonameId: 0,
		};
		const resolver = { resolve: vi.fn().mockReturnValue(5128581) };
		const tzCache = new Map<string, string>();

		const result = enrichRecord(
			doc,
			true,
			resolver,
			undefined,
			undefined,
			undefined,
			tzCache,
		);

		expect(result.timezone).toBe("America/New_York");
		expect(result.geonameId).toBe(5128581);
		expect(resolver.resolve).toHaveBeenCalledWith(
			"US",
			"California",
			"Mountain View",
			37.386,
			-122.0838,
		);
	});

	it("should skip timezone enrichment when lat and lng are both zero", () => {
		const doc: Record<string, unknown> = {
			lat: 0,
			lng: 0,
			country: "US",
			region: "",
			city: "",
			timezone: "",
			geonameId: 0,
		};
		const tzCache = new Map<string, string>();

		vi.mocked(lookupTimezone).mockClear();
		const result = enrichRecord(
			doc,
			true,
			undefined,
			undefined,
			undefined,
			undefined,
			tzCache,
		);

		expect(result.timezone).toBe("");
		expect(lookupTimezone).not.toHaveBeenCalled();
	});

	it("should skip enrichment when timezone already set", () => {
		const doc: Record<string, unknown> = {
			lat: 37.386,
			lng: -122.0838,
			country: "US",
			region: "California",
			city: "Mountain View",
			timezone: "America/Los_Angeles",
			geonameId: 5128581,
		};
		const tzCache = new Map<string, string>();

		vi.mocked(lookupTimezone).mockClear();
		const result = enrichRecord(
			doc,
			true,
			undefined,
			undefined,
			undefined,
			undefined,
			tzCache,
		);

		expect(result.timezone).toBe("America/Los_Angeles");
		expect(lookupTimezone).not.toHaveBeenCalled();
	});

	it("should enrich postal code when resolver is provided", () => {
		const doc: Record<string, unknown> = {
			lat: 37.386,
			lng: -122.0838,
			country: "US",
			region: "California",
			city: "Mountain View",
			timezone: "America/Los_Angeles",
			geonameId: 5128581,
			postalCode: "",
		};
		const postalResolver = { resolve: vi.fn().mockReturnValue("94043") };
		const tzCache = new Map<string, string>();

		const result = enrichRecord(
			doc,
			false,
			undefined,
			undefined,
			postalResolver,
			undefined,
			tzCache,
		);

		expect(result.postalCode).toBe("94043");
		expect(postalResolver.resolve).toHaveBeenCalledWith(
			"US",
			37.386,
			-122.0838,
		);
	});

	it("should skip postal code enrichment when already set", () => {
		const doc: Record<string, unknown> = {
			lat: 37.386,
			lng: -122.0838,
			country: "US",
			region: "California",
			city: "Mountain View",
			timezone: "America/Los_Angeles",
			geonameId: 5128581,
			postalCode: "94041",
		};
		const postalResolver = { resolve: vi.fn() };
		const tzCache = new Map<string, string>();

		const result = enrichRecord(
			doc,
			false,
			undefined,
			undefined,
			postalResolver,
			undefined,
			tzCache,
		);

		expect(result.postalCode).toBe("94041");
		expect(postalResolver.resolve).not.toHaveBeenCalled();
	});

	it("should skip postal code enrichment when resolver is undefined", () => {
		const doc: Record<string, unknown> = {
			lat: 37.386,
			lng: -122.0838,
			country: "US",
			region: "",
			city: "",
			timezone: "America/Los_Angeles",
			geonameId: 0,
			postalCode: "",
		};
		const tzCache = new Map<string, string>();

		const result = enrichRecord(
			doc,
			false,
			undefined,
			undefined,
			undefined,
			undefined,
			tzCache,
		);

		expect(result.postalCode).toBe("");
	});
});

describe("buildCanonical with postal code enrichment", () => {
	let db: ReturnType<typeof open>;

	beforeEach(() => {
		db = open(":memory:");
		vi.clearAllMocks();
	});

	afterEach(() => {
		if (db?.open) close(db);
		vi.restoreAllMocks();
	});

	it("should enrich postal codes during build", async () => {
		const stream = csvStream([
			v4Row(
				"8.8.8.0",
				"8.8.8.255",
				"US",
				"California",
				"Mountain View",
				37.386,
				-122.0838,
			),
		]);

		const run = await buildCanonical(db, {
			batchSize: 10,
			asnResolver: mockAsnResolver,
			csvStream: stream,
		});

		expect(run.status).toBe("completed");
		const rows = db
			.prepare("SELECT postalCode FROM geoip_v4_ranges")
			.all() as Record<string, unknown>[];
		expect(rows[0].postalCode).toBe("94043");
	});

	it("should skip postal code enrichment when disabled", async () => {
		const stream = csvStream([
			v4Row(
				"8.8.8.0",
				"8.8.8.255",
				"US",
				"California",
				"Mountain View",
				37.386,
				-122.0838,
			),
		]);

		const run = await buildCanonical(db, {
			batchSize: 10,
			enrichPostalCode: false,
			asnResolver: mockAsnResolver,
			csvStream: stream,
		});

		expect(run.status).toBe("completed");
		const rows = db
			.prepare("SELECT postalCode FROM geoip_v4_ranges")
			.all() as Record<string, unknown>[];
		expect(rows[0].postalCode).toBe("");
	});
});

describe("enrichRecord ASN enrichment", () => {
	it("should enrich ASN when resolver is provided", () => {
		const doc: Record<string, unknown> = {
			start: 134744072,
			lat: 37.386,
			lng: -122.0838,
			country: "US",
			region: "California",
			city: "Mountain View",
			timezone: "America/Los_Angeles",
			geonameId: 5128581,
			postalCode: "94043",
			asn: 0,
			asnOrg: "",
			asnCountry: "",
			networkType: "",
		};
		const asnResolver = {
			resolveV4: vi.fn().mockReturnValue({
				asn: 15169,
				asnOrg: "GOOGLE",
				asnCountry: "US",
				networkType: "hosting",
			}),
			resolveV6: vi.fn(),
		};
		const tzCache = new Map<string, string>();
		const result = enrichRecord(
			doc,
			false,
			undefined,
			undefined,
			undefined,
			asnResolver,
			tzCache,
		);
		expect(result.asn).toBe(15169);
		expect(result.asnOrg).toBe("GOOGLE");
		expect(result.asnCountry).toBe("US");
		expect(result.networkType).toBe("hosting");
		expect(result.locationConfidence).toBe("");
		expect(asnResolver.resolveV4).toHaveBeenCalledWith(134744072, undefined);
	});

	it("should skip ASN enrichment when already set", () => {
		const doc: Record<string, unknown> = {
			start: 134744072,
			lat: 37.386,
			lng: -122.0838,
			country: "US",
			region: "",
			city: "",
			timezone: "",
			geonameId: 0,
			postalCode: "",
			asn: 99999,
			asnOrg: "EXISTING",
			networkType: "isp",
		};
		const asnResolver = { resolveV4: vi.fn(), resolveV6: vi.fn() };
		const tzCache = new Map<string, string>();
		const result = enrichRecord(
			doc,
			false,
			undefined,
			undefined,
			undefined,
			asnResolver,
			tzCache,
		);
		expect(result.asn).toBe(99999);
		expect(asnResolver.resolveV4).not.toHaveBeenCalled();
	});

	it("should use resolveV6 for IPv6 records", () => {
		const doc: Record<string, unknown> = {
			startBin: Buffer.alloc(16),
			lat: 0,
			lng: 0,
			country: "JP",
			region: "",
			city: "",
			timezone: "",
			geonameId: 0,
			postalCode: "",
			asn: 0,
			asnOrg: "",
			asnCountry: "",
			networkType: "",
		};
		const asnResolver = {
			resolveV4: vi.fn(),
			resolveV6: vi.fn().mockReturnValue({
				asn: 2500,
				asnOrg: "WIDE-BB",
				asnCountry: "JP",
				networkType: "",
			}),
		};
		const tzCache = new Map<string, string>();
		const result = enrichRecord(
			doc,
			false,
			undefined,
			undefined,
			undefined,
			asnResolver,
			tzCache,
		);
		expect(result.asn).toBe(2500);
		expect(result.asnCountry).toBe("JP");
		expect(asnResolver.resolveV6).toHaveBeenCalled();
		expect(asnResolver.resolveV4).not.toHaveBeenCalled();
	});

	it("should skip ASN enrichment when resolver is undefined", () => {
		const doc: Record<string, unknown> = {
			start: 100,
			lat: 0,
			lng: 0,
			country: "US",
			region: "",
			city: "",
			timezone: "",
			geonameId: 0,
			postalCode: "",
			asn: 0,
			asnOrg: "",
			networkType: "",
		};
		const tzCache = new Map<string, string>();
		const result = enrichRecord(
			doc,
			false,
			undefined,
			undefined,
			undefined,
			undefined,
			tzCache,
		);
		expect(result.asn).toBe(0);
	});
});

describe("buildCanonical with ASN enrichment", () => {
	let db: ReturnType<typeof open>;

	beforeEach(() => {
		db = open(":memory:");
		vi.clearAllMocks();
	});

	afterEach(() => {
		if (db?.open) close(db);
		vi.restoreAllMocks();
	});

	it("should enrich ASN during build", async () => {
		const stream = csvStream([
			v4Row(
				"8.8.8.0",
				"8.8.8.255",
				"US",
				"California",
				"Mountain View",
				37.386,
				-122.0838,
			),
		]);

		const run = await buildCanonical(db, {
			batchSize: 10,
			asnResolver: mockAsnResolver,
			csvStream: stream,
		});

		expect(run.status).toBe("completed");
		const rows = db
			.prepare("SELECT asn, asnOrg, networkType FROM geoip_v4_ranges")
			.all() as Record<string, unknown>[];
		expect(rows[0].asn).toBe(15169);
		expect(rows[0].asnOrg).toBe("GOOGLE");
		expect(rows[0].networkType).toBe("hosting");
	});

	it("should skip ASN enrichment when disabled", async () => {
		const stream = csvStream([
			v4Row(
				"8.8.8.0",
				"8.8.8.255",
				"US",
				"California",
				"Mountain View",
				37.386,
				-122.0838,
			),
		]);

		const run = await buildCanonical(db, {
			batchSize: 10,
			enrichAsn: false,
			csvStream: stream,
		});

		expect(run.status).toBe("completed");
		const rows = db.prepare("SELECT asn FROM geoip_v4_ranges").all() as Record<
			string,
			unknown
		>[];
		expect(rows[0].asn).toBe(0);
	});
});

describe("enrichRecord country cross-validation", () => {
	it("should preserve physical country for hosting IPs when ASN country differs", () => {
		const doc: Record<string, unknown> = {
			start: 100,
			lat: 0,
			lng: 0,
			country: "DE",
			region: "",
			city: "",
			timezone: "",
			geonameId: 0,
			postalCode: "",
			asn: 0,
			asnOrg: "",
			asnCountry: "",
			networkType: "",
		};
		const asnResolver = {
			resolveV4: vi.fn().mockReturnValue({
				asn: 15169,
				asnOrg: "GOOGLE",
				asnCountry: "US",
				networkType: "hosting",
			}),
			resolveV6: vi.fn(),
		};
		const tzCache = new Map<string, string>();
		const result = enrichRecord(
			doc,
			false,
			undefined,
			undefined,
			undefined,
			asnResolver,
			tzCache,
		);
		expect(result.country).toBe("DE");
		expect(result.asnCountry).toBe("US");
		expect(result.locationConfidence).toBe("");
	});

	it("should preserve country for ISP IPs even when asnCountry differs", () => {
		const doc: Record<string, unknown> = {
			start: 100,
			lat: 0,
			lng: 0,
			country: "DE",
			region: "",
			city: "",
			timezone: "",
			geonameId: 0,
			postalCode: "",
			asn: 0,
			asnOrg: "",
			asnCountry: "",
			networkType: "",
		};
		const asnResolver = {
			resolveV4: vi.fn().mockReturnValue({
				asn: 15169,
				asnOrg: "GOOGLE",
				asnCountry: "US",
				networkType: "isp",
			}),
			resolveV6: vi.fn(),
		};
		const tzCache = new Map<string, string>();
		const result = enrichRecord(
			doc,
			false,
			undefined,
			undefined,
			undefined,
			asnResolver,
			tzCache,
		);
		expect(result.country).toBe("DE");
		expect(result.locationConfidence).toBe("");
	});

	it("should not override country when asnCountry matches dbip country", () => {
		const doc: Record<string, unknown> = {
			start: 100,
			lat: 0,
			lng: 0,
			country: "US",
			region: "",
			city: "",
			timezone: "",
			geonameId: 0,
			postalCode: "",
			asn: 0,
			asnOrg: "",
			asnCountry: "",
			networkType: "",
		};
		const asnResolver = {
			resolveV4: vi.fn().mockReturnValue({
				asn: 15169,
				asnOrg: "GOOGLE",
				asnCountry: "US",
				networkType: "hosting",
			}),
			resolveV6: vi.fn(),
		};
		const tzCache = new Map<string, string>();
		const result = enrichRecord(
			doc,
			false,
			undefined,
			undefined,
			undefined,
			asnResolver,
			tzCache,
		);
		expect(result.country).toBe("US");
	});
});

describe("enrichRecord locationConfidence", () => {
	it("should leave confidence unknown for isp network type", () => {
		const doc: Record<string, unknown> = {
			start: 100,
			lat: 0,
			lng: 0,
			country: "US",
			region: "",
			city: "",
			timezone: "",
			geonameId: 0,
			postalCode: "",
			asn: 0,
			asnOrg: "",
			asnCountry: "",
			networkType: "",
		};
		const asnResolver = {
			resolveV4: vi.fn().mockReturnValue({
				asn: 100,
				asnOrg: "ISP",
				asnCountry: "US",
				networkType: "isp",
			}),
			resolveV6: vi.fn(),
		};
		const tzCache = new Map<string, string>();
		const result = enrichRecord(
			doc,
			false,
			undefined,
			undefined,
			undefined,
			asnResolver,
			tzCache,
		);
		expect(result.locationConfidence).toBe("");
	});

	it("should leave confidence unknown for education network type", () => {
		const doc: Record<string, unknown> = {
			start: 100,
			lat: 0,
			lng: 0,
			country: "US",
			region: "",
			city: "",
			timezone: "",
			geonameId: 0,
			postalCode: "",
			asn: 0,
			asnOrg: "",
			asnCountry: "",
			networkType: "",
		};
		const asnResolver = {
			resolveV4: vi.fn().mockReturnValue({
				asn: 100,
				asnOrg: "EDU",
				asnCountry: "US",
				networkType: "education",
			}),
			resolveV6: vi.fn(),
		};
		const tzCache = new Map<string, string>();
		const result = enrichRecord(
			doc,
			false,
			undefined,
			undefined,
			undefined,
			asnResolver,
			tzCache,
		);
		expect(result.locationConfidence).toBe("");
	});

	it("should leave confidence unknown for business network type", () => {
		const doc: Record<string, unknown> = {
			start: 100,
			lat: 0,
			lng: 0,
			country: "US",
			region: "",
			city: "",
			timezone: "",
			geonameId: 0,
			postalCode: "",
			asn: 0,
			asnOrg: "",
			asnCountry: "",
			networkType: "",
		};
		const asnResolver = {
			resolveV4: vi.fn().mockReturnValue({
				asn: 100,
				asnOrg: "BIZ",
				asnCountry: "US",
				networkType: "business",
			}),
			resolveV6: vi.fn(),
		};
		const tzCache = new Map<string, string>();
		const result = enrichRecord(
			doc,
			false,
			undefined,
			undefined,
			undefined,
			asnResolver,
			tzCache,
		);
		expect(result.locationConfidence).toBe("");
	});

	it("should leave confidence unknown for hosting network type", () => {
		const doc: Record<string, unknown> = {
			start: 100,
			lat: 0,
			lng: 0,
			country: "US",
			region: "",
			city: "",
			timezone: "",
			geonameId: 0,
			postalCode: "",
			asn: 0,
			asnOrg: "",
			asnCountry: "",
			networkType: "",
		};
		const asnResolver = {
			resolveV4: vi.fn().mockReturnValue({
				asn: 100,
				asnOrg: "HOST",
				asnCountry: "US",
				networkType: "hosting",
			}),
			resolveV6: vi.fn(),
		};
		const tzCache = new Map<string, string>();
		const result = enrichRecord(
			doc,
			false,
			undefined,
			undefined,
			undefined,
			asnResolver,
			tzCache,
		);
		expect(result.locationConfidence).toBe("");
	});

	it("should leave confidence unknown for unknown network type with ASN", () => {
		const doc: Record<string, unknown> = {
			start: 100,
			lat: 0,
			lng: 0,
			country: "US",
			region: "",
			city: "",
			timezone: "",
			geonameId: 0,
			postalCode: "",
			asn: 0,
			asnOrg: "",
			asnCountry: "",
			networkType: "",
		};
		const asnResolver = {
			resolveV4: vi.fn().mockReturnValue({
				asn: 100,
				asnOrg: "ORG",
				asnCountry: "US",
				networkType: "",
			}),
			resolveV6: vi.fn(),
		};
		const tzCache = new Map<string, string>();
		const result = enrichRecord(
			doc,
			false,
			undefined,
			undefined,
			undefined,
			asnResolver,
			tzCache,
		);
		expect(result.locationConfidence).toBe("");
	});

	it("should leave confidence unknown when no ASN and no network type", () => {
		const doc: Record<string, unknown> = {
			start: 100,
			lat: 0,
			lng: 0,
			country: "US",
			region: "",
			city: "",
			timezone: "",
			geonameId: 0,
			postalCode: "",
			asn: 0,
			asnOrg: "",
			asnCountry: "",
			networkType: "",
		};
		const tzCache = new Map<string, string>();
		const result = enrichRecord(
			doc,
			false,
			undefined,
			undefined,
			undefined,
			undefined,
			tzCache,
		);
		expect(result.locationConfidence).toBe("");
	});
});
