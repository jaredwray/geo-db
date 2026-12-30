import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	validateCanonicalCoordinates,
	validateCanonicalCountries,
	validateCanonicalRanges,
} from "../../src/build/ranges.js";
import { close, open } from "../../src/db.js";

describe("canonical range overlap validation", () => {
	let db: ReturnType<typeof open>;
	beforeEach(() => {
		db = open(":memory:");
	});
	afterEach(() => close(db));

	function insert(family: number, start: number, end: number) {
		if (family === 4) {
			return db
				.prepare(
					'INSERT INTO geoip_v4_ranges (start, "end", runId, updatedAt) VALUES (?, ?, ?, 0)',
				)
				.run(start, end, "prior-run").lastInsertRowid;
		}
		// Keep high-order bits identical so comparisons must preserve the low bits.
		const first = Buffer.from("20010db8ffffffffffffffff00000000", "hex");
		const last = Buffer.from(first);
		first.writeUInt32BE(start, 12);
		last.writeUInt32BE(end, 12);
		return db
			.prepare(
				"INSERT INTO geoip_v6_ranges (startBin, endBin, runId, updatedAt) VALUES (?, ?, ?, 0)",
			)
			.run(first, last, "prior-run").lastInsertRowid;
	}

	it("accepts empty tables", () => {
		expect(() => validateCanonicalRanges(db)).not.toThrow();
	});

	for (const family of [4, 6]) {
		it.each([
			["duplicate", 10, 20, 10, 20],
			["nested", 10, 40, 20, 30],
			["partial overlap", 10, 30, 20, 40],
			["shared endpoint", 10, 20, 20, 30],
			["same start", 10, 30, 10, 20],
		] as const)(
			`rejects IPv${family} %s`,
			(_kind, start1, end1, start2, end2) => {
				// Insert in reverse order to exercise the database's ordered scan.
				const secondId = insert(family, start2, end2);
				const firstId = insert(family, start1, end1);
				expect(() => validateCanonicalRanges(db)).toThrow(
					new RegExp(
						`Overlapping IPv${family} ranges: rows (${firstId} and ${secondId}|${secondId} and ${firstId})`,
					),
				);
				// An early validation failure must release its SQLite iterator.
				expect(() =>
					db.exec("CREATE TABLE after_validation (id INTEGER)"),
				).not.toThrow();
			},
		);

		it(`accepts unsorted disjoint IPv${family} ranges with adjacency and gaps`, () => {
			insert(family, 30, 30);
			insert(family, 21, 25);
			insert(family, 10, 20);
			expect(() => validateCanonicalRanges(db)).not.toThrow();
		});
	}

	it("keeps address families independent", () => {
		insert(4, 10, 20);
		insert(6, 10, 20);
		expect(() => validateCanonicalRanges(db)).not.toThrow();
	});
});

describe("canonical coordinate validation", () => {
	let db: ReturnType<typeof open>;
	beforeEach(() => {
		db = open(":memory:");
	});
	afterEach(() => close(db));

	function insert(family: number, lat: unknown, lng: unknown): number | bigint {
		if (family === 4) {
			return db
				.prepare(
					'INSERT INTO geoip_v4_ranges (start, "end", lat, lng, runId, updatedAt) VALUES (1, 2, ?, ?, ?, 0)',
				)
				.run(lat, lng, "run").lastInsertRowid;
		}
		return db
			.prepare(
				"INSERT INTO geoip_v6_ranges (startBin, endBin, lat, lng, runId, updatedAt) VALUES (?, ?, ?, ?, ?, 0)",
			)
			.run(Buffer.alloc(16, 1), Buffer.alloc(16, 2), lat, lng, "run")
			.lastInsertRowid;
	}

	it("accepts unknown locations and coordinates on the bounds", () => {
		for (const family of [4, 6]) {
			insert(family, 0, 0);
			insert(family, 90, 180);
			insert(family, -90, -180);
			insert(family, 37.386, -122.0838);
		}
		expect(() => validateCanonicalCoordinates(db)).not.toThrow();
	});

	for (const family of [4, 6]) {
		it.each([
			[90.5, 0],
			[-90.5, 0],
			[0, 180.5],
			[0, -180.5],
			// Numeric text such as "10" takes REAL affinity on insert, so only non-numeric text stays text.
			["abc", 0],
			[0, "east"],
		])(`rejects IPv${family} coordinates %s, %s`, (lat, lng) => {
			insert(family, 10, 20);
			const id = insert(family, lat, lng);
			expect(() => validateCanonicalCoordinates(db)).toThrow(
				`Invalid coordinates in geoip_v${family}_ranges row ${id}: ${lat}, ${lng}`,
			);
		});
	}
});

describe("canonical country validation", () => {
	let db: ReturnType<typeof open>;
	beforeEach(() => {
		db = open(":memory:");
	});
	afterEach(() => close(db));

	function insert(
		family: number,
		country: unknown,
		asnCountry: unknown,
	): number | bigint {
		if (family === 4) {
			return db
				.prepare(
					'INSERT INTO geoip_v4_ranges (start, "end", country, asnCountry, runId, updatedAt) VALUES (1, 2, ?, ?, ?, 0)',
				)
				.run(country, asnCountry, "run").lastInsertRowid;
		}
		return db
			.prepare(
				"INSERT INTO geoip_v6_ranges (startBin, endBin, country, asnCountry, runId, updatedAt) VALUES (?, ?, ?, ?, ?, 0)",
			)
			.run(Buffer.alloc(16, 1), Buffer.alloc(16, 2), country, asnCountry, "run")
			.lastInsertRowid;
	}

	it("accepts unknown and alpha-2 countries", () => {
		for (const family of [4, 6]) {
			insert(family, "", "");
			insert(family, "US", "");
			insert(family, "", "AU");
			insert(family, "DE", "GB");
		}
		expect(() => validateCanonicalCountries(db)).not.toThrow();
	});

	for (const family of [4, 6]) {
		it.each([
			["country", "us", ""],
			["country", "USA", ""],
			["country", 12, ""],
			["asnCountry", "US", "None"],
			["asnCountry", "US", "u1"],
		])(`rejects IPv${family} %s %j`, (column, country, asnCountry) => {
			insert(family, "US", "US");
			const id = insert(family, country, asnCountry);
			expect(() => validateCanonicalCountries(db)).toThrow(
				`Invalid ${column} in geoip_v${family}_ranges row ${id}: ${column === "country" ? country : asnCountry}`,
			);
		});
	}
});
