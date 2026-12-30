import { createHash } from "node:crypto";
import { countryCode, identifier, schemaVersion } from "@geo-db/contracts";
import { z } from "zod";

const name = z.string().trim().min(1).max(200);
const place = z.strictObject({
	name,
	region: name.nullable(),
	country: countryCode,
	/** A canonical ID, such as a GeoNames ID, when one has been resolved. */
	canonicalId: identifier.nullable(),
});

/**
 * One bounded, neutral question for the AI reviewers: do these two place
 * records name the same place? Resolve exact codes and aliases in code first,
 * and send only what remains. A packet carries names and supplied evidence,
 * never an IP address or a device's coordinates, and calls the places
 * "candidate" and "reference" so that neither source is favored.
 */
export const placeReviewPacketSchema = z
	.strictObject({
		schemaVersion,
		id: identifier,
		candidate: place,
		reference: place,
		evidence: z
			.array(
				z.strictObject({
					id: identifier,
					source: name,
					text: z.string().trim().min(1).max(2000),
				}),
			)
			.min(1)
			.max(20),
	})
	.refine(
		(packet) =>
			new Set(packet.evidence.map((item) => item.id)).size ===
			packet.evidence.length,
		"Evidence IDs must be unique",
	);
export type PlaceReviewPacket = z.infer<typeof placeReviewPacketSchema>;

export const sha256 = (value: string) =>
	createHash("sha256").update(value).digest("hex");
