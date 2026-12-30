import { z } from "zod";
import {
	coordinatesSchema,
	countryCode,
	identifier,
	rangeSchema,
	schemaVersion,
	text,
} from "./common";

/** Country names stay English; codes have a separate field. Missing values are null. */
export const locationSchema = z.strictObject({
	country: text.nullable(),
	countryCode: countryCode.nullable(),
	region: text.nullable(),
	city: text.nullable(),
	postalCode: text.nullable(),
	coordinates: coordinatesSchema.nullable(),
	timezone: text.nullable(),
	geonameId: z
		.number()
		.int()
		.positive()
		.max(Number.MAX_SAFE_INTEGER)
		.nullable(),
});
export const locationRecordSchema = z
	.strictObject({
		schemaVersion,
		range: rangeSchema,
		location: locationSchema,
		provenance: z.partialRecord(
			locationSchema.keyof(),
			z.array(identifier).min(1),
		),
	})
	.refine(
		(record) =>
			Object.entries(record.location).every(
				([field, value]) =>
					value === null || Object.hasOwn(record.provenance, field),
			),
		"Populated fields require provenance",
	);

/** ASN registration country never substitutes for physical location country. */
export const asnRecordSchema = z.strictObject({
	schemaVersion,
	range: rangeSchema,
	asn: z.number().int().min(1).max(4294967295),
	organization: text.nullable(),
	registrationCountryCode: countryCode.nullable(),
	sourceIds: z.array(identifier).min(1),
});
export type LocationRecord = z.infer<typeof locationRecordSchema>;
export type AsnRecord = z.infer<typeof asnRecordSchema>;
