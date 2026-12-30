import { z } from "zod";
import { count, identifier, sha256, timestamp } from "./common";
import { qualityPolicySchema } from "./quality";
import { releaseArtifactDigestsSchema } from "./release-v2";

const bps = count.max(10000);
export const releaseValidationPolicySchema = z
	.strictObject({
		schemaVersion: z.literal("1"),
		version: identifier,
		review: qualityPolicySchema.shape.review,
		calibrationSha256: sha256.nullable(),
		quality: qualityPolicySchema,
		freshness: z.strictObject({
			maxCheckAgeHours: count.positive().max(168),
			maxIntakeHours: count.positive().max(24),
			maxAsnSkewHours: count.positive().max(24),
			dbipGraceHours: count.max(168),
			allowPreviousDbipEdition: z.boolean(),
		}),
		changes: z
			.strictObject({
				maxRowDecreaseBps: bps,
				maxAddressDecreaseBps: bps,
				maxUnknownIncreaseBps: bps,
				maxRangeChurnBps: bps,
				maxArtifactGrowthBps: count.max(100000),
				maxRuntimeGrowthBps: count.max(100000),
				maxMemoryGrowthBps: count.max(100000),
				maxScratchGrowthBps: count.max(100000),
			})
			.nullable(),
		limits: z
			.strictObject({
				maxBuildRuntimeMs: count.positive(),
				maxPeakRssBytes: count.positive(),
				maxPeakScratchBytes: count.positive(),
			})
			.nullable(),
	})
	.refine(
		(value) =>
			value.review.state !== "approved" ||
			(value.calibrationSha256 !== null &&
				value.changes !== null &&
				value.limits !== null &&
				value.quality.review.state === "approved"),
		"Approved release policies require reviewed quality, calibrated change limits, and resource budgets",
	);
export type ReleaseValidationPolicy = z.infer<
	typeof releaseValidationPolicySchema
>;

/** Frozen build configuration referenced by releaseRequest.build.configSha256. */
export const releaseValidationConfigurationSchema = z.strictObject({
	schemaVersion: z.literal("1"),
	sourceDefinitionSha256: sha256,
	benchmarkSha256: sha256,
	validationPolicySha256: sha256,
	exporterSha256: sha256,
});

/** Measurements supplied by the trusted build observer, never inferred from artifact size. */
export const releaseBuildMetricsSchema = z.strictObject({
	schemaVersion: z.literal("1"),
	releaseId: identifier,
	requestSha256: sha256,
	candidateSha256: sha256,
	artifactDigests: releaseArtifactDigestsSchema,
	completedAt: timestamp,
	durationMs: count.positive(),
	peakRssBytes: count.positive(),
	peakScratchBytes: count.positive(),
});
export type ReleaseBuildMetrics = z.infer<typeof releaseBuildMetricsSchema>;
