import { z } from "zod";

export const schemaVersion = z.literal("1");
export const identifier = z
	.string()
	.regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/);
export const sha256 = z.string().regex(/^[a-f0-9]{64}$/);
export const text = z.string().trim().min(1).max(1000);
export const timestamp = z.iso.datetime();
export const count = z
	.number()
	.int()
	.nonnegative()
	.max(Number.MAX_SAFE_INTEGER);
export const httpsUrl = z.url({ protocol: /^https$/ });
export const countryCode = z.string().regex(/^[A-Z]{2}$/);
export const ipAddress = z.union([z.ipv4(), z.ipv6()]);
export const coordinatesSchema = z.strictObject({
	lat: z.number().min(-90).max(90),
	lng: z.number().min(-180).max(180),
});

/** Fixed-width hexadecimal endpoints compare exactly without JS number coercion. */
export const rangeSchema = z
	.discriminatedUnion("family", [
		z.strictObject({
			family: z.literal(4),
			start: z.string().regex(/^[a-f0-9]{8}$/),
			end: z.string().regex(/^[a-f0-9]{8}$/),
		}),
		z.strictObject({
			family: z.literal(6),
			start: z.string().regex(/^[a-f0-9]{32}$/),
			end: z.string().regex(/^[a-f0-9]{32}$/),
		}),
	])
	.refine(
		(range) => range.start <= range.end,
		"Range start must not exceed end",
	);
