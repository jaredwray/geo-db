import { describe, expect, it } from "vitest";
import quality from "../fixtures/quality-policy.json";
import {
	releaseBuildMetricsSchema,
	releaseValidationConfigurationSchema,
	releaseValidationPolicySchema,
} from "../src/index";

const policy = () => ({
	schemaVersion: "1",
	version: "synthetic-release-policy",
	review: {
		state: "approved",
		reviewerId: "fixture-only",
		reviewedAt: "2026-09-03T00:00:00Z",
	},
	calibrationSha256: "1".repeat(64),
	quality: structuredClone(quality),
	freshness: {
		maxCheckAgeHours: 24,
		maxIntakeHours: 24,
		maxAsnSkewHours: 12,
		dbipGraceHours: 72,
		allowPreviousDbipEdition: false,
	},
	changes: {
		maxRowDecreaseBps: 100,
		maxAddressDecreaseBps: 100,
		maxUnknownIncreaseBps: 100,
		maxRangeChurnBps: 200,
		maxArtifactGrowthBps: 1000,
		maxRuntimeGrowthBps: 1000,
		maxMemoryGrowthBps: 1000,
		maxScratchGrowthBps: 1000,
	},
	limits: {
		maxBuildRuntimeMs: 7200000,
		maxPeakRssBytes: 1024,
		maxPeakScratchBytes: 2048,
	},
});
describe("release validation contracts", () => {
	it("accepts a fully reviewed synthetic policy and an explicitly pending draft", () => {
		expect(releaseValidationPolicySchema.parse(policy()).version).toBe(
			"synthetic-release-policy",
		);
		expect(
			releaseValidationPolicySchema.safeParse({
				...policy(),
				review: { state: "pending", reviewerId: null, reviewedAt: null },
				changes: null,
				limits: null,
				calibrationSha256: null,
			}).success,
		).toBe(true);
	});
	it.each(["calibrationSha256", "changes", "limits"])(
		"rejects approved policies missing %s",
		(key) => {
			expect(
				releaseValidationPolicySchema.safeParse({ ...policy(), [key]: null })
					.success,
			).toBe(false);
		},
	);
	it("requires approved nested benchmark policy and bounded freshness/ratios", () => {
		const value = policy();
		value.quality.review.state = "pending";
		expect(releaseValidationPolicySchema.safeParse(value).success).toBe(false);
		expect(
			releaseValidationPolicySchema.safeParse({
				...policy(),
				freshness: { ...policy().freshness, maxIntakeHours: 25 },
			}).success,
		).toBe(false);
		expect(
			releaseValidationPolicySchema.safeParse({
				...policy(),
				changes: { ...policy().changes, maxAddressDecreaseBps: 10001 },
			}).success,
		).toBe(false);
	});
	it("pins configuration and rejects incomplete build measurements", () => {
		const hash = "a".repeat(64);
		expect(
			releaseValidationConfigurationSchema.parse({
				schemaVersion: "1",
				sourceDefinitionSha256: hash,
				benchmarkSha256: hash,
				validationPolicySha256: hash,
				exporterSha256: hash,
			}).exporterSha256,
		).toBe(hash);
		const metrics = {
			schemaVersion: "1",
			releaseId: "fixture",
			requestSha256: hash,
			candidateSha256: hash,
			artifactDigests: { cityMmdb: hash, asnMmdb: hash, sqliteGzip: hash },
			completedAt: "2026-09-20T01:00:00Z",
			durationMs: 123,
			peakRssBytes: 456,
			peakScratchBytes: 789,
		};
		expect(releaseBuildMetricsSchema.parse(metrics).durationMs).toBe(123);
		expect(
			releaseBuildMetricsSchema.safeParse({ ...metrics, peakRssBytes: 0 })
				.success,
		).toBe(false);
	});
});
