import { describe, expect, it } from "vitest";
import { fromUint32, toUint32 } from "../../src/ip/ipv4.js";
import { to16ByteBEBuffer } from "../../src/ip/ipv6.js";
import {
	globalSegmentsV4,
	globalSegmentsV6,
	REACHABLE_EXCEPTIONS,
	specialPurposeIntervals,
	subtractSpecialPurpose,
	UNREACHABLE_BLOCKS,
} from "../../src/ip/scope.js";

function v4(start: string, end: string): [number, number] {
	return [toUint32(start), toUint32(end)];
}

function readable(segments: Array<{ start: number; end: number }>) {
	return segments.map((s) => [fromUint32(s.start), fromUint32(s.end)]);
}

function v6Hex(address: string): string {
	return to16ByteBEBuffer(address).toString("hex");
}

describe("special-purpose intervals", () => {
	it("are sorted and disjoint within each family", () => {
		for (const family of [4, 6] as const) {
			const intervals = specialPurposeIntervals(family);
			expect(intervals.length).toBeGreaterThan(10);
			for (let i = 0; i < intervals.length; i++) {
				expect(intervals[i].start <= intervals[i].end).toBe(true);
				if (i > 0) {
					expect(intervals[i].start > intervals[i - 1].end).toBe(true);
				}
			}
		}
	});

	it("declare the registry blocks that are not globally reachable", () => {
		const cidrs = UNREACHABLE_BLOCKS.map((block) => block.cidr);
		for (const cidr of [
			"10.0.0.0/8",
			"172.16.0.0/12",
			"192.168.0.0/16",
			"100.64.0.0/10",
			"192.0.0.0/24",
			"192.0.2.0/24",
			"198.51.100.0/24",
			"203.0.113.0/24",
			"224.0.0.0/4",
			"240.0.0.0/4",
			"::/96",
			"2001::/23",
			"2001:db8::/32",
			"3fff::/20",
			"5f00::/16",
			"fc00::/7",
			"fe80::/10",
			"ff00::/8",
		]) {
			expect(cidrs).toContain(cidr);
		}
		// Blocks the registry marks reachable, or leaves unasserted, are not declared.
		for (const cidr of [
			"2001:20::/28",
			"2001:30::/28",
			"2002::/16",
			"192.88.99.0/24",
		]) {
			expect(cidrs).not.toContain(cidr);
		}
		const multicast = UNREACHABLE_BLOCKS.find(
			(block) => block.cidr === "224.0.0.0/4",
		);
		expect(multicast).toMatchObject({
			family: 4,
			purpose: "multicast",
			start: BigInt(toUint32("224.0.0.0")),
			end: BigInt(toUint32("239.255.255.255")),
		});
	});

	it("carve the reachable allocations back out", () => {
		expect(REACHABLE_EXCEPTIONS.map((block) => block.cidr)).toEqual([
			"192.0.0.9/32",
			"192.0.0.10/32",
			"2001::/32",
			"2001:1::1/128",
			"2001:1::2/128",
			"2001:1::3/128",
			"2001:3::/32",
			"2001:4:112::/48",
			"2001:20::/28",
			"2001:30::/28",
		]);
		// The IETF protocol assignments block resumes after the adjacent ORCHIDv2
		// and drone remote ID exceptions, each a /28.
		const orchid = BigInt(`0x${v6Hex("2001:20::")}`);
		const around = specialPurposeIntervals(6).filter(
			(interval) =>
				interval.end === orchid - 1n ||
				interval.start === orchid + (2n << 100n),
		);
		expect(around).toHaveLength(2);
	});
});

describe("globalSegmentsV4", () => {
	it.each([
		["entirely private", "10.0.0.1", "10.0.0.9", []],
		["global", "8.8.8.0", "8.8.8.255", [["8.8.8.0", "8.8.8.255"]]],
		[
			"crossing into a block",
			"9.255.255.0",
			"10.0.0.255",
			[["9.255.255.0", "9.255.255.255"]],
		],
		[
			"crossing out of a block",
			"100.127.255.0",
			"100.128.0.255",
			[["100.128.0.0", "100.128.0.255"]],
		],
		[
			"spanning a block",
			"192.0.1.0",
			"192.0.3.255",
			[
				["192.0.1.0", "192.0.1.255"],
				["192.0.3.0", "192.0.3.255"],
			],
		],
		[
			"ending in adjacent blocks",
			"223.255.255.0",
			"255.255.255.255",
			[["223.255.255.0", "223.255.255.255"]],
		],
		["a single reserved address", "255.255.255.255", "255.255.255.255", []],
		[
			"inside the IETF block except its anycast exceptions",
			"192.0.0.0",
			"192.0.0.255",
			[["192.0.0.9", "192.0.0.10"]],
		],
		[
			"in the deprecated 6to4 relay block except the 6a44 anycast address",
			"192.88.99.0",
			"192.88.99.3",
			[
				["192.88.99.0", "192.88.99.1"],
				["192.88.99.3", "192.88.99.3"],
			],
		],
	])("handles a row %s", (_kind, start, end, expected) => {
		expect(readable(globalSegmentsV4(...v4(start, end)))).toEqual(expected);
	});

	it("leaves fourteen global pieces of the whole IPv4 space", () => {
		const pieces = readable(
			globalSegmentsV4(...v4("0.0.0.0", "255.255.255.255")),
		);
		expect(pieces).toHaveLength(14);
		expect(pieces[0]).toEqual(["1.0.0.0", "9.255.255.255"]);
		expect(pieces[1]).toEqual(["11.0.0.0", "100.63.255.255"]);
		expect(pieces[6]).toEqual(["192.0.0.9", "192.0.0.10"]);
		expect(pieces.at(-1)).toEqual(["203.0.114.0", "223.255.255.255"]);
	});
});

describe("globalSegmentsV6", () => {
	it("drops unique local, mapped, and documentation space", () => {
		expect(
			globalSegmentsV6(
				to16ByteBEBuffer("fd00::1"),
				to16ByteBEBuffer("fd00::ff"),
			),
		).toEqual([]);
		expect(
			globalSegmentsV6(
				to16ByteBEBuffer("::ffff:1.2.3.4"),
				to16ByteBEBuffer("::ffff:1.2.3.4"),
			),
		).toEqual([]);
		expect(
			globalSegmentsV6(
				to16ByteBEBuffer("2001:db8::"),
				to16ByteBEBuffer("2001:db8:ffff:ffff:ffff:ffff:ffff:ffff"),
			),
		).toEqual([]);
	});

	it("keeps global rows and splits around a block with 16-byte endpoints", () => {
		const untouched = globalSegmentsV6(
			to16ByteBEBuffer("2001:4860::"),
			to16ByteBEBuffer("2001:4860::ff"),
		);
		expect(untouched).toHaveLength(1);
		expect(untouched[0].startBin.length).toBe(16);
		expect(untouched[0].startBin.toString("hex")).toBe(v6Hex("2001:4860::"));
		expect(untouched[0].endBin.toString("hex")).toBe(v6Hex("2001:4860::ff"));

		const split = globalSegmentsV6(
			to16ByteBEBuffer("2001:db7::"),
			to16ByteBEBuffer("2001:db9::"),
		);
		expect(
			split.map((s) => [s.startBin.toString("hex"), s.endBin.toString("hex")]),
		).toEqual([
			[v6Hex("2001:db7::"), v6Hex("2001:db7:ffff:ffff:ffff:ffff:ffff:ffff")],
			[v6Hex("2001:db9::"), v6Hex("2001:db9::")],
		]);
	});

	it.each([
		["Teredo", "2001::1", true],
		["Port Control Protocol anycast", "2001:1::1", true],
		["an unallocated part of the IETF block", "2001:1::4", false],
		["another unallocated part of the IETF block", "2001:5::", false],
		["benchmarking", "2001:2::1", false],
		["AMT", "2001:3::1", true],
		["AS112-v6", "2001:4:112::1", true],
		["deprecated ORCHID", "2001:10::1", false],
		["ORCHIDv2", "2001:20::1", true],
		["drone remote ID", "2001:30::1", true],
		["documentation", "2001:db8::1", false],
		["6to4", "2002::1", true],
		["the dummy prefix", "100:0:0:1::1", false],
		["segment routing SIDs", "5f00::1", false],
		["global unicast", "2600::1", true],
	])("classifies %s (%s) as locatable=%s", (_kind, address, kept) => {
		const buffer = to16ByteBEBuffer(address);
		expect(globalSegmentsV6(buffer, buffer)).toHaveLength(kept ? 1 : 0);
	});

	it("removes the entire IPv4-compatible subtree while preserving the next address", () => {
		expect(
			subtractSpecialPurpose(6, { start: 0n, end: 1n << 32n }).map((s) => [
				s.start,
				s.end,
			]),
		).toEqual([[1n << 32n, 1n << 32n]]);
		expect(
			subtractSpecialPurpose(6, { start: 2n, end: (1n << 32n) - 1n }),
		).toEqual([]);
	});
});
