import { describe, expect, it } from "vitest";
import { parseCoordinates } from "../../src/geo/coordinates.js";

describe("parseCoordinates", () => {
	it.each([
		["37.386", "-122.0838", 37.386, -122.0838],
		["+90", "-180", 90, -180],
		["-90", "180", -90, 180],
		["0.5", "1.0", 0.5, 1],
		[" 10 ", " 20 ", 10, 20],
		["0", "0", 0, 0],
	])(
		"parses %s, %s as decimal degrees",
		(lat, lng, expectedLat, expectedLng) => {
			expect(parseCoordinates(lat, lng)).toEqual({
				status: "known",
				lat: expectedLat,
				lng: expectedLng,
			});
		},
	);

	it("never yields negative zero", () => {
		const parsed = parseCoordinates("-0", "-0.0");
		expect(parsed.status).toBe("known");
		if (parsed.status === "known") {
			expect(Object.is(parsed.lat, 0)).toBe(true);
			expect(Object.is(parsed.lng, 0)).toBe(true);
		}
	});

	it.each([
		["", ""],
		[" ", ""],
		[undefined, undefined],
	])("treats a blank pair (%j, %j) as an unknown location", (lat, lng) => {
		expect(parseCoordinates(lat, lng)).toEqual({ status: "blank" });
	});

	it.each([
		["37.386", ""],
		["", "-122.0838"],
		["abc", "10"],
		["37.5N", "10"],
		["10", "122,5"],
		[".5", "10"],
		["1.", "10"],
		["10", "1.2.3"],
		["1e2", "10"],
		["NaN", "10"],
		["Infinity", "10"],
		["90.0001", "0"],
		["-90.0001", "0"],
		["0", "180.0001"],
		["0", "-180.0001"],
	])("rejects %s, %s as malformed", (lat, lng) => {
		expect(parseCoordinates(lat, lng)).toEqual({ status: "invalid" });
	});
});
