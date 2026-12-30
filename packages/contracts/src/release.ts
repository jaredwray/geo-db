import { z } from "zod";
import {
	count,
	httpsUrl,
	identifier,
	schemaVersion,
	sha256,
	text,
	timestamp,
} from "./common";

export const sourceSnapshotSchema = z.strictObject({
	id: identifier,
	edition: text,
	retrievedAt: timestamp,
	url: httpsUrl,
	sha256,
	bytes: count.positive(),
	licenseId: text,
	licenseUrl: httpsUrl,
	attribution: text,
	transformationNotice: text,
	publication: z.enum(["allowed", "blocked", "reference_only"]),
});
export const artifactSchema = z.strictObject({
	url: httpsUrl,
	objectKey: z
		.string()
		.regex(
			/^releases\/[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}\/[a-zA-Z0-9][a-zA-Z0-9._-]*$/,
		),
	sha256,
	bytes: count.positive(),
	generation: z.string().regex(/^[1-9][0-9]*$/),
});
const checkSchema = z.strictObject({
	id: identifier,
	required: z.boolean(),
	status: z.enum(["pass", "fail", "incomplete"]),
	reason: text,
});
const metricSchema = z
	.strictObject({ eligible: count, correct: count })
	.refine(
		(metric) => metric.correct <= metric.eligible,
		"Correct count exceeds eligible count",
	);
/** The rules that apply with and without an accuracy measurement. */
export const verificationEvidenceSchema = z
	.strictObject({
		schemaVersion,
		releaseId: identifier,
		createdAt: timestamp,
		policyVersion: identifier,
		benchmarkSha256: sha256,
		verdict: z.enum(["pass", "fail", "incomplete"]),
		coverage: z
			.strictObject({ eligible: count, found: count })
			.refine(
				(coverage) => coverage.found <= coverage.eligible,
				"Found count exceeds eligible count",
			),
		accuracy: z.strictObject({
			country: metricSchema,
			region: metricSchema,
			city: metricSchema,
		}),
		checks: z.array(checkSchema).min(1),
	})
	.refine((report) => {
		const required = report.checks.filter((check) => check.required);
		if (required.length === 0) return report.verdict === "incomplete";
		const verdict = required.some((check) => check.status === "fail")
			? "fail"
			: required.some((check) => check.status === "incomplete")
				? "incomplete"
				: "pass";
		return report.verdict === verdict;
	}, "Verdict must match required check outcomes")
	.refine(
		(report) =>
			Object.values(report.accuracy).every(
				(metric) => metric.eligible <= report.coverage.eligible,
			),
		"Field eligibility exceeds the sample count",
	);
export const verificationReportSchema = verificationEvidenceSchema.refine(
	(report) => report.verdict !== "pass" || report.coverage.eligible > 0,
	"Passing reports require an eligible sample",
);

const baseManifest = {
	schemaVersion,
	releaseId: identifier,
	createdAt: timestamp,
	buildCommit: z.string().regex(/^[a-f0-9]{40}$/),
	imageDigest: sha256,
	sources: z.array(sourceSnapshotSchema).min(1),
	notices: artifactSchema,
};
const completeArtifacts = z.strictObject({
	cityMmdb: artifactSchema,
	asnMmdb: artifactSchema,
	sqliteGzip: artifactSchema,
});
const reportReference = z.strictObject({
	artifact: artifactSchema,
	policyVersion: identifier,
	benchmarkSha256: sha256,
	verdict: z.literal("pass"),
});
export const candidateManifestSchema = z.strictObject({
	...baseManifest,
	state: z.literal("candidate"),
	artifacts: z.strictObject({
		cityMmdb: artifactSchema.nullable(),
		asnMmdb: artifactSchema.nullable(),
		sqliteGzip: artifactSchema.nullable(),
	}),
	verification: reportReference.nullable(),
});
export const releaseManifestSchema = z
	.strictObject({
		...baseManifest,
		state: z.literal("published"),
		artifacts: completeArtifacts,
		verification: reportReference,
	})
	.refine(
		(manifest) =>
			manifest.sources.every((source) => source.publication === "allowed"),
		"Published releases require cleared source policies",
	)
	.refine(
		(manifest) =>
			new Set(manifest.sources.map((source) => source.id)).size ===
			manifest.sources.length,
		"Source identifiers must be unique",
	)
	.refine(
		(manifest) =>
			[
				...Object.values(manifest.artifacts),
				manifest.notices,
				manifest.verification.artifact,
			].every((artifact) =>
				artifact.objectKey.startsWith(`releases/${manifest.releaseId}/`),
			),
		"Artifacts must belong to this release",
	);
export type ReleaseManifest = z.infer<typeof releaseManifestSchema>;
export type VerificationReport = z.infer<typeof verificationReportSchema>;

/** Cross-document identities; artifact bytes/digests still require P06 verification. */
export const releaseBundleSchema = z
	.strictObject({
		manifest: releaseManifestSchema,
		report: verificationReportSchema,
	})
	.refine(
		({ manifest, report }) =>
			report.verdict === "pass" &&
			report.releaseId === manifest.releaseId &&
			report.policyVersion === manifest.verification.policyVersion &&
			report.benchmarkSha256 === manifest.verification.benchmarkSha256,
		"The passing report must describe this release, policy, and benchmark",
	);
