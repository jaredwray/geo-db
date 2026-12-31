import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { close, open } from "../../src/db.js";
import { createPostalCodeResolver } from "../../src/derive/postalCode.js";

describe("createPostalCodeResolver", () => {
	let db: ReturnType<typeof open>;

	function insertPostalCode(
		countryCode: string,
		postalCode: string,
		placeName: string,
		lat: number,
		lng: number,
		admin1Code = "",
	) {
		db.prepare(
			"INSERT INTO geonames_postal_codes (countryCode, postalCode, placeName, admin1Code, lat, lng) VALUES (?, ?, ?, ?, ?, ?)",
		).run(countryCode, postalCode, placeName, admin1Code, lat, lng);
	}

	beforeEach(() => {
		db = open(":memory:");
	});

	afterEach(() => {
		if (db?.open) close(db);
	});

	it("should find the nearest postal code within threshold", () => {
		insertPostalCode("US", "94043", "Mountain View", 37.3861, -122.0839);
		insertPostalCode("US", "94041", "Mountain View", 37.3942, -122.0908);
		insertPostalCode("US", "95014", "Cupertino", 37.318, -122.045);

		const resolver = createPostalCodeResolver(db);
		const result = resolver.resolve("US", 37.39, -122.09);

		expect(result).toBe("94041");
	});

	it("should return empty string when no postal code is within threshold", () => {
		insertPostalCode("US", "94043", "Mountain View", 37.3861, -122.0839);

		const resolver = createPostalCodeResolver(db, 10);
		// NYC is far from Mountain View
		const result = resolver.resolve("US", 40.7128, -74.006);

		expect(result).toBe("");
	});

	it("should return empty string for unknown country", () => {
		insertPostalCode("US", "94043", "Mountain View", 37.3861, -122.0839);

		const resolver = createPostalCodeResolver(db);
		const result = resolver.resolve("XX", 37.3861, -122.0839);

		expect(result).toBe("");
	});

	it("should return empty string for empty country", () => {
		const resolver = createPostalCodeResolver(db);
		expect(resolver.resolve("", 37.0, -122.0)).toBe("");
	});

	it("should return empty string for zero coordinates", () => {
		insertPostalCode("US", "94043", "Mountain View", 37.3861, -122.0839);

		const resolver = createPostalCodeResolver(db);
		expect(resolver.resolve("US", 0, 0)).toBe("");
	});

	it("should not use the result of a different location", () => {
		insertPostalCode("US", "north", "North", 40.449, -100);

		const resolver = createPostalCodeResolver(db);

		expect(resolver.resolve("US", 40.004, -100)).toBe("north");
		// This location is 50.4 km away, thus it is not in the limit.
		expect(resolver.resolve("US", 39.996, -100)).toBe("");
		expect(resolver.resolve("US", 40.004, -100)).toBe("north");
	});

	it("should search across adjacent spatial buckets", () => {
		// Place a postal code at lat 37.99 — it's in bucket (37, -122)
		// but a query at 38.01 should find it via adjacent bucket search
		insertPostalCode("US", "94043", "Mountain View", 37.99, -122.0);

		const resolver = createPostalCodeResolver(db);
		const result = resolver.resolve("US", 38.01, -122.0);

		expect(result).toBe("94043");
	});

	it("should find the nearest postal code at a high latitude", () => {
		// One degree of longitude is only 19 km at latitude 80.
		insertPostalCode("NO", "far", "Far", 79.6, 25.9);
		insertPostalCode("NO", "near", "Near", 80, 27.9);

		const resolver = createPostalCodeResolver(db);

		expect(resolver.resolve("NO", 80, 25.9)).toBe("near");
	});

	it("should find a postal code across the pole", () => {
		insertPostalCode("AQ", "pole", "Pole", -89.9, 170);

		const resolver = createPostalCodeResolver(db);

		expect(resolver.resolve("AQ", -89.9, -20)).toBe("pole");
	});

	it("should find a postal code across the antimeridian", () => {
		insertPostalCode("FJ", "east", "East", -16.8, 179.95);

		const resolver = createPostalCodeResolver(db);

		expect(resolver.resolve("FJ", -16.8, -179.95)).toBe("east");
	});

	it("should search the full custom threshold", () => {
		insertPostalCode("US", "north", "North", 40, -100);

		const resolver = createPostalCodeResolver(db, 400);

		expect(resolver.resolve("US", 37, -100)).toBe("north");
	});

	it("should isolate results by country", () => {
		insertPostalCode("US", "94043", "Mountain View", 37.3861, -122.0839);
		insertPostalCode("DE", "10115", "Berlin", 52.532, 13.388);

		const resolver = createPostalCodeResolver(db);

		expect(resolver.resolve("US", 37.39, -122.08)).toBe("94043");
		expect(resolver.resolve("DE", 52.53, 13.39)).toBe("10115");
		// German query should not return US postal code
		expect(resolver.resolve("DE", 37.39, -122.08)).toBe("");
	});

	it("should handle no postal codes in database", () => {
		const resolver = createPostalCodeResolver(db);
		expect(resolver.resolve("US", 37.0, -122.0)).toBe("");
	});

	it("should pick closest when multiple are nearby", () => {
		insertPostalCode("US", "10001", "New York", 40.7484, -73.9967);
		insertPostalCode("US", "10002", "New York", 40.7157, -73.9863);
		insertPostalCode("US", "10003", "New York", 40.7317, -73.9893);

		const resolver = createPostalCodeResolver(db);
		// Query closest to 10003
		const result = resolver.resolve("US", 40.732, -73.989);

		expect(result).toBe("10003");
	});

	it("should use custom threshold", () => {
		insertPostalCode("US", "94043", "Mountain View", 37.3861, -122.0839);

		// Very tight threshold — 1km
		const tightResolver = createPostalCodeResolver(db, 1);
		// Query 5km away
		const result = tightResolver.resolve("US", 37.43, -122.08);
		expect(result).toBe("");

		// Generous threshold — 100km
		const looseResolver = createPostalCodeResolver(db, 100);
		const result2 = looseResolver.resolve("US", 37.43, -122.08);
		expect(result2).toBe("94043");
	});
});
