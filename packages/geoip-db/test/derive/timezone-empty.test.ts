import { describe, expect, it, vi } from "vitest";

vi.mock("geo-tz", () => ({
	find: vi.fn().mockReturnValue([]),
}));

const { lookupTimezone } = await import("../../src/derive/timezone.js");

describe("lookupTimezone with empty geo-tz result", () => {
	it("should return empty string when geo-tz returns empty array", () => {
		const result = lookupTimezone(40.0, -74.0);
		expect(result).toBe("");
	});
});
