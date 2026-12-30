import { describe, expect, it } from "vitest";
import { createInMemoryAsnResolver } from "../../src/derive/asn.js";
import { toUint32 } from "../../src/ip/ipv4.js";
import { to16ByteBEBuffer } from "../../src/ip/ipv6.js";

describe("createInMemoryAsnResolver", () => {
	it("requires full IPv4 containment and isolates point/range cache entries", () => {
		const resolver = createInMemoryAsnResolver(
			[
				makeV4("255.255.255.240", "255.255.255.245", 64512, "A"),
				makeV4("255.255.255.247", "255.255.255.255", 64513, "B"),
			],
			[],
		);
		const ip = (suffix: number) => toUint32(`255.255.255.${suffix}`);
		expect(resolver.resolveV4(ip(240)).asn).toBe(64512);
		for (const [start, end, expected] of [
			[240, 245, 64512],
			[241, 244, 64512],
			[245, 245, 64512],
			[240, 246, 0],
			[240, 247, 0],
			[246, 247, 0],
			[239, 245, 0],
			[247, 255, 64513],
			[255, 255, 64513],
			[248, 247, 0],
		]) {
			expect(resolver.resolveV4(ip(start), ip(end)).asn).toBe(expected);
			expect(resolver.resolveV4(ip(start), ip(end)).asn).toBe(expected);
		}
		expect(resolver.resolveV4(ip(240)).asn).toBe(64512);
	});

	it("requires full IPv6 containment without rounding adjacent high addresses", () => {
		const ip = (suffix: string) =>
			to16ByteBEBuffer(`ffff:ffff:ffff:ffff:ffff:ffff:ffff:${suffix}`);
		const resolver = createInMemoryAsnResolver(
			[],
			[
				{
					startBin: ip("fff0"),
					endBin: ip("fff5"),
					result: { asn: 64512, asnOrg: "A", asnCountry: "", networkType: "" },
				},
				{
					startBin: ip("fff7"),
					endBin: ip("ffff"),
					result: { asn: 64513, asnOrg: "B", asnCountry: "", networkType: "" },
				},
			],
		);
		expect(resolver.resolveV6(ip("fff0")).asn).toBe(64512);
		for (const [start, end, expected] of [
			["fff0", "fff5", 64512],
			["fff1", "fff4", 64512],
			["fff5", "fff5", 64512],
			["fff0", "fff6", 0],
			["fff0", "fff7", 0],
			["fff6", "fff7", 0],
			["ffef", "fff5", 0],
			["fff7", "ffff", 64513],
			["ffff", "ffff", 64513],
			["fff8", "fff7", 0],
		] as const) {
			expect(resolver.resolveV6(ip(start), ip(end)).asn).toBe(expected);
			expect(resolver.resolveV6(ip(start), ip(end)).asn).toBe(expected);
		}
		expect(resolver.resolveV6(ip("fff0")).asn).toBe(64512);
	});

	it.each([
		[0, 255, 0, 255], // duplicate, including identical metadata
		[0, 255, 128, 200], // nested
		[0, 127, 127, 255], // shared inclusive endpoint
		[0, 127, 64, 255], // partial overlap
		[128, 255, 0, 200], // unsorted overlap
	])("rejects overlapping IPv4 ranges %i-%i and %i-%i", (a, b, c, d) => {
		expect(() =>
			createInMemoryAsnResolver(
				[
					makeV4(`192.0.2.${a}`, `192.0.2.${b}`, 64512, "Example"),
					makeV4(`192.0.2.${c}`, `192.0.2.${d}`, 64512, "Example"),
				],
				[],
			),
		).toThrow("Overlapping IPv4 ASN ranges:");
	});
	it.each([
		["ff00", "ffff", "ff00", "ffff"],
		["ff00", "ffff", "ff80", "ff90"],
		["ff00", "ff7f", "ff7f", "ffff"],
		["ff00", "ff7f", "ff40", "ffff"],
		["ff80", "ffff", "ff00", "ff90"],
	])("rejects overlapping IPv6 ranges %s-%s and %s-%s", (a, b, c, d) => {
		const ip = (suffix: string) =>
			`ffff:ffff:ffff:ffff:ffff:ffff:ffff:${suffix}`;
		expect(() =>
			createInMemoryAsnResolver(
				[],
				[
					makeV6(ip(a), ip(b), 64512, "Example"),
					makeV6(ip(c), ip(d), 64513, "Other"),
				],
			),
		).toThrow("Overlapping IPv6 ASN ranges:");
	});
	it("accepts unsorted adjacent ranges and preserves gaps in both families", () => {
		const resolver = createInMemoryAsnResolver(
			[
				makeV4("192.0.2.128", "192.0.2.255", 64513, "B"),
				makeV4("192.0.2.0", "192.0.2.127", 64512, "A"),
				makeV4("192.0.3.1", "192.0.3.1", 64514, "C"),
			],
			[
				makeV6("2001:db8::80", "2001:db8::ff", 64513, "B"),
				makeV6("2001:db8::", "2001:db8::7f", 64512, "A"),
				makeV6("2001:db8::101", "2001:db8::101", 64514, "C"),
			],
		);
		for (const [v4, v6, asn] of [
			["192.0.2.127", "2001:db8::7f", 64512],
			["192.0.2.128", "2001:db8::80", 64513],
			["192.0.3.0", "2001:db8::100", 0],
			["192.0.3.1", "2001:db8::101", 64514],
		] as const) {
			expect(resolver.resolveV4(toUint32(v4)).asn).toBe(asn);
			expect(resolver.resolveV6(to16ByteBEBuffer(v6)).asn).toBe(asn);
		}
	});
	function makeV4(
		start: string,
		end: string,
		asn: number,
		org: string,
		networkType = "",
		asnCountry = "",
	) {
		return {
			start: toUint32(start),
			end: toUint32(end),
			result: { asn, asnOrg: org, asnCountry, networkType },
		};
	}

	function makeV6(
		start: string,
		end: string,
		asn: number,
		org: string,
		networkType = "",
		asnCountry = "",
	) {
		return {
			startBin: to16ByteBEBuffer(start),
			endBin: to16ByteBEBuffer(end),
			result: { asn, asnOrg: org, asnCountry, networkType },
		};
	}

	it("resolveV4 — should resolve ASN for IP in range", () => {
		const resolver = createInMemoryAsnResolver(
			[makeV4("8.8.8.0", "8.8.8.255", 15169, "GOOGLE", "", "US")],
			[],
		);
		const result = resolver.resolveV4(toUint32("8.8.8.8"));
		expect(result.asn).toBe(15169);
		expect(result.asnOrg).toBe("GOOGLE");
		expect(result.asnCountry).toBe("US");
	});

	it("resolveV6 — should resolve ASN for IPv6 in range", () => {
		const resolver = createInMemoryAsnResolver(
			[],
			[
				makeV6(
					"2001:4860::",
					"2001:4860:ffff:ffff:ffff:ffff:ffff:ffff",
					15169,
					"GOOGLE",
					"",
					"US",
				),
			],
		);
		const result = resolver.resolveV6(to16ByteBEBuffer("2001:4860:4860::8888"));
		expect(result.asn).toBe(15169);
		expect(result.asnOrg).toBe("GOOGLE");
		expect(result.asnCountry).toBe("US");
	});

	it("resolveV4 not found — should return empty result when no range matches", () => {
		const resolver = createInMemoryAsnResolver([], []);
		const result = resolver.resolveV4(toUint32("192.168.1.1"));
		expect(result).toEqual({
			asn: 0,
			asnOrg: "",
			asnCountry: "",
			networkType: "",
		});
	});

	it("resolveV6 not found — should return empty result when no range matches", () => {
		const resolver = createInMemoryAsnResolver([], []);
		const result = resolver.resolveV6(to16ByteBEBuffer("fe80::1"));
		expect(result.asn).toBe(0);
		expect(result.asnOrg).toBe("");
		expect(result.asnCountry).toBe("");
		expect(result.networkType).toBe("");
	});

	it("V4 cache — should return same result on repeated queries", () => {
		const resolver = createInMemoryAsnResolver(
			[makeV4("8.8.8.0", "8.8.8.255", 15169, "GOOGLE")],
			[],
		);
		const ip = toUint32("8.8.8.8");
		const first = resolver.resolveV4(ip);
		const second = resolver.resolveV4(ip);
		expect(first).toBe(second);
		expect(first.asn).toBe(15169);
	});

	it("V6 cache — should return same result on repeated queries", () => {
		const resolver = createInMemoryAsnResolver(
			[],
			[
				makeV6(
					"2001:4860::",
					"2001:4860:ffff:ffff:ffff:ffff:ffff:ffff",
					15169,
					"GOOGLE",
				),
			],
		);
		const bin = to16ByteBEBuffer("2001:4860:4860::8888");
		const first = resolver.resolveV6(bin);
		const second = resolver.resolveV6(bin);
		expect(first).toBe(second);
		expect(first.asn).toBe(15169);
	});

	it("networkType — should return networkType field correctly", () => {
		const resolver = createInMemoryAsnResolver(
			[makeV4("8.8.8.0", "8.8.8.255", 15169, "GOOGLE", "hosting")],
			[],
		);
		const result = resolver.resolveV4(toUint32("8.8.8.8"));
		expect(result.networkType).toBe("hosting");
	});

	it("resolveV4 — should return empty for IP below range", () => {
		const resolver = createInMemoryAsnResolver(
			[makeV4("8.8.8.0", "8.8.8.255", 15169, "GOOGLE")],
			[],
		);
		const result = resolver.resolveV4(toUint32("1.1.1.1"));
		expect(result.asn).toBe(0);
	});

	it("resolveV6 — should return empty for IP below all ranges", () => {
		const resolver = createInMemoryAsnResolver(
			[],
			[
				makeV6(
					"2001:4860::",
					"2001:4860:ffff:ffff:ffff:ffff:ffff:ffff",
					15169,
					"GOOGLE",
				),
			],
		);
		const result = resolver.resolveV6(to16ByteBEBuffer("2001:200::1"));
		expect(result.asn).toBe(0);
	});

	it("resolveV6 — should return empty for IP above all ranges", () => {
		const resolver = createInMemoryAsnResolver(
			[],
			[
				makeV6(
					"2001:4860::",
					"2001:4860:ffff:ffff:ffff:ffff:ffff:ffff",
					15169,
					"GOOGLE",
				),
			],
		);
		const result = resolver.resolveV6(to16ByteBEBuffer("2001:ffff::1"));
		expect(result.asn).toBe(0);
	});

	it("multiple v6 ranges — should resolve each IPv6 to the correct ASN", () => {
		const resolver = createInMemoryAsnResolver(
			[],
			[
				makeV6(
					"2001:4860::",
					"2001:4860:ffff:ffff:ffff:ffff:ffff:ffff",
					15169,
					"GOOGLE",
				),
				makeV6(
					"2606:4700::",
					"2606:4700:ffff:ffff:ffff:ffff:ffff:ffff",
					13335,
					"CLOUDFLARENET",
				),
			],
		);
		const google = resolver.resolveV6(to16ByteBEBuffer("2001:4860:4860::8888"));
		const cf = resolver.resolveV6(to16ByteBEBuffer("2606:4700::1111"));
		expect(google.asn).toBe(15169);
		expect(cf.asn).toBe(13335);
	});

	it("multiple ranges — should resolve each IP to the correct ASN", () => {
		const resolver = createInMemoryAsnResolver(
			[
				makeV4("8.8.8.0", "8.8.8.255", 15169, "GOOGLE"),
				makeV4("1.1.1.0", "1.1.1.255", 13335, "CLOUDFLARENET"),
			],
			[],
		);
		const google = resolver.resolveV4(toUint32("8.8.8.8"));
		const cloudflare = resolver.resolveV4(toUint32("1.1.1.1"));
		expect(google.asn).toBe(15169);
		expect(google.asnOrg).toBe("GOOGLE");
		expect(cloudflare.asn).toBe(13335);
		expect(cloudflare.asnOrg).toBe("CLOUDFLARENET");
	});
});
