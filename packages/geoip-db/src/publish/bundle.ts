import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import {
	count,
	identifier,
	r2ReleaseBundleSchema,
	r2ReleaseManifestSchema,
	releaseBuildMetricsSchema,
	sha256,
	timestamp,
} from "@geo-db/contracts";
import { z } from "zod";
import { writeHashedStream } from "../hashed-stream.js";
import type { ObjectStore } from "../release/objects.js";
import { isReadableSchema } from "../release/schema.js";

export type ReleaseReader = Pick<ObjectStore, "get">;
export const releasePinSchema = z.strictObject({
	releaseId: identifier,
	manifestSha256: sha256,
});
export const downloadLimitsSchema = z.strictObject({
	metadataBytes: count.positive().max(5 * 1024 * 1024),
	artifactBytes: count.positive(),
	sqliteBytes: count.positive(),
});
export type DownloadLimits = z.infer<typeof downloadLimitsSchema>;
const digest = z.strictObject({ sha256, bytes: count.positive() });
// Only interpret these fields; the hash also binds the remaining aggregate evidence.
const detailsSchema = z.object({
	schemaVersion: z.literal("1"),
	kind: z.literal("release-validation-details"),
	releaseId: identifier,
	assessedAt: timestamp,
	inputs: z.record(z.string(), sha256.nullable()),
	artifacts: z.record(z.string(), digest),
	publicFiles: z.record(z.string(), digest),
	buildMetrics: releaseBuildMetricsSchema,
});

export function assertEqual(actual: unknown, expected: unknown, label: string) {
	if (!isDeepStrictEqual(actual, expected))
		throw new Error(`Release binding mismatch: ${label}`);
}

/** Stream into a private staging directory. The caller removes it on any failure. */
export async function downloadObject(
	store: ReleaseReader,
	key: string,
	path: string,
	expected: { sha256: string; bytes?: number },
	maximumBytes: number,
) {
	const limit = expected.bytes ?? maximumBytes;
	if (limit > maximumBytes)
		throw new Error(`Object exceeds byte limit: ${key}`);
	const object = await store.get(key);
	if (!object) throw new Error(`Release object is missing: ${key}`);
	const actual = await writeHashedStream(object.body, path, limit);
	assertEqual(actual.sha256, expected.sha256, `${key} SHA-256`);
	if (expected.bytes !== undefined)
		assertEqual(actual.bytes, expected.bytes, `${key} size`);
}

const requiredChecks = [
	"release-policy-review",
	"release-policy-time",
	"source-eligibility",
	"source-freshness",
	"source-intake-window",
	"source-asn-skew",
	"source-dbip-edition",
	"source-definition",
	"source-bytes",
	"canonical-sqlite",
	"verifier-toolchain",
	"city-mmdb-parity",
	"asn-mmdb-parity",
	"sqlite-gzip",
	"independent-quality",
	"quality-verdict",
	"regression-limits",
	"build-measurements",
	"durationMs-budget",
	"peakRssBytes-budget",
	"peakScratchBytes-budget",
	"details-sha256",
];

/** Shared read-back checks for consumers and the future publisher; never lists objects. */
export async function readReleaseBundle(
	store: ReleaseReader,
	input: unknown,
	directory: string,
	maximumBytes: number,
) {
	const pin = releasePinSchema.parse(input);
	const read = async (
		key: string,
		name: string,
		expected: { sha256: string; bytes?: number },
	) => {
		const path = join(directory, name);
		await downloadObject(store, key, path, expected, maximumBytes);
		return readFileSync(path, "utf8");
	};
	const prefix = `releases/${pin.releaseId}/`;
	const manifest = r2ReleaseManifestSchema.parse(
		JSON.parse(
			await read(`${prefix}manifest.json`, "manifest.json", {
				sha256: pin.manifestSha256,
			}),
		),
	);
	assertEqual(manifest.releaseId, pin.releaseId, "pinned release ID");
	// A release with an earlier schema stays available as a baseline and a download.
	assertEqual(
		[
			isReadableSchema(manifest.build.sqliteSchemaVersion),
			manifest.build.mmdbSchemaVersion,
			manifest.build.exporterVersion,
		],
		[true, "1", "1"],
		"supported formats",
	);
	const { report } = r2ReleaseBundleSchema.parse({
		manifest,
		report: JSON.parse(
			await read(
				manifest.verification.artifact.objectKey,
				"validation.json",
				manifest.verification.artifact,
			),
		),
	});
	assertEqual(
		new Set(report.checks.map((check) => check.id)).size,
		report.checks.length,
		"unique validation checks",
	);
	const detailsSha256 = sha256.parse(
		report.checks.find((check) => check.id === "details-sha256")?.reason,
	);
	for (const id of requiredChecks) {
		const check = report.checks.find((check) => check.id === id);
		assertEqual(
			[check?.required, check?.status],
			[true, "pass"],
			`required ${id}`,
		);
	}
	const detailsKey = `${prefix}validation-details.${detailsSha256}.json`;
	assertEqual(
		[
			...Object.values(manifest.artifacts),
			manifest.verification.artifact,
			manifest.sourceManifest,
			manifest.notices,
		].some((artifact) => artifact.objectKey === detailsKey),
		false,
		"reserved details key",
	);
	const details = detailsSchema.parse(
		JSON.parse(
			await read(detailsKey, "validation-details.json", {
				sha256: detailsSha256,
			}),
		),
	);
	assertEqual(details.releaseId, manifest.releaseId, "details release");
	assertEqual(details.assessedAt, report.createdAt, "assessment time");
	for (const [name, expected] of Object.entries({
		request: manifest.requestSha256,
		configuration: manifest.build.configSha256,
		candidate: manifest.candidateSha256,
		benchmark: report.benchmarkSha256,
		policy: report.policySha256,
		...report.artifactDigests,
	}))
		assertEqual(details.inputs[name], expected, `details input ${name}`);
	const digests = (files: Record<string, { sha256: string; bytes: number }>) =>
		Object.fromEntries(
			Object.entries(files).map(([name, { sha256, bytes }]) => [
				name,
				{ sha256, bytes },
			]),
		);
	assertEqual(
		details.artifacts,
		digests(manifest.artifacts),
		"export evidence",
	);
	assertEqual(
		details.publicFiles,
		digests({
			"sources.json": manifest.sourceManifest,
			"notices.txt": manifest.notices,
		}),
		"public file evidence",
	);
	const metrics = details.buildMetrics;
	assertEqual(
		[metrics.releaseId, metrics.requestSha256, metrics.candidateSha256],
		[manifest.releaseId, manifest.requestSha256, manifest.candidateSha256],
		"build measurements",
	);
	assertEqual(
		metrics.artifactDigests,
		report.artifactDigests,
		"measured exports",
	);
	const completed = Date.parse(metrics.completedAt);
	assertEqual(
		completed >= Date.parse(manifest.order.createdAt) &&
			completed <= Date.parse(report.createdAt),
		true,
		"measurement time",
	);
	assertEqual(
		JSON.parse(
			await read(
				manifest.sourceManifest.objectKey,
				"sources.json",
				manifest.sourceManifest,
			),
		),
		{
			schemaVersion: "1",
			releaseId: manifest.releaseId,
			sourceSetSha256: manifest.sourceSetSha256,
			sources: manifest.sources,
		},
		"source manifest",
	);
	await read(manifest.notices.objectKey, "notices.txt", manifest.notices);
	return { manifest, report, details, detailsSha256 };
}
