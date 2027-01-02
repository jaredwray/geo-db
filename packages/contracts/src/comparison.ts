import { z } from "zod";
import { count, identifier, sha256, text, timestamp } from "./common";
import { qualitySegmentSchema } from "./quality";

export const comparedDatabaseSchema = z.enum([
	"geo-db",
	"geolite2",
	"ip2location",
	"ipapi",
]);
export type ComparedDatabase = z.infer<typeof comparedDatabaseSchema>;

const proportion = z.number().min(0).max(1);
const metric = z
	.strictObject({
		eligible: count.positive(),
		correct: count,
		interval95: z
			.strictObject({ lower: proportion, upper: proportion })
			.nullable(),
	})
	.refine(
		(value) => value.correct <= value.eligible,
		"Correct results cannot exceed the eligible addresses",
	);
const segment = z.strictObject({
	scope: qualitySegmentSchema,
	samples: count.positive(),
	networks: count.positive(),
	metrics: z.strictObject({
		country: metric,
		within50km: metric,
		within100km: metric,
	}),
});
export type ComparisonSegment = z.infer<typeof segment>;

/** The sample of a database: the groups, and the addresses in each group. */
const sampleOf = (segments: ComparisonSegment[]) =>
	JSON.stringify(
		segments.map(({ scope, samples, networks, metrics }) => [
			scope.kind,
			scope.value,
			samples,
			networks,
			...Object.values(metrics).map((value) => value.eligible),
		]),
	);

/** Public totals only. The file must not contain an address or a location. */
export const comparisonSchema = z
	.strictObject({
		schemaVersion: z.literal("1"),
		kind: z.literal("database-comparison"),
		assessedAt: timestamp,
		benchmark: z.strictObject({ version: identifier, sha256 }),
		policyVersion: identifier,
		databases: z
			.array(
				z.strictObject({
					id: comparedDatabaseSchema,
					version: text,
					/** One hash for each file of the database. */
					files: z.array(sha256).min(1),
					segments: z.array(segment).min(1),
				}),
			)
			.min(2),
	})
	.refine(
		(value) =>
			value.databases[0].id === "geo-db" &&
			new Set(value.databases.map((row) => row.id)).size ===
				value.databases.length,
		"Geo DB must be first, and each database must occur one time",
	)
	.refine(
		(value) =>
			new Set(value.databases.map((row) => sampleOf(row.segments))).size === 1,
		"All databases must have the same sample",
	);
export type Comparison = z.infer<typeof comparisonSchema>;
