import {
	accuracyStatusSchema,
	count,
	identifier,
	qualityMetricSchema,
	qualitySegmentSchema,
	sha256,
	text,
	timestamp,
} from "@geo-db/contracts";
import { z } from "zod";
import { releasePinSchema } from "../publish/bundle.js";
import { verdict } from "../validate/quality/evaluate.js";

const status = z.enum(["pass", "fail", "incomplete"]);
const rate = z.number().min(0).max(1);
const metric = z
	.strictObject({
		eligible: count,
		found: count,
		correct: count,
		networks: count,
		rate: rate.nullable(),
		interval95: z
			.strictObject({ lower: rate, upper: rate })
			.refine((value) => value.lower <= value.upper)
			.nullable(),
	})
	.refine(
		(value) =>
			value.correct <= value.found &&
			value.found <= value.eligible &&
			value.networks <= value.eligible &&
			(value.interval95 !== null) === value.networks >= 2 &&
			value.rate ===
				(value.eligible === 0 ? null : value.correct / value.eligible),
		"Quality counters and rates must agree",
	);
const statistics = z
	.strictObject({
		samples: count,
		networks: count,
		metrics: z.record(qualityMetricSchema, metric),
		distanceKm: z
			.strictObject({
				count: count.positive(),
				p50: z.number().nonnegative(),
				p90: z.number().nonnegative(),
				p95: z.number().nonnegative(),
			})
			.refine((value) => value.p50 <= value.p90 && value.p90 <= value.p95)
			.nullable(),
	})
	.refine(
		(value) =>
			value.networks <= value.samples &&
			(value.distanceKm === null || value.distanceKm.count <= value.samples) &&
			Object.values(value.metrics).every(
				(row) =>
					row.eligible <= value.samples && row.networks <= value.networks,
			),
		"Quality statistics must fit the selected sample",
	);

/** Aggregate-only allowlist. Unknown nested fields (including observations) fail closed. */
export const publicQualitySchema = z
	.strictObject({
		schemaVersion: z.literal("1"),
		kind: z.literal("benchmark-quality"),
		releaseId: identifier,
		assessedAt: timestamp,
		inputs: z.strictObject({
			candidateSha256: sha256,
			benchmarkSha256: sha256,
			policySha256: sha256,
			baselineSha256: sha256.nullable(),
		}),
		benchmarkVersion: identifier,
		policyVersion: identifier,
		accuracyStatus: accuracyStatusSchema,
		verdict: status,
		selection: z
			.strictObject({
				supplied: count,
				selected: count,
				excluded: z.record(identifier, count),
			})
			.refine(
				(value) =>
					Object.values(value.excluded).reduce(
						(total, excluded) => total + excluded,
						value.selected,
					) === value.supplied,
				"Selected and excluded observations must account for the supplied sample",
			),
		checks: z
			.array(
				z.strictObject({
					id: identifier,
					required: z.boolean(),
					status,
					reason: text,
				}),
			)
			.min(1),
		segments: z
			.array(
				z.strictObject({
					scope: qualitySegmentSchema,
					required: z.boolean(),
					status,
					current: statistics,
					baseline: statistics.nullable(),
				}),
			)
			.min(1)
			.refine(
				(value) =>
					new Set(value.map(({ scope }) => `${scope.kind}:${scope.value}`))
						.size === value.length,
				"Quality segment scopes must be unique",
			),
		methodology: z.strictObject({
			selection: text,
			limitations: z.array(text).min(1),
			confidence: z.literal(
				"deterministic ASN cluster bootstrap, percentile 95%",
			),
			replicates: count.min(200).max(2000),
			distance: z.literal(
				"great-circle centre distance; success requires distance plus evidence uncertainty within threshold",
			),
		}),
	})
	.refine(
		(value) => value.verdict === verdict(value.checks),
		"Quality verdict must match its checks",
	)
	.refine(
		(value) =>
			value.segments.every(
				(segment) =>
					(segment.baseline !== null) ===
					(value.inputs.baselineSha256 !== null),
			),
		"Every segment baseline must be present exactly when a baseline digest is supplied",
	);

const addresses = z
	.string()
	.regex(/^(0|[1-9][0-9]*)$/)
	.max(39);
const totals = z.strictObject({ rows: count, addresses });
const fields = z.enum([
	"country",
	"countryCode",
	"region",
	"city",
	"lat",
	"lng",
	"postalCode",
	"timezone",
	"geonameId",
	"organization",
	"registrationCountryCode",
]);
const tables = z.enum(["locations4", "locations6", "asns4", "asns6"]);
const tableStatistics = totals.extend({
	unknown: z.partialRecord(fields, totals),
});
const databaseStatistics = z.record(
	tables,
	tableStatistics.refine(
		(value) =>
			Object.values(value.unknown).every(
				(unknown) =>
					unknown.rows <= value.rows &&
					BigInt(unknown.addresses) <= BigInt(value.addresses),
			),
		{
			message: "Unknown-field subsets must fit their table totals",
			when: (payload) => tableStatistics.safeParse(payload.value).success,
		},
	),
);
const churn = z.record(
	tables,
	z.strictObject({
		added: count,
		removed: count,
		changed: count,
		unchanged: count,
	}),
);

// Deliberately select presentation fields; never copy arbitrary detail/diagnostic objects.
export const publicDetailsSchema = z.object({
	quality: publicQualitySchema,
	statistics: databaseStatistics,
	baselineStatistics: databaseStatistics.nullable(),
	churn: churn.nullable(),
	baselineReleaseId: identifier.nullable(),
});
export type PublicDetails = z.infer<typeof publicDetailsSchema>;

export const reportingOptionsSchema = z
	.strictObject({
		origin: z.string().min(1),
		releases: z.array(releasePinSchema).max(100),
		featuredReleaseId: identifier.nullable(),
		outputDirectory: z.string().min(1),
	})
	.refine(
		(value) =>
			new Set(value.releases.map((pin) => pin.releaseId)).size ===
			value.releases.length,
		"Each release can have only one manifest pin",
	)
	.refine(
		(value) =>
			value.featuredReleaseId === null ||
			value.releases.some((pin) => pin.releaseId === value.featuredReleaseId),
		"Featured release must have an explicit manifest pin",
	);
