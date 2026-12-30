import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
	GLOBAL_EXCEPTIONS_IPV4,
	GLOBAL_EXCEPTIONS_IPV6,
	IPV4_MAPPED_BLOCK,
	SPECIAL_PURPOSE_IPV4,
	SPECIAL_PURPOSE_IPV6,
	type SpecialPurposeEntry,
} from "../src/special-purpose";

const entry = (cidr: z.ZodType) =>
	z.tuple([cidr, z.string().min(1)]).readonly();

describe("special-purpose address registry", () => {
	it.each<[string, readonly SpecialPurposeEntry[], z.ZodType]>([
		["special-purpose IPv4", SPECIAL_PURPOSE_IPV4, entry(z.cidrv4())],
		["global IPv4 exceptions", GLOBAL_EXCEPTIONS_IPV4, entry(z.cidrv4())],
		["special-purpose IPv6", SPECIAL_PURPOSE_IPV6, entry(z.cidrv6())],
		["global IPv6 exceptions", GLOBAL_EXCEPTIONS_IPV6, entry(z.cidrv6())],
	])("%s entries are CIDR blocks with a purpose", (_, entries, schema) => {
		for (const block of entries) expect(schema.parse(block)).toEqual(block);
	});

	it("lists the IPv4-mapped block with the IPv6 special-purpose space", () => {
		expect(SPECIAL_PURPOSE_IPV6.map(([cidr]) => cidr)).toContain(
			IPV4_MAPPED_BLOCK,
		);
	});
});
