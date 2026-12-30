/** A block as `[CIDR, purpose]`. */
export type SpecialPurposeEntry = readonly [cidr: string, purpose: string];

/**
 * The address space no one can be located in, shared by the database builder
 * and the lookup API: every block the IANA special-purpose registries mark as
 * not globally reachable, plus multicast and deprecated IPv4-compatible IPv6
 * space. Releases contain no records in these blocks, and the API reports an
 * address in them as `private`.
 */
export const SPECIAL_PURPOSE_IPV4: readonly SpecialPurposeEntry[] = [
	["0.0.0.0/8", "this network"],
	["10.0.0.0/8", "private use"],
	["100.64.0.0/10", "shared address space"],
	["127.0.0.0/8", "loopback"],
	["169.254.0.0/16", "link local"],
	["172.16.0.0/12", "private use"],
	["192.0.0.0/24", "IETF protocol assignments"],
	["192.0.2.0/24", "documentation (TEST-NET-1)"],
	["192.88.99.2/32", "6a44 relay anycast"],
	["192.168.0.0/16", "private use"],
	["198.18.0.0/15", "benchmarking"],
	["198.51.100.0/24", "documentation (TEST-NET-2)"],
	["203.0.113.0/24", "documentation (TEST-NET-3)"],
	["224.0.0.0/4", "multicast"],
	["240.0.0.0/4", "reserved"],
];

/** More-specific allocations inside those blocks that the registry marks globally reachable. */
export const GLOBAL_EXCEPTIONS_IPV4: readonly SpecialPurposeEntry[] = [
	["192.0.0.9/32", "Port Control Protocol anycast"],
	["192.0.0.10/32", "TURN anycast"],
];

/**
 * IPv4-mapped IPv6 space. Releases store IPv4 records in their own table, so
 * the IPv6 table has none here; the API classifies a mapped address by the
 * IPv4 address it carries.
 */
export const IPV4_MAPPED_BLOCK = "::ffff:0:0/96";

export const SPECIAL_PURPOSE_IPV6: readonly SpecialPurposeEntry[] = [
	["::/96", "unspecified, loopback, and deprecated IPv4-compatible"],
	[IPV4_MAPPED_BLOCK, "IPv4-mapped"],
	["64:ff9b:1::/48", "local-use IPv4/IPv6 translation"],
	["100::/64", "discard-only"],
	["100:0:0:1::/64", "dummy prefix"],
	["2001::/23", "IETF protocol assignments"],
	["2001:db8::/32", "documentation"],
	["3fff::/20", "documentation"],
	["5f00::/16", "segment routing SIDs"],
	["fc00::/7", "unique local"],
	["fe80::/10", "link local"],
	["ff00::/8", "multicast"],
];

/** Reachable allocations inside `2001::/23`; Teredo's reachability is not asserted, so it is left to the data. */
export const GLOBAL_EXCEPTIONS_IPV6: readonly SpecialPurposeEntry[] = [
	["2001::/32", "Teredo"],
	["2001:1::1/128", "Port Control Protocol anycast"],
	["2001:1::2/128", "TURN anycast"],
	["2001:1::3/128", "DNS-SD service registration anycast"],
	["2001:3::/32", "AMT"],
	["2001:4:112::/48", "AS112-v6"],
	["2001:20::/28", "ORCHIDv2"],
	["2001:30::/28", "drone remote ID"],
];
