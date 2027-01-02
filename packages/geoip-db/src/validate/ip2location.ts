import { IP2Location } from "ip2location-nodejs";
import type { LookupResult } from "./compare.js";

export interface Ip2Reader {
	lookup(ip: string): LookupResult | undefined;
	/** The date of the database, for example 2027.1.1. */
	version(): string;
	close(): void;
}

// IP2Location returns "?" for every field when a valid IP isn't in the DB,
// and specific sentinel strings for errors like invalid IPs or unsupported
// formats (e.g. IPv6 lookups against a DB11 IPv4-only file).
const SENTINEL_VALUES = new Set([
	"?",
	"INVALID_IP_ADDRESS",
	"MISSING_FILE",
	"IPV6_NOT_SUPPORTED",
	"INVALID_BIN_DATABASE_FILE",
]);

function isSentinel(value: string | undefined): boolean {
	return value !== undefined && SENTINEL_VALUES.has(value);
}

function toNumber(value: string | number | undefined): number {
	if (typeof value === "number") {
		return value;
	}

	if (typeof value === "string") {
		const parsed = Number.parseFloat(value);
		return Number.isFinite(parsed) ? parsed : 0;
	}

	return 0;
}

function cleanString(value: string | undefined): string {
	if (!value || isSentinel(value)) {
		return "";
	}

	return value;
}

export function openIp2Reader(binPath: string): Ip2Reader {
	const ip2 = new IP2Location();
	ip2.open(binPath);

	return {
		lookup(ip: string): LookupResult | undefined {
			const r = ip2.getAll(ip);
			if (!r || isSentinel(r.countryShort)) {
				return undefined;
			}

			return {
				country: cleanString(r.countryShort),
				region: cleanString(r.region),
				city: cleanString(r.city),
				postalCode: cleanString(r.zipCode),
				lat: toNumber(r.latitude),
				lng: toNumber(r.longitude),
				timezone: cleanString(r.timeZone),
				geonameId: 0,
			};
		},
		version: () => ip2.getDatabaseVersion(),
		close(): void {
			ip2.close();
		},
	};
}
