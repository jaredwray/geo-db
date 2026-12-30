import { fromUint32 } from "../ip/ipv4.js";

export interface AsnResult {
	asn: number;
	asnOrg: string;
	asnCountry: string;
	networkType: string;
}

export interface AsnResolver {
	/** Resolve only when one source range contains the entire inclusive interval. */
	resolveV4(startIp: number, endIp?: number): AsnResult;
	resolveV6(startBin: Buffer, endBin?: Buffer): AsnResult;
}

const EMPTY_RESULT: AsnResult = {
	asn: 0,
	asnOrg: "",
	asnCountry: "",
	networkType: "",
};

interface V4Entry {
	start: number;
	end: number;
	result: AsnResult;
}

interface V6Entry {
	startBin: Buffer;
	endBin: Buffer;
	result: AsnResult;
}

export function createInMemoryAsnResolver(
	v4Entries: V4Entry[],
	v6Entries: V6Entry[],
): AsnResolver {
	// Sort by start for binary search
	v4Entries.sort((a, b) => a.start - b.start);
	v6Entries.sort((a, b) => Buffer.compare(a.startBin, b.startBin));

	// Inclusive intervals must be disjoint for binary search to be unambiguous.
	for (let i = 1; i < v4Entries.length; i++) {
		const previous = v4Entries[i - 1];
		const current = v4Entries[i];
		if (current.start <= previous.end) {
			throw new Error(
				`Overlapping IPv4 ASN ranges: ${fromUint32(previous.start)}-${fromUint32(previous.end)} (AS${previous.result.asn}) and ${fromUint32(current.start)}-${fromUint32(current.end)} (AS${current.result.asn})`,
			);
		}
	}
	for (let i = 1; i < v6Entries.length; i++) {
		const previous = v6Entries[i - 1];
		const current = v6Entries[i];
		if (Buffer.compare(current.startBin, previous.endBin) <= 0) {
			throw new Error(
				`Overlapping IPv6 ASN ranges: ${previous.startBin.toString("hex")}-${previous.endBin.toString("hex")} (AS${previous.result.asn}) and ${current.startBin.toString("hex")}-${current.endBin.toString("hex")} (AS${current.result.asn})`,
			);
		}
	}

	const v4Cache = new Map<string, AsnResult>();
	const v6Cache = new Map<string, AsnResult>();

	return {
		resolveV4(ip: number, end = ip): AsnResult {
			if (end < ip) return EMPTY_RESULT;
			const key = `${ip}:${end}`;
			const cached = v4Cache.get(key);
			if (cached !== undefined) {
				return cached;
			}

			const result = binarySearchV4(v4Entries, ip, end);
			v4Cache.set(key, result);
			return result;
		},

		resolveV6(bin: Buffer, end = bin): AsnResult {
			if (Buffer.compare(end, bin) < 0) return EMPTY_RESULT;
			const key = `${bin.toString("hex")}:${end.toString("hex")}`;
			const cached = v6Cache.get(key);
			if (cached !== undefined) {
				return cached;
			}

			const result = binarySearchV6(v6Entries, bin, end);
			v6Cache.set(key, result);
			return result;
		},
	};
}

function binarySearchV4(
	entries: V4Entry[],
	ip: number,
	end: number,
): AsnResult {
	let lo = 0;
	let hi = entries.length - 1;
	while (lo <= hi) {
		const mid = (lo + hi) >>> 1;
		const entry = entries[mid];
		if (ip < entry.start) {
			hi = mid - 1;
		} else if (ip > entry.end) {
			lo = mid + 1;
		} else {
			return end <= entry.end ? entry.result : EMPTY_RESULT;
		}
	}

	return EMPTY_RESULT;
}

function binarySearchV6(
	entries: V6Entry[],
	bin: Buffer,
	end: Buffer,
): AsnResult {
	let lo = 0;
	let hi = entries.length - 1;
	while (lo <= hi) {
		const mid = (lo + hi) >>> 1;
		const entry = entries[mid];
		if (Buffer.compare(bin, entry.startBin) < 0) {
			hi = mid - 1;
		} else if (Buffer.compare(bin, entry.endBin) > 0) {
			lo = mid + 1;
		} else {
			return Buffer.compare(end, entry.endBin) <= 0
				? entry.result
				: EMPTY_RESULT;
		}
	}

	return EMPTY_RESULT;
}
