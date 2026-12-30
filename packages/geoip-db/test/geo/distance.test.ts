import { describe, expect, it } from "vitest";
import { haversineDistance } from "../../src/geo/distance.js";

describe("haversineDistance", () => {
	it("should return 0 for identical coordinates", () => {
		expect(haversineDistance(40.7128, -74.006, 40.7128, -74.006)).toBe(0);
	});

	it("should calculate known distance between NYC and LA", () => {
		const dist = haversineDistance(40.7128, -74.006, 34.0522, -118.2437);
		expect(dist).toBeGreaterThan(3900);
		expect(dist).toBeLessThan(4000);
	});

	it("should calculate known distance between London and Paris", () => {
		const dist = haversineDistance(51.5074, -0.1278, 48.8566, 2.3522);
		expect(dist).toBeGreaterThan(330);
		expect(dist).toBeLessThan(360);
	});
});
