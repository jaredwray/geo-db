import { z } from "zod";
import {
	coordinatesSchema,
	count,
	countryCode,
	identifier,
	ipAddress,
	sha256,
	text,
	timestamp,
} from "./common";

export const networkTypeSchema = z.enum([
	"residential",
	"mobile",
	"hosting",
	"institutional",
	"anycast",
	"vpn",
	"unknown",
]);
export const qualityMetricSchema = z.enum([
	"lookup",
	"country",
	"region",
	"city",
	"asn",
	"within25km",
	"within50km",
	"within100km",
]);
export type QualityMetric = z.infer<typeof qualityMetricSchema>;
/** States if a benchmark measured the accuracy of a release. */
export const accuracyStatusSchema = z.enum(["measured", "not-measured"]);
export type AccuracyStatus = z.infer<typeof accuracyStatusSchema>;
const asn = count.positive().max(4294967295);
const review = z
	.strictObject({
		state: z.enum(["pending", "approved", "rejected"]),
		reviewerId: identifier.nullable(),
		reviewedAt: timestamp.nullable(),
	})
	.refine(
		(value) =>
			value.state === "pending" ||
			(value.reviewerId !== null && value.reviewedAt !== null),
		"Decisions require a reviewer and timestamp",
	);

/** Private observations. A declaration of approval is not reviewer authentication. */
export const benchmarkObservationSchema = z
	.strictObject({
		id: identifier,
		ip: ipAddress,
		networkAsn: asn,
		networkType: networkTypeSchema,
		split: z.enum(["evaluation", "build"]),
		observedAt: timestamp,
		expiresAt: timestamp,
		origin: z.enum([
			"independent-observation",
			"provider-comparison",
			"synthetic",
		]),
		permittedUse: z.enum(["aggregate-report", "restricted"]),
		evidenceSha256: sha256,
		review,
		expected: z.strictObject({
			country: countryCode,
			region: text.nullable(),
			city: text.nullable(),
			coordinates: coordinatesSchema
				.extend({ uncertaintyKm: z.number().nonnegative().max(20040) })
				.nullable(),
		}),
	})
	.refine(
		(value) => Date.parse(value.expiresAt) > Date.parse(value.observedAt),
		"Evidence must expire after observation",
	)
	.refine(
		(value) =>
			value.review.reviewedAt === null ||
			Date.parse(value.review.reviewedAt) >= Date.parse(value.observedAt),
		"Review cannot precede observation",
	);
export type BenchmarkObservation = z.infer<typeof benchmarkObservationSchema>;

export const benchmarkSchema = z
	.strictObject({
		schemaVersion: z.literal("1"),
		version: identifier,
		createdAt: timestamp,
		kind: z.enum(["independent", "synthetic"]),
		selectionMethod: text,
		limitations: z.array(text).min(1),
		observations: z.array(benchmarkObservationSchema).max(100000),
	})
	.refine(
		(value) =>
			new Set(value.observations.map((row) => row.id)).size ===
			value.observations.length,
		"Observation IDs must be unique",
	)
	.refine(
		(value) =>
			value.observations.every(
				(row) =>
					Date.parse(row.observedAt) <= Date.parse(value.createdAt) &&
					(row.review.reviewedAt === null ||
						Date.parse(row.review.reviewedAt) <= Date.parse(value.createdAt)),
			),
		"Snapshot must follow its observations and reviews",
	);
export type Benchmark = z.infer<typeof benchmarkSchema>;

export const qualitySegmentSchema = z.discriminatedUnion("kind", [
	z.strictObject({ kind: z.literal("all"), value: z.literal("all") }),
	z.strictObject({ kind: z.literal("family"), value: z.enum(["4", "6"]) }),
	z.strictObject({ kind: z.literal("country"), value: countryCode }),
	z.strictObject({ kind: z.literal("network"), value: networkTypeSchema }),
]);
export type QualitySegment = z.infer<typeof qualitySegmentSchema>;
const rates = z.partialRecord(qualityMetricSchema, z.number().min(0).max(1));
export const qualityPolicySchema = z
	.strictObject({
		schemaVersion: z.literal("1"),
		version: identifier,
		review,
		calibrationSha256: sha256.nullable(),
		accuracyStatus: accuracyStatusSchema,
		holdoutAfter: timestamp,
		maxObservationAgeDays: count.positive().max(3650),
		maxUncertaintyKm: z.number().nonnegative().max(20040),
		maxSamplesPerNetwork: count.positive().max(1000),
		bootstrapReplicates: count.min(200).max(2000),
		requireBaseline: z.boolean(),
		segments: z
			.array(
				z.strictObject({
					scope: qualitySegmentSchema,
					minSamples: count.positive(),
					minNetworks: count.min(2),
					minimumRates: rates,
					maximumDrops: rates,
				}),
			)
			.min(3),
	})
	.refine(
		(value) =>
			new Set(
				value.segments.map((row) => `${row.scope.kind}:${row.scope.value}`),
			).size === value.segments.length,
		"Policy segment scopes must be unique",
	)
	.refine(
		(value) =>
			["all:all", "family:4", "family:6"].every((key) =>
				value.segments.some(
					(row) => `${row.scope.kind}:${row.scope.value}` === key,
				),
			),
		"Policy must cover all samples and both address families",
	)
	.refine(
		(value) => value.segments.every((row) => row.minNetworks <= row.minSamples),
		"Network minimum cannot exceed sample minimum",
	)
	.refine(
		(value) =>
			value.accuracyStatus === "measured" ||
			value.segments.every((row) => Object.keys(row.minimumRates).length === 0),
		"A policy without an accuracy measurement cannot have accuracy floors",
	)
	.refine(
		(value) =>
			value.review.state !== "approved" ||
			value.accuracyStatus === "not-measured" ||
			(value.calibrationSha256 !== null &&
				value.segments.every(
					(row) =>
						row.minimumRates.lookup !== undefined &&
						row.minimumRates.country !== undefined,
				)),
		"Approved policies that measure accuracy require calibration evidence and lookup/country floors for every required segment",
	)
	.refine(
		(value) =>
			value.segments.every((row) =>
				Object.keys(row.maximumDrops).every((key) => key in row.minimumRates),
			),
		"Regression limits require matching absolute floors",
	);
export type QualityPolicy = z.infer<typeof qualityPolicySchema>;
