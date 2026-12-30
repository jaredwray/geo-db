import { describe, expect, it } from "vitest";
import {
	address,
	cidrs,
	interval,
	parseNetwork,
} from "../../src/export/ranges.js";

describe("exact MMDB range covers", () => {
	it.each([4, 6] as const)(
		"covers the whole IPv%i universe and its last address",
		(family) => {
			const last = (1n << BigInt(family === 4 ? 32 : 128)) - 1n;
			expect([...cidrs({ family, start: 0n, end: last })]).toEqual([
				`${address(0n, family)}/0`,
			]);
			expect([...cidrs({ family, start: last, end: last })]).toEqual([
				`${address(last, family)}/${family === 4 ? 32 : 128}`,
			]);
		},
	);
	it("preserves unaligned endpoints without widening or double precision", () => {
		expect([...cidrs({ family: 4, start: 1n, end: 6n })]).toEqual([
			"0.0.0.1/32",
			"0.0.0.2/31",
			"0.0.0.4/31",
			"0.0.0.6/32",
		]);
		const start = (1n << 100n) + (1n << 64n) - 2n;
		const cover = [...cidrs({ family: 6, start, end: start + 3n })].map(
			parseNetwork,
		);
		expect(cover).toEqual([
			{ family: 6, start, end: start + 1n },
			{ family: 6, start: start + 2n, end: start + 3n },
		]);
	});
	it.each([4, 6] as const)(
		"has contiguous minimal coverage for seeded IPv%i intervals",
		(family) => {
			const mask = (1n << BigInt(family === 4 ? 32 : 128)) - 1n;
			let seed = 7654321n;
			for (let i = 0; i < 100; i++) {
				seed = (seed * 6364136223846793005n + 1442695040888963407n) & mask;
				const start = seed / 2n,
					end = start + (seed % 65536n);
				const cover = [...cidrs({ family, start, end })].map(parseNetwork);
				expect(cover[0].start).toBe(start);
				expect(cover.at(-1)?.end).toBe(end);
				for (let j = 1; j < cover.length; j++) {
					const a = cover[j - 1],
						b = cover[j],
						size = a.end - a.start + 1n;
					expect(b.start).toBe(a.end + 1n);
					expect(
						size === b.end - b.start + 1n && a.start % (2n * size) === 0n,
					).toBe(false);
				}
			}
		},
	);
	it("validates canonical widths, order, and the reserved MMDB subtree", () => {
		expect(
			interval({
				family: 4,
				start: Buffer.from("01000001", "hex"),
				end: Buffer.from("01000006", "hex"),
			}),
		).toEqual({ family: 4, start: 0x01000001n, end: 0x01000006n });
		expect(
			interval({
				family: 6,
				start: Buffer.from("20010000000000000000000000000001", "hex"),
				end: Buffer.from("20010000000000000000000000000002", "hex"),
			}),
		).toEqual({
			family: 6,
			start: 0x20010000000000000000000000000001n,
			end: 0x20010000000000000000000000000002n,
		});
		for (const row of [
			{ family: 3, start: Buffer.alloc(16), end: Buffer.alloc(16) },
			{ family: 4, start: Buffer.alloc(3), end: Buffer.alloc(4) },
			{ family: 4, start: Buffer.alloc(4), end: Buffer.alloc(3) },
			{
				family: 4,
				start: Buffer.from([1, 0, 0, 2]),
				end: Buffer.from([1, 0, 0, 1]),
			},
			{ family: 6, start: Buffer.alloc(16), end: Buffer.alloc(16) },
		])
			expect(() => interval(row as Parameters<typeof interval>[0])).toThrow();
	});
	it.each([
		"",
		"invalid/24",
		"1.2.3.4/24/0",
		"1.2.3.4/",
		"1.2.3.4/-1",
		"1.2.3.4/33",
		"2001::/129",
		"1.2.3.4/24",
	])("rejects invalid network %s", (network) =>
		expect(() => parseNetwork(network)).toThrow(),
	);
});
