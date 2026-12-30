import { z } from "zod";
import { count, httpsUrl, identifier, sha256, timestamp } from "./common";
import { accuracyStatusSchema } from "./quality";
import { compareReleaseOrder, releaseOrderSchema } from "./release-v2";

const fileSchema = z.object({
	url: httpsUrl,
	bytes: count.positive(),
	sha256,
});
const indexedReleaseSchema = z.object({
	releaseId: identifier,
	order: releaseOrderSchema,
	assessedAt: timestamp,
	publishedAt: timestamp,
	accuracyStatus: accuracyStatusSchema,
	manifestUrl: httpsUrl,
	manifestSha256: sha256,
	files: z.object({
		cityMmdb: fileSchema,
		asnMmdb: fileSchema,
		sqliteGzip: fileSchema,
	}),
});
export type IndexedRelease = z.infer<typeof indexedReleaseSchema>;

/**
 * The public list of releases at `index.json`. The site reads it for each new release.
 * A deployed site can be older than the publisher, thus a reader ignores unknown fields.
 */
export const releaseIndexSchema = z
	.object({
		schemaVersion: z.literal("1"),
		kind: z.literal("geo-db-release-index"),
		updatedAt: timestamp,
		currentReleaseId: identifier,
		releases: z.array(indexedReleaseSchema),
	})
	.refine(
		(index) =>
			index.releases.some(
				(release) => release.releaseId === index.currentReleaseId,
			),
		"The list must contain the current release",
	)
	.refine(
		(index) =>
			index.releases.every(
				(release, position) =>
					position === 0 ||
					compareReleaseOrder(
						index.releases[position - 1].order,
						release.order,
					) > 0,
			),
		"The list must start with the newest release and contain each release once",
	);
export type ReleaseIndex = z.infer<typeof releaseIndexSchema>;
