import { z } from "zod";
import { identifier, sha256, text, timestamp } from "./common";
import { accuracyStatusSchema } from "./quality";
import {
	artifactSchema,
	sourceSnapshotSchema,
	verificationEvidenceSchema,
} from "./release";

/** R2 ETags are opaque conditional-write tokens, never Google object generations. */
export const r2ArtifactSchema = artifactSchema
	.omit({ generation: true })
	.extend({
		storage: z.literal("r2"),
		etag: z.string().min(1).max(1024),
	});

export const releaseBuildSchema = z.strictObject({
	commit: z.string().regex(/^[a-f0-9]{40}$/),
	lockfileSha256: sha256,
	configSha256: sha256,
	sqliteSchemaVersion: identifier,
	mmdbSchemaVersion: identifier,
	exporterVersion: identifier,
});

/** Freshness checks and original retrieval time remain separate on archive replay. */
export const releaseSourceSchema = sourceSnapshotSchema
	.extend({
		checkedAt: timestamp,
		lastModified: timestamp.nullable(),
		httpEtag: z.string().max(1024).nullable(),
	})
	.refine(
		(source) => Date.parse(source.checkedAt) >= Date.parse(source.retrievedAt),
		"A freshness check cannot precede retrieval",
	);

const positiveDecimal = z
	.string()
	.regex(/^[1-9][0-9]*$/)
	.max(30);
export const releaseOrderSchema = z.strictObject({
	createdAt: timestamp,
	runId: positiveDecimal,
	runAttempt: positiveDecimal,
});
export type ReleaseOrder = z.infer<typeof releaseOrderSchema>;

/** Choose once; internal worker retries carry the same identity. */
export function createReleaseId(order: ReleaseOrder): string {
	const parsed = releaseOrderSchema.parse(order);
	return `${parsed.createdAt.slice(0, 10)}.${parsed.runId}.${parsed.runAttempt}`;
}

/** Numeric run ordering avoids lexicographic errors and preserves large GitHub IDs. */
export function compareReleaseOrder(a: ReleaseOrder, b: ReleaseOrder): number {
	const left = releaseOrderSchema.parse(a);
	const right = releaseOrderSchema.parse(b);
	const time = Date.parse(left.createdAt) - Date.parse(right.createdAt);
	if (time !== 0) return Math.sign(time);
	for (const key of ["runId", "runAttempt"] as const) {
		const difference = BigInt(left[key]) - BigInt(right[key]);
		if (difference !== 0n) return difference > 0n ? 1 : -1;
	}
	return 0;
}

export const releaseRequestSchema = z
	.strictObject({
		schemaVersion: z.literal("2"),
		releaseId: identifier,
		order: releaseOrderSchema,
		build: releaseBuildSchema,
		mode: z.enum(["build", "publish", "replay"]),
		environment: identifier,
		replayReleaseId: identifier.nullable(),
	})
	.refine(
		(request) => request.releaseId === createReleaseId(request.order),
		"Release ID must identify the original workflow run and attempt",
	)
	.refine(
		(request) =>
			(request.mode === "replay") === (request.replayReleaseId !== null),
		"Only replay requests must name an archived release",
	);
export type ReleaseRequest = z.infer<typeof releaseRequestSchema>;

export const releaseArtifactDigestsSchema = z.strictObject({
	cityMmdb: sha256,
	asnMmdb: sha256,
	sqliteGzip: sha256,
});

/** Keep v1's denominator/verdict checks, adding the identities of the bytes checked. */
export const releaseReportSchema = z
	.strictObject({
		...verificationEvidenceSchema.shape,
		schemaVersion: z.literal("2"),
		accuracyStatus: accuracyStatusSchema,
		requestSha256: sha256,
		sourceSetSha256: sha256,
		candidateSha256: sha256,
		policySha256: sha256,
		artifactDigests: releaseArtifactDigestsSchema,
	})
	.refine(
		(report) =>
			verificationEvidenceSchema.safeParse({
				schemaVersion: "1",
				releaseId: report.releaseId,
				createdAt: report.createdAt,
				policyVersion: report.policyVersion,
				benchmarkSha256: report.benchmarkSha256,
				verdict: report.verdict,
				coverage: report.coverage,
				accuracy: report.accuracy,
				checks: report.checks,
			}).success,
		"Report counters and verdict must satisfy the verification contract",
	)
	.refine(
		(report) =>
			report.accuracyStatus === "measured"
				? report.verdict !== "pass" || report.coverage.eligible > 0
				: report.coverage.eligible === 0,
		"Only a passing report without an accuracy measurement can have no sample",
	);
export type ReleaseReport = z.infer<typeof releaseReportSchema>;

const dataArtifacts = z.strictObject({
	cityMmdb: r2ArtifactSchema,
	asnMmdb: r2ArtifactSchema,
	sqliteGzip: r2ArtifactSchema,
});
const reportReference = z.strictObject({
	artifact: r2ArtifactSchema,
	policyVersion: identifier,
	policySha256: sha256,
	benchmarkSha256: sha256,
	verdict: releaseReportSchema.shape.verdict,
});
/** Durable candidates and published releases share the same consistency checks. */
const manifestSchema = z
	.strictObject({
		schemaVersion: z.literal("2"),
		releaseId: identifier,
		order: releaseOrderSchema,
		build: releaseBuildSchema,
		requestSha256: sha256,
		sourceSetSha256: sha256,
		candidateSha256: sha256,
		sources: z.array(releaseSourceSchema).min(1),
		state: z.enum(["candidate", "published"]),
		artifacts: dataArtifacts.nullable(),
		sourceManifest: r2ArtifactSchema.nullable(),
		notices: r2ArtifactSchema.nullable(),
		verification: reportReference.nullable(),
	})
	.refine(
		(manifest) => manifest.releaseId === createReleaseId(manifest.order),
		"Manifest release ID must match its workflow identity",
	)
	.refine(
		(manifest) =>
			new Set(manifest.sources.map((source) => source.id)).size ===
			manifest.sources.length,
		"Source IDs must be unique",
	)
	.refine((manifest) => {
		const artifacts = [
			...Object.values(manifest.artifacts ?? {}),
			manifest.sourceManifest,
			manifest.notices,
			manifest.verification?.artifact ?? null,
		].filter((artifact) => artifact !== null);
		const prefix = `releases/${manifest.releaseId}/`;
		return (
			artifacts.every(
				(artifact) =>
					artifact.objectKey.startsWith(prefix) &&
					artifact.objectKey !== `${prefix}manifest.json`,
			) &&
			new Set(artifacts.map((artifact) => artifact.objectKey)).size ===
				artifacts.length
		);
	}, "Artifacts must have distinct keys within this release and cannot use the reserved manifest key");

export const r2CandidateManifestSchema = manifestSchema.safeExtend({
	state: z.literal("candidate"),
});

export const r2ReleaseManifestSchema = manifestSchema
	.safeExtend({
		state: z.literal("published"),
		artifacts: dataArtifacts,
		sourceManifest: r2ArtifactSchema,
		notices: r2ArtifactSchema,
		verification: reportReference.extend({ verdict: z.literal("pass") }),
	})
	.refine(
		(manifest) =>
			manifest.sources.every((source) => source.publication === "allowed"),
		"Public artifacts require cleared sources",
	);
export type R2ReleaseManifest = z.infer<typeof r2ReleaseManifestSchema>;

export const r2ReleaseBundleSchema = z
	.strictObject({
		manifest: r2ReleaseManifestSchema,
		report: releaseReportSchema,
	})
	.refine(({ manifest, report }) => {
		return (
			report.verdict === "pass" &&
			report.releaseId === manifest.releaseId &&
			report.requestSha256 === manifest.requestSha256 &&
			report.sourceSetSha256 === manifest.sourceSetSha256 &&
			report.candidateSha256 === manifest.candidateSha256 &&
			report.policyVersion === manifest.verification.policyVersion &&
			report.policySha256 === manifest.verification.policySha256 &&
			report.benchmarkSha256 === manifest.verification.benchmarkSha256 &&
			Object.entries(report.artifactDigests).every(
				([name, digest]) =>
					manifest.artifacts[name as keyof typeof manifest.artifacts].sha256 ===
					digest,
			)
		);
	}, "Passing evidence must describe the exact request, sources, candidate, exports, policy, and benchmark");

export const latestReleaseSchema = z
	.strictObject({
		schemaVersion: z.literal("2"),
		publicationId: identifier,
		publishedAt: timestamp,
		releaseId: identifier,
		order: releaseOrderSchema,
		manifestKey: artifactSchema.shape.objectKey,
		manifestSha256: sha256,
		previousReleaseId: identifier.nullable(),
		action: z.enum(["publish", "rollback"]),
		reason: text.nullable(),
	})
	.refine(
		(pointer) =>
			pointer.releaseId === createReleaseId(pointer.order) &&
			pointer.manifestKey === `releases/${pointer.releaseId}/manifest.json`,
		"Pointer must identify this release's immutable manifest",
	)
	.refine(
		(pointer) =>
			pointer.action !== "rollback" ||
			(pointer.previousReleaseId !== null &&
				pointer.previousReleaseId !== pointer.releaseId &&
				pointer.reason !== null),
		"Rollback requires a different previous release and an audit reason",
	);
export type LatestRelease = z.infer<typeof latestReleaseSchema>;
