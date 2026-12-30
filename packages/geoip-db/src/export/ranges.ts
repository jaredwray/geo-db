import { isIP } from "node:net";
import { toUint32 } from "../ip/ipv4.js";
import { to16ByteBEBuffer } from "../ip/ipv6.js";
import type { PublicRange } from "../release/sqlite.js";

export interface Interval {
	family: 4 | 6;
	start: bigint;
	end: bigint;
}

export function interval(row: PublicRange): Interval {
	const width = row.family === 4 ? 4 : 16;
	if (
		![4, 6].includes(row.family) ||
		row.start.length !== width ||
		row.end.length !== width
	)
		throw new Error("Invalid canonical range width");
	const start = BigInt(`0x${row.start.toString("hex")}`);
	const end = BigInt(`0x${row.end.toString("hex")}`);
	if (start > end) throw new Error("Reversed canonical range");
	// MMDB's IPv6 ::/96 subtree is the storage location for IPv4 records.
	if (row.family === 6 && start < 1n << 32n)
		throw new Error("IPv6 range collides with the MMDB IPv4 subtree");
	return { family: row.family, start, end };
}

export function address(value: bigint, family: 4 | 6): string {
	if (family === 4)
		return [24n, 16n, 8n, 0n]
			.map((shift) => Number((value >> shift) & 255n))
			.join(".");
	const hex = value.toString(16).padStart(32, "0");
	return Array.from({ length: 8 }, (_, i) => hex.slice(i * 4, i * 4 + 4)).join(
		":",
	);
}

/** Greedy alignment plus remaining length gives the exact minimal CIDR cover. */
export function* cidrs(range: Interval): Generator<string> {
	const bits = range.family === 4 ? 32 : 128;
	let start = range.start;
	while (start <= range.end) {
		let size = start === 0n ? 1n << BigInt(bits) : start & -start;
		while (size > range.end - start + 1n) size >>= 1n;
		const hostBits = size.toString(2).length - 1;
		yield `${address(start, range.family)}/${bits - hostBits}`;
		start += size;
	}
}

export function parseNetwork(network: string): Interval {
	const parts = network.split("/");
	const family = isIP(parts[0]);
	const prefix = Number(parts[1]);
	const bits = family === 4 ? 32 : 128;
	if (parts.length !== 2 || !family || !/^\d+$/.test(parts[1]) || prefix > bits)
		throw new Error(`Invalid exported network: ${network}`);
	const start =
		family === 4
			? BigInt(toUint32(parts[0]))
			: BigInt(`0x${to16ByteBEBuffer(parts[0]).toString("hex")}`);
	const size = 1n << BigInt(bits - prefix);
	if (start % size !== 0n)
		throw new Error(`Unaligned exported network: ${network}`);
	return { family: family as 4 | 6, start, end: start + size - 1n };
}
