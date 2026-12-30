import { describe, expect, it } from "vitest";
import { lookupTimezone } from "../../src/derive/timezone.js";

describe("lookupTimezone", () => {
	it("should return timezone for New York coordinates", () => {
		const tz = lookupTimezone(40.7128, -74.006);
		expect(tz).toBe("America/New_York");
	});

	it("should return timezone for Tokyo coordinates", () => {
		const tz = lookupTimezone(35.6762, 139.6503);
		expect(tz).toBe("Asia/Tokyo");
	});

	it("should return timezone for London coordinates", () => {
		const tz = lookupTimezone(51.5074, -0.1278);
		expect(tz).toBe("Europe/London");
	});

	it("should return timezone for Sydney coordinates", () => {
		const tz = lookupTimezone(-33.8688, 151.2093);
		expect(tz).toBe("Australia/Sydney");
	});

	it("should return empty string for NaN coordinates", () => {
		expect(lookupTimezone(Number.NaN, 0)).toBe("");
		expect(lookupTimezone(0, Number.NaN)).toBe("");
		expect(lookupTimezone(Number.NaN, Number.NaN)).toBe("");
	});

	it("should return empty string for Infinity coordinates", () => {
		expect(lookupTimezone(Number.POSITIVE_INFINITY, 0)).toBe("");
		expect(lookupTimezone(0, Number.NEGATIVE_INFINITY)).toBe("");
	});

	it("should return empty string for out-of-range latitude", () => {
		expect(lookupTimezone(-91, 0)).toBe("");
		expect(lookupTimezone(91, 0)).toBe("");
	});

	it("should return empty string for out-of-range longitude", () => {
		expect(lookupTimezone(0, -181)).toBe("");
		expect(lookupTimezone(0, 181)).toBe("");
	});

	it("should handle boundary coordinates", () => {
		expect(lookupTimezone(0, 0)).toBeTruthy();
		expect(lookupTimezone(90, 180)).toBeTruthy();
		expect(lookupTimezone(-90, -180)).toBeTruthy();
	});
});
