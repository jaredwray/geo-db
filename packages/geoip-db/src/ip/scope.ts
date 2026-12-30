import {
	GLOBAL_EXCEPTIONS_IPV4,
	GLOBAL_EXCEPTIONS_IPV6,
	SPECIAL_PURPOSE_IPV4,
	SPECIAL_PURPOSE_IPV6,
} from "@geo-db/contracts/special-purpose";
import { toUint32 } from "./ipv4.js";
import { to16ByteBEBuffer } from "./ipv6.js";

/** An inclusive address interval in a form shared by both families. */
export interface AddressInterval {
	start: bigint;
	end: bigint;
}

export interface SpecialPurposeBlock extends AddressInterval {
	family: 4 | 6;
	cidr: string;
	purpose: string;
}

const LOW_64_BITS = (1n << 64n) - 1n;

/** A 16-byte big-endian address as one integer, without a string round trip. */
function bigIntFromBuffer(buffer: Buffer): bigint {
	return (buffer.readBigUInt64BE(0) << 64n) | buffer.readBigUInt64BE(8);
}

function bufferFromBigInt(value: bigint): Buffer {
	const buffer = Buffer.alloc(16);
	buffer.writeBigUInt64BE(value >> 64n, 0);
	buffer.writeBigUInt64BE(value & LOW_64_BITS, 8);
	return buffer;
}

function parseBlock(
	family: 4 | 6,
	[cidr, purpose]: readonly [string, string],
): SpecialPurposeBlock {
	const [address, prefixText] = cidr.split("/");
	const bits = family === 4 ? 32 : 128;
	const prefix = Number(prefixText);
	const start =
		family === 4
			? BigInt(toUint32(address))
			: bigIntFromBuffer(to16ByteBEBuffer(address));
	const end = start + ((1n << BigInt(bits - prefix)) - 1n);
	return { family, cidr, purpose, start, end };
}

/** The parts of one interval that lie outside a sorted, disjoint list of holes, in address order. */
function subtractIntervals(
	interval: AddressInterval,
	holes: readonly AddressInterval[],
): AddressInterval[] {
	const remaining: AddressInterval[] = [];
	let cursor = interval.start;
	for (const hole of holes) {
		if (hole.end < cursor) {
			continue;
		}
		if (hole.start > interval.end) {
			break;
		}
		if (hole.start > cursor) {
			remaining.push({ start: cursor, end: hole.start - 1n });
		}
		cursor = hole.end + 1n;
		if (cursor > interval.end) {
			break;
		}
	}
	if (cursor <= interval.end) {
		remaining.push({ start: cursor, end: interval.end });
	}
	return remaining;
}

function byStart(a: AddressInterval, b: AddressInterval): number {
	// Only the sign matters, and it survives the conversion for any 128-bit difference.
	return Number(a.start - b.start);
}

/**
 * Non-global registry blocks, multicast, and deprecated IPv4-compatible space,
 * shared with the lookup API through `@geo-db/contracts`. These are excluded
 * from canonical geolocation; ::/96 also stores IPv4 records in mixed MMDBs.
 */
export const UNREACHABLE_BLOCKS: readonly SpecialPurposeBlock[] = [
	...SPECIAL_PURPOSE_IPV4.map((entry) => parseBlock(4, entry)),
	...SPECIAL_PURPOSE_IPV6.map((entry) => parseBlock(6, entry)),
];

/** Allocations inside those blocks that stay locatable. */
export const REACHABLE_EXCEPTIONS: readonly SpecialPurposeBlock[] = [
	...GLOBAL_EXCEPTIONS_IPV4.map((entry) => parseBlock(4, entry)),
	...GLOBAL_EXCEPTIONS_IPV6.map((entry) => parseBlock(6, entry)),
];

function effectiveBlocks(family: 4 | 6): readonly AddressInterval[] {
	const exceptions = REACHABLE_EXCEPTIONS.filter(
		(block) => block.family === family,
	).sort(byStart);
	return UNREACHABLE_BLOCKS.filter((block) => block.family === family)
		.sort(byStart)
		.flatMap((block) => subtractIntervals(block, exceptions));
}

const IPV4_SPECIAL_PURPOSE = effectiveBlocks(4);
const IPV6_SPECIAL_PURPOSE = effectiveBlocks(6);

/** The intervals actually subtracted from rows: sorted and disjoint within the family. */
export function specialPurposeIntervals(
	family: 4 | 6,
): readonly AddressInterval[] {
	return family === 4 ? IPV4_SPECIAL_PURPOSE : IPV6_SPECIAL_PURPOSE;
}

/** The parts of an interval that lie outside every special-purpose block, in address order. */
export function subtractSpecialPurpose(
	family: 4 | 6,
	interval: AddressInterval,
): AddressInterval[] {
	return subtractIntervals(interval, specialPurposeIntervals(family));
}

/** IPv4 endpoints as the canonical tables store them. */
export function globalSegmentsV4(
	start: number,
	end: number,
): Array<{ start: number; end: number }> {
	return subtractSpecialPurpose(4, {
		start: BigInt(start),
		end: BigInt(end),
	}).map((segment) => ({
		start: Number(segment.start),
		end: Number(segment.end),
	}));
}

/** IPv6 endpoints as the canonical tables store them. */
export function globalSegmentsV6(
	startBin: Buffer,
	endBin: Buffer,
): Array<{ startBin: Buffer; endBin: Buffer }> {
	return subtractSpecialPurpose(6, {
		start: bigIntFromBuffer(startBin),
		end: bigIntFromBuffer(endBin),
	}).map((segment) => ({
		startBin: bufferFromBigInt(segment.start),
		endBin: bufferFromBigInt(segment.end),
	}));
}
