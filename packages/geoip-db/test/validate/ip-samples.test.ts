import { describe, expect, it } from "vitest";
import { isIPv4 } from "../../src/ip/ipv4.js";
import { isIPv6 } from "../../src/ip/ipv6.js";
import {
	generateRandomIPv4Samples,
	generateRandomIPv6Samples,
	getAllSamples,
	getCuratedSamples,
	mulberry32,
} from "../../src/validate/ip-samples.js";

describe("mulberry32", () => {
	it("should produce deterministic output for the same seed", () => {
		const rng1 = mulberry32(42);
		const rng2 = mulberry32(42);
		for (let i = 0; i < 100; i++) {
			expect(rng1()).toBe(rng2());
		}
	});

	it("should produce different output for different seeds", () => {
		const rng1 = mulberry32(1);
		const rng2 = mulberry32(2);
		const vals1 = Array.from({ length: 10 }, () => rng1());
		const vals2 = Array.from({ length: 10 }, () => rng2());
		expect(vals1).not.toEqual(vals2);
	});

	it("should produce values between 0 and 1", () => {
		const rng = mulberry32(123);
		for (let i = 0; i < 1000; i++) {
			const val = rng();
			expect(val).toBeGreaterThanOrEqual(0);
			expect(val).toBeLessThan(1);
		}
	});
});

describe("getCuratedSamples", () => {
	it("should return curated IPv4 and IPv6 samples", () => {
		const samples = getCuratedSamples();
		expect(samples.length).toBeGreaterThan(0);

		const v4 = samples.filter((s) => s.version === 4);
		const v6 = samples.filter((s) => s.version === 6);
		expect(v4.length).toBeGreaterThan(0);
		expect(v6.length).toBeGreaterThan(0);
	});

	it("should have expectedCountry on all curated samples", () => {
		const samples = getCuratedSamples();
		for (const sample of samples) {
			expect(sample.expectedCountry).toBeDefined();
			expect((sample.expectedCountry as string).length).toBe(2);
		}
	});

	it("should have valid IPs", () => {
		const samples = getCuratedSamples();
		for (const sample of samples) {
			if (sample.version === 4) {
				expect(isIPv4(sample.ip)).toBe(true);
			} else {
				expect(isIPv6(sample.ip)).toBe(true);
			}
		}
	});

	it("should have labels on all curated samples", () => {
		const samples = getCuratedSamples();
		for (const sample of samples) {
			expect(sample.label.length).toBeGreaterThan(0);
		}
	});

	it("should include US samples with expectedRegion and expectedCity", () => {
		const samples = getCuratedSamples();
		const usSamples = samples.filter((s) => s.expectedCountry === "US");
		expect(usSamples.length).toBeGreaterThanOrEqual(150);
		for (const sample of usSamples) {
			expect(sample.expectedRegion).toBeDefined();
			expect(sample.expectedCity).toBeDefined();
			expect((sample.expectedRegion as string).length).toBeGreaterThan(0);
			expect((sample.expectedCity as string).length).toBeGreaterThan(0);
		}
	});

	it("should cover all 50 US states + DC in curated samples", () => {
		const samples = getCuratedSamples();
		const states = new Set(
			samples
				.filter((s) => s.expectedCountry === "US")
				.map((s) => s.expectedRegion),
		);
		expect(states.size).toBe(51);
	});
});

describe("generateRandomIPv4Samples", () => {
	it("should generate the requested number of samples", () => {
		const samples = generateRandomIPv4Samples(50, 42);
		expect(samples.length).toBe(50);
	});

	it("should produce deterministic results with the same seed", () => {
		const a = generateRandomIPv4Samples(20, 99);
		const b = generateRandomIPv4Samples(20, 99);
		expect(a.map((s) => s.ip)).toEqual(b.map((s) => s.ip));
	});

	it("should produce different results with different seeds", () => {
		const a = generateRandomIPv4Samples(20, 1);
		const b = generateRandomIPv4Samples(20, 2);
		expect(a.map((s) => s.ip)).not.toEqual(b.map((s) => s.ip));
	});

	it("should only produce valid public IPv4 addresses", () => {
		const samples = generateRandomIPv4Samples(200, 42);
		for (const sample of samples) {
			expect(isIPv4(sample.ip)).toBe(true);
			expect(sample.version).toBe(4);
		}
	});

	it("should not produce private or reserved addresses", () => {
		const samples = generateRandomIPv4Samples(500, 42);
		for (const sample of samples) {
			const parts = sample.ip.split(".").map(Number);
			// Not private
			expect(parts[0]).not.toBe(10);
			expect(parts[0]).not.toBe(127);
			// Not multicast (224-239) or reserved (240-255)
			expect(parts[0]).toBeLessThan(224);
		}
	});

	it("should have sequential labels", () => {
		const samples = generateRandomIPv4Samples(5, 42);
		expect(samples[0].label).toBe("random-ipv4-0000");
		expect(samples[1].label).toBe("random-ipv4-0001");
	});

	it("should not have expectedCountry", () => {
		const samples = generateRandomIPv4Samples(10, 42);
		for (const sample of samples) {
			expect(sample.expectedCountry).toBeUndefined();
		}
	});
});

describe("generateRandomIPv6Samples", () => {
	it("should generate the requested number of samples", () => {
		const samples = generateRandomIPv6Samples(30, 42);
		expect(samples.length).toBe(30);
	});

	it("should produce deterministic results with the same seed", () => {
		const a = generateRandomIPv6Samples(10, 99);
		const b = generateRandomIPv6Samples(10, 99);
		expect(a.map((s) => s.ip)).toEqual(b.map((s) => s.ip));
	});

	it("should produce different results with different seeds", () => {
		const a = generateRandomIPv6Samples(10, 1);
		const b = generateRandomIPv6Samples(10, 2);
		expect(a.map((s) => s.ip)).not.toEqual(b.map((s) => s.ip));
	});

	it("should only produce valid IPv6 addresses in 2000::/3 range", () => {
		const samples = generateRandomIPv6Samples(100, 42);
		for (const sample of samples) {
			expect(isIPv6(sample.ip)).toBe(true);
			expect(sample.version).toBe(6);
			// First group should be in 0x2000-0x3fff range
			const firstGroup = Number.parseInt(sample.ip.split(":")[0], 16);
			expect(firstGroup).toBeGreaterThanOrEqual(0x2000);
			expect(firstGroup).toBeLessThan(0x4000);
		}
	});

	it("should have sequential labels", () => {
		const samples = generateRandomIPv6Samples(3, 42);
		expect(samples[0].label).toBe("random-ipv6-0000");
		expect(samples[1].label).toBe("random-ipv6-0001");
	});
});

describe("getAllSamples", () => {
	it("should combine curated and random samples", () => {
		const curated = getCuratedSamples();
		const all = getAllSamples(10, 5, 42);
		expect(all.length).toBe(curated.length + 10 + 5);
	});

	it("should use default values", () => {
		const all = getAllSamples();
		const curated = getCuratedSamples();
		expect(all.length).toBe(curated.length + 500 + 100);
	});

	it("should have curated samples first", () => {
		const curated = getCuratedSamples();
		const all = getAllSamples(5, 5, 42);
		for (let i = 0; i < curated.length; i++) {
			expect(all[i].ip).toBe(curated[i].ip);
			expect(all[i].expectedCountry).toBeDefined();
		}
	});
});
