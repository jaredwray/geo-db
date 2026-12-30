import { describe, expect, it } from "vitest";
import {
	compareAgainstTruth,
	compareCity,
	compareCoordinates,
	compareExact,
	compareNumeric,
	compareRecords,
	haversineDistance,
	normalizeString,
} from "../../src/validate/compare.js";

describe("normalizeString", () => {
	it("should lowercase and trim", () => {
		expect(normalizeString("  Hello World  ")).toBe("hello world");
	});

	it("should strip diacritics", () => {
		expect(normalizeString("Zürich")).toBe("zurich");
		expect(normalizeString("São Paulo")).toBe("sao paulo");
		expect(normalizeString("Montréal")).toBe("montreal");
	});

	it("should handle empty string", () => {
		expect(normalizeString("")).toBe("");
	});
});

describe("compareExact", () => {
	it("should match equal strings case-insensitively", () => {
		const result = compareExact("country", "US", "us");
		expect(result.status).toBe("match");
		expect(result.field).toBe("country");
	});

	it("should match with whitespace differences", () => {
		const result = compareExact("region", " Virginia ", "Virginia");
		expect(result.status).toBe("match");
	});

	it("should report mismatch for different values", () => {
		const result = compareExact("country", "US", "CA");
		expect(result.status).toBe("mismatch");
		expect(result.customValue).toBe("US");
		expect(result.maxmindValue).toBe("CA");
	});

	it("should report maxmindOnly when custom is empty", () => {
		const result = compareExact("region", "", "Virginia");
		expect(result.status).toBe("maxmindOnly");
	});

	it("should report customOnly when maxmind is empty", () => {
		const result = compareExact("region", "Virginia", "");
		expect(result.status).toBe("customOnly");
	});

	it("should report bothMissing when both are empty", () => {
		const result = compareExact("region", "", "");
		expect(result.status).toBe("bothMissing");
	});

	it("should handle undefined values", () => {
		const result = compareExact("region", undefined, undefined);
		expect(result.status).toBe("bothMissing");
	});

	it("should handle custom undefined, maxmind present", () => {
		const result = compareExact("region", undefined, "Virginia");
		expect(result.status).toBe("maxmindOnly");
	});

	it("should handle custom present, maxmind undefined", () => {
		const result = compareExact("region", "Virginia", undefined);
		expect(result.status).toBe("customOnly");
	});
});

describe("compareCity", () => {
	it("should match identical city names", () => {
		const result = compareCity("New York", "New York");
		expect(result.status).toBe("match");
		expect(result.field).toBe("city");
	});

	it("should match with diacritics difference", () => {
		const result = compareCity("Zurich", "Zürich");
		expect(result.status).toBe("match");
	});

	it("should match case-insensitively", () => {
		const result = compareCity("new york", "New York");
		expect(result.status).toBe("match");
	});

	it("should report mismatch for different cities", () => {
		const result = compareCity("New York", "Los Angeles");
		expect(result.status).toBe("mismatch");
	});

	it("should handle empty strings", () => {
		expect(compareCity("", "").status).toBe("bothMissing");
		expect(compareCity("", "Paris").status).toBe("maxmindOnly");
		expect(compareCity("Paris", "").status).toBe("customOnly");
	});

	it("should handle undefined values", () => {
		expect(compareCity(undefined, undefined).status).toBe("bothMissing");
	});

	it("should match via cityAliases when primary city differs", () => {
		const result = compareCity("London", "City of London", [
			"City of London",
			"Londres",
		]);
		expect(result.status).toBe("match");
	});

	it("should match via alias with diacritics normalization", () => {
		const result = compareCity("Zurich", "Zürich", ["Zürich", "Genf"]);
		expect(result.status).toBe("match");
	});

	it("should still mismatch when alias does not match either", () => {
		const result = compareCity("London", "Berlin", ["City of London"]);
		expect(result.status).toBe("mismatch");
	});

	it("should match without aliases when primary cities match", () => {
		const result = compareCity("London", "London", ["City of London"]);
		expect(result.status).toBe("match");
	});

	it("should handle empty aliases array", () => {
		const result = compareCity("London", "Berlin", []);
		expect(result.status).toBe("mismatch");
	});

	it("should handle undefined aliases", () => {
		const result = compareCity("London", "Berlin", undefined);
		expect(result.status).toBe("mismatch");
	});
});

describe("haversineDistance", () => {
	it("should return 0 for identical coordinates", () => {
		expect(haversineDistance(40.7128, -74.006, 40.7128, -74.006)).toBe(0);
	});

	it("should calculate known distance between NYC and LA", () => {
		// NYC to LA is approximately 3944 km
		const dist = haversineDistance(40.7128, -74.006, 34.0522, -118.2437);
		expect(dist).toBeGreaterThan(3900);
		expect(dist).toBeLessThan(4000);
	});

	it("should calculate known distance between London and Paris", () => {
		// London to Paris is approximately 344 km
		const dist = haversineDistance(51.5074, -0.1278, 48.8566, 2.3522);
		expect(dist).toBeGreaterThan(330);
		expect(dist).toBeLessThan(360);
	});

	it("should handle antipodal points", () => {
		// Maximum distance is approximately half Earth circumference (~20000 km)
		const dist = haversineDistance(0, 0, 0, 180);
		expect(dist).toBeGreaterThan(19000);
		expect(dist).toBeLessThan(20100);
	});
});

describe("compareCoordinates", () => {
	it("should match coordinates within threshold", () => {
		const result = compareCoordinates(40.7128, -74.006, 40.72, -74.01, 50);
		expect(result.status).toBe("match");
		expect(result.field).toBe("lat/lng");
		expect(result.detail).toMatch(/distance: \d+\.\dkm/);
	});

	it("should mismatch coordinates outside threshold", () => {
		// NYC vs LA
		const result = compareCoordinates(40.7128, -74.006, 34.0522, -118.2437, 50);
		expect(result.status).toBe("mismatch");
		expect(result.detail).toContain("km");
	});

	it("should report bothMissing when both are zero", () => {
		const result = compareCoordinates(0, 0, 0, 0, 50);
		expect(result.status).toBe("bothMissing");
	});

	it("should report maxmindOnly when custom is zero", () => {
		const result = compareCoordinates(0, 0, 40.7, -74.0, 50);
		expect(result.status).toBe("maxmindOnly");
	});

	it("should report customOnly when maxmind is zero", () => {
		const result = compareCoordinates(40.7, -74.0, 0, 0, 50);
		expect(result.status).toBe("customOnly");
	});
});

describe("compareNumeric", () => {
	it("should match equal numbers", () => {
		const result = compareNumeric("geonameId", 12345, 12345);
		expect(result.status).toBe("match");
	});

	it("should mismatch different numbers", () => {
		const result = compareNumeric("geonameId", 12345, 67890);
		expect(result.status).toBe("mismatch");
	});

	it("should report bothMissing when both are zero", () => {
		const result = compareNumeric("geonameId", 0, 0);
		expect(result.status).toBe("bothMissing");
	});

	it("should report maxmindOnly when custom is zero", () => {
		const result = compareNumeric("geonameId", 0, 12345);
		expect(result.status).toBe("maxmindOnly");
	});

	it("should report customOnly when maxmind is zero", () => {
		const result = compareNumeric("geonameId", 12345, 0);
		expect(result.status).toBe("customOnly");
	});

	it("should handle undefined values", () => {
		expect(compareNumeric("geonameId", undefined, undefined).status).toBe(
			"bothMissing",
		);
		expect(compareNumeric("geonameId", undefined, 123).status).toBe(
			"maxmindOnly",
		);
		expect(compareNumeric("geonameId", 123, undefined).status).toBe(
			"customOnly",
		);
	});
});

describe("compareRecords", () => {
	const customRecord = {
		country: "US",
		region: "Virginia",
		city: "Ashburn",
		postalCode: "20149",
		lat: 39.0438,
		lng: -77.4874,
		timezone: "America/New_York",
		geonameId: 4744870,
	};

	const maxmindRecord = {
		country: "US",
		region: "Virginia",
		city: "Ashburn",
		postalCode: "20149",
		lat: 39.0481,
		lng: -77.4728,
		timezone: "America/New_York",
		geonameId: 4744870,
	};

	it("should compare all fields for matching records", () => {
		const result = compareRecords(
			customRecord,
			maxmindRecord,
			undefined,
			"8.8.8.8",
			4,
			"Google DNS",
		);
		expect(result.foundInCustom).toBe(true);
		expect(result.foundInMaxmind).toBe(true);
		expect(result.foundInIp2).toBe(false);
		expect(result.fields.length).toBe(7);
		expect(result.fields.every((f) => f.status === "match")).toBe(true);
	});

	it("should attach ip2 result when provided", () => {
		const result = compareRecords(
			customRecord,
			maxmindRecord,
			customRecord,
			"8.8.8.8",
			4,
			"Google DNS",
		);
		expect(result.foundInIp2).toBe(true);
		expect(result.ip2Result).toBeDefined();
		expect(result.customResult).toBeDefined();
		expect(result.maxmindResult).toBeDefined();
	});

	it("should classify all fields when custom is missing", () => {
		const result = compareRecords(
			undefined,
			maxmindRecord,
			undefined,
			"8.8.8.8",
			4,
			"Google DNS",
		);
		expect(result.foundInCustom).toBe(false);
		expect(result.foundInMaxmind).toBe(true);
		expect(result.fields).toHaveLength(7);
		expect(result.fields.every((field) => field.status === "maxmindOnly")).toBe(
			true,
		);
		// results should still be attached for the field-disagreement tables
		expect(result.maxmindResult).toBeDefined();
		expect(result.customResult).toBeUndefined();
	});

	it("should classify all fields when maxmind is missing", () => {
		const result = compareRecords(
			customRecord,
			undefined,
			undefined,
			"8.8.8.8",
			4,
			"Google DNS",
		);
		expect(result.foundInCustom).toBe(true);
		expect(result.foundInMaxmind).toBe(false);
		expect(result.fields).toHaveLength(7);
		expect(result.fields.every((field) => field.status === "customOnly")).toBe(
			true,
		);
	});

	it("should classify all fields when both are missing", () => {
		const result = compareRecords(
			undefined,
			undefined,
			undefined,
			"8.8.8.8",
			4,
			"Google DNS",
		);
		expect(result.foundInCustom).toBe(false);
		expect(result.foundInMaxmind).toBe(false);
		expect(result.foundInIp2).toBe(false);
		expect(result.fields).toHaveLength(7);
		expect(result.fields.every((field) => field.status === "bothMissing")).toBe(
			true,
		);
	});

	it("should detect mismatches in specific fields", () => {
		const differentCity = { ...maxmindRecord, city: "Mountain View" };
		const result = compareRecords(
			customRecord,
			differentCity,
			undefined,
			"8.8.8.8",
			4,
			"Google DNS",
		);
		const cityField = result.fields.find((f) => f.field === "city");
		expect(cityField?.status).toBe("mismatch");
	});

	it("should use custom distance threshold", () => {
		const farCoords = { ...maxmindRecord, lat: 50.0, lng: -80.0 };
		const result50 = compareRecords(
			customRecord,
			farCoords,
			undefined,
			"1.2.3.4",
			4,
			"test",
			50,
		);
		const result5000 = compareRecords(
			customRecord,
			farCoords,
			undefined,
			"1.2.3.4",
			4,
			"test",
			5000,
		);
		const coords50 = result50.fields.find((f) => f.field === "lat/lng");
		const coords5000 = result5000.fields.find((f) => f.field === "lat/lng");
		expect(coords50?.status).toBe("mismatch");
		expect(coords5000?.status).toBe("match");
	});

	it("should set ip, version, and label on result", () => {
		const result = compareRecords(
			customRecord,
			maxmindRecord,
			undefined,
			"2001:db8::1",
			6,
			"test-label",
		);
		expect(result.ip).toBe("2001:db8::1");
		expect(result.version).toBe(6);
		expect(result.label).toBe("test-label");
	});

	it("should include context when custom record has an ASN", () => {
		const customWithAsn = {
			...customRecord,
			asn: 15169,
			asnOrg: "GOOGLE",
			networkType: "hosting",
			locationConfidence: 0.9,
		};
		const result = compareRecords(
			customWithAsn,
			maxmindRecord,
			undefined,
			"8.8.8.8",
			4,
			"Google DNS",
		);
		expect(result.context).toBeDefined();
		expect(result.context?.asn).toBe(15169);
		expect(result.context?.asnOrg).toBe("GOOGLE");
	});
});

describe("compareAgainstTruth", () => {
	const sampleResult = {
		country: "US",
		region: "California",
		city: "Stanford",
		postalCode: "94305",
		lat: 37.4275,
		lng: -122.1697,
		timezone: "America/Los_Angeles",
		geonameId: 0,
	};

	it("should match all fields when present and equal", () => {
		const match = compareAgainstTruth(sampleResult, {
			country: "US",
			region: "California",
			city: "Stanford",
		});
		expect(match.country).toBe(true);
		expect(match.region).toBe(true);
		expect(match.city).toBe(true);
		expect(match.hasCountry).toBe(true);
		expect(match.hasRegion).toBe(true);
		expect(match.hasCity).toBe(true);
	});

	it("should normalize case and diacritics for matching", () => {
		const match = compareAgainstTruth(
			{ ...sampleResult, city: "STANFORD" },
			{ country: "us", region: "california", city: "Stanford" },
		);
		expect(match.country).toBe(true);
		expect(match.region).toBe(true);
		expect(match.city).toBe(true);
	});

	it("should report mismatches", () => {
		const match = compareAgainstTruth(
			{ ...sampleResult, region: "Nevada", city: "Reno" },
			{ country: "US", region: "California", city: "Stanford" },
		);
		expect(match.country).toBe(true);
		expect(match.region).toBe(false);
		expect(match.city).toBe(false);
	});

	it("should return all-false when result is undefined", () => {
		const match = compareAgainstTruth(undefined, {
			country: "US",
			region: "California",
			city: "Stanford",
		});
		expect(match.country).toBe(false);
		expect(match.region).toBe(false);
		expect(match.city).toBe(false);
		expect(match.hasCountry).toBe(true);
		expect(match.hasRegion).toBe(true);
		expect(match.hasCity).toBe(true);
	});

	it("should mark hasX false when truth field is missing", () => {
		const match = compareAgainstTruth(sampleResult, { country: "US" });
		expect(match.hasCountry).toBe(true);
		expect(match.hasRegion).toBe(false);
		expect(match.hasCity).toBe(false);
		expect(match.region).toBe(false);
		expect(match.city).toBe(false);
	});

	it("should not match when actual field is empty", () => {
		const match = compareAgainstTruth(
			{ ...sampleResult, region: "" },
			{ country: "US", region: "California" },
		);
		expect(match.country).toBe(true);
		expect(match.region).toBe(false);
	});

	it("should match city via aliases", () => {
		const match = compareAgainstTruth(
			{
				...sampleResult,
				city: "London",
				cityAliases: ["City of London", "Londres"],
			},
			{ country: "US", city: "City of London" },
		);
		expect(match.city).toBe(true);
	});

	it("should not match city when alias is from a different place (negative: Belmopan vs Orange Walk)", () => {
		const match = compareAgainstTruth(
			{
				...sampleResult,
				city: "Belmopan",
				cityAliases: ["Belmopán"],
			},
			{ country: "US", city: "Orange Walk" },
		);
		expect(match.city).toBe(false);
	});

	it("regression: London should match alias City of London", () => {
		const match = compareAgainstTruth(
			{
				...sampleResult,
				city: "London",
				cityAliases: ["City of London", "Greater London"],
			},
			{ country: "US", city: "City of London" },
		);
		expect(match.city).toBe(true);
	});

	it("regression: Diegem should match alias Machelen (Diegem) only from same place identity", () => {
		// Same geonameId means same place identity
		const match = compareAgainstTruth(
			{
				...sampleResult,
				city: "Machelen",
				cityAliases: ["Machelen (Diegem)", "Diegem"],
			},
			{ country: "US", city: "Diegem" },
		);
		expect(match.city).toBe(true);
	});

	it("regression: Belmopan must not match Orange Walk", () => {
		const match = compareAgainstTruth(
			{
				...sampleResult,
				city: "Belmopan",
				cityAliases: ["Belmopán", "Capital City"],
			},
			{ country: "US", city: "Orange Walk" },
		);
		expect(match.city).toBe(false);
	});

	it("should match city without aliases when direct match", () => {
		const match = compareAgainstTruth(
			{ ...sampleResult, city: "Stanford", cityAliases: [] },
			{ country: "US", city: "Stanford" },
		);
		expect(match.city).toBe(true);
	});

	it("should handle undefined cityAliases gracefully", () => {
		const match = compareAgainstTruth(sampleResult, {
			country: "US",
			city: "Stanford",
		});
		expect(match.city).toBe(true);
	});

	it("should return false for country when truth has no country field", () => {
		const match = compareAgainstTruth(sampleResult, { region: "California" });
		expect(match.hasCountry).toBe(false);
		expect(match.country).toBe(false);
		expect(match.region).toBe(true);
	});
});
