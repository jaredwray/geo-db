import { createHash } from "node:crypto";
import {
	createReadStream,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import {
	compareReleaseOrder,
	type ReleaseBuildMetrics,
	type ReleaseReport,
	r2ReleaseBundleSchema,
	releaseBuildMetricsSchema,
	releaseReportSchema,
	releaseRequestSchema,
	releaseValidationConfigurationSchema,
	releaseValidationPolicySchema,
} from "@geo-db/contracts";
import { errorMessage } from "../../errors.js";
import { gzipSQLite, verifyGzip } from "../../export/gzip.js";
import { prepareWorker } from "../../export/toolchain.js";
import { verifyMMDB } from "../../export/verify.js";
import { writeHashedStream } from "../../hashed-stream.js";
import { sqliteSchemaVersion } from "../../release/schema.js";
import { sourceArchiveSchema } from "../../sources/archive.js";
import { snapshotFile } from "../../sources/snapshot.js";
import { openQualityDatabase } from "../quality/database.js";
import { evaluateQuality, verdict } from "../quality/evaluate.js";
import type { Check } from "../quality/types.js";
import {
	checkResources,
	compareSizes,
	compareStatistics,
	rangeChurn,
} from "./changes.js";
import { inspectDatabase } from "./database.js";
import { releaseValidationOptionsSchema } from "./inputs.js";
import { renderReleaseValidation } from "./render.js";
import { checkSources, digestJson, sourceNotices } from "./sources.js";
import type { ValidationDetails, ValidationResult } from "./types.js";

const failure = (): ValidationResult => ({
	schemaVersion: "1",
	kind: "release-validation-error",
	verdict: "fail",
	reason:
		"Release validation could not be completed; consult private job diagnostics.",
});
const fileDigest = (value: string) => ({
	sha256: createHash("sha256").update(value).digest("hex"),
	bytes: Buffer.byteLength(value),
});
const json = (path: string): unknown => JSON.parse(readFileSync(path, "utf8"));

/** Trusted local job configuration; publication and discovery are deliberately separate. */
export async function runReleaseValidation(
	input: unknown,
	diagnostic: (message: string) => void,
): Promise<ValidationResult> {
	const options = releaseValidationOptionsSchema.parse(input);
	mkdirSync(options.outputDirectory, { mode: 0o700 });
	let workspace: string | undefined;
	const close: (() => unknown)[] = [];
	const checks: Check[] = [];
	const timingsMs: Record<string, number> = {};
	let report: ReleaseReport | null = null;
	let details: ValidationDetails | null = null;
	let sourcesText = '{"schemaVersion":"1","state":"unavailable"}\n',
		notices = "Source notices unavailable.\n";
	const add = (
		id: string,
		status: Check["status"],
		reason: string,
		required = true,
	) => checks.push({ id, status, reason, required });
	const stage = async <T>(
		id: string,
		task: () => Promise<T> | T,
	): Promise<T | null> => {
		const start = performance.now();
		try {
			const result = await task();
			add(id, "pass", "Completed against the verified private input copies.");
			return result;
		} catch (error) {
			diagnostic(errorMessage(error));
			add(
				id,
				"fail",
				"Validation failed; private diagnostics retain the cause.",
			);
			return null;
		} finally {
			timingsMs[id] = performance.now() - start;
		}
	};
	try {
		workspace = mkdtempSync(join(tmpdir(), "geo-db-validation-"));
		const directory = workspace;
		const paths: Record<string, string> = {};
		const pins = {
			request: options.request,
			configuration: options.configuration,
			archive: options.archive,
			policy: options.policy,
			benchmark: options.benchmark,
			candidate: options.candidate,
			...options.artifacts,
			buildMetrics: options.buildMetrics,
			baselineManifest: options.baseline?.manifest ?? null,
			baselineReport: options.baseline?.report ?? null,
			baselineDetails: options.baseline?.details ?? null,
			baselineCandidate: options.baseline?.candidate ?? null,
		};
		for (const [name, pin] of Object.entries(pins)) {
			if (pin === null) continue;
			const path = join(directory, name);
			const actual = await writeHashedStream(createReadStream(pin.path), path);
			if (actual.sha256 !== pin.sha256 || actual.bytes !== pin.bytes)
				throw new Error(`Pinned ${name} digest or size mismatch`);
			paths[name] = path;
		}
		const request = releaseRequestSchema.parse(json(paths.request));
		const configuration = releaseValidationConfigurationSchema.parse(
			json(paths.configuration),
		);
		const archive = sourceArchiveSchema.parse(json(paths.archive));
		const policy = releaseValidationPolicySchema.parse(json(paths.policy));
		const sourceSetSha256 = digestJson(archive);
		const artifactDigests = {
			cityMmdb: options.artifacts.cityMmdb.sha256,
			asnMmdb: options.artifacts.asnMmdb.sha256,
			sqliteGzip: options.artifacts.sqliteGzip.sha256,
		};
		const bindings = {
			requestSha256: options.request.sha256,
			candidateSha256: options.candidate.sha256,
			artifactDigests,
		};
		const now = Date.parse(options.assessedAt);
		if (
			options.configuration.sha256 !== request.build.configSha256 ||
			configuration.sourceDefinitionSha256 !== archive.definitionSha256 ||
			configuration.benchmarkSha256 !== options.benchmark.sha256 ||
			configuration.validationPolicySha256 !== options.policy.sha256
		)
			throw new Error("Frozen request configuration mismatch");
		if (
			Date.parse(request.order.createdAt) > now ||
			request.build.sqliteSchemaVersion !== sqliteSchemaVersion ||
			request.build.mmdbSchemaVersion !== "1" ||
			request.build.exporterVersion !== "1"
		)
			throw new Error("Unsupported or future release request");
		details = {
			schemaVersion: "1",
			kind: "release-validation-details",
			releaseId: request.releaseId,
			assessedAt: options.assessedAt,
			inputs: Object.fromEntries(
				Object.entries(pins).map(([name, pin]) => [name, pin?.sha256 ?? null]),
			),
			quality: null,
			statistics: null,
			baselineStatistics: null,
			churn: null,
			buildMetrics: null,
			baselineBuildMetrics: null,
			baselineReleaseId: null,
			artifacts: Object.fromEntries(
				Object.entries(options.artifacts).map(([name, pin]) => [
					name,
					{ sha256: pin.sha256, bytes: pin.bytes },
				]),
			),
			publicFiles: {},
			verification: { timingsMs, workerSha256: null, parity: {} },
		};
		add(
			"release-policy-review",
			policy.review.state === "approved"
				? "pass"
				: policy.review.state === "rejected"
					? "fail"
					: "incomplete",
			"Release limits require review and calibration evidence.",
		);
		add(
			"release-policy-time",
			policy.review.reviewedAt === null ||
				Date.parse(policy.review.reviewedAt) <= now
				? "pass"
				: "fail",
			"Policy review cannot follow assessment.",
		);
		checks.push(
			...checkSources(archive, request, options.assessedAt, policy.freshness),
		);
		if (
			checks.find((check) => check.id === "source-eligibility")?.status ===
			"pass"
		) {
			sourcesText = `${JSON.stringify({ schemaVersion: "1", releaseId: request.releaseId, sourceSetSha256, sources: archive.sources.map((entry) => entry.source) }, null, 2)}\n`;
			notices = sourceNotices(archive);
		}
		await stage("source-bytes", async () => {
			if (
				!isDeepStrictEqual(
					Object.keys(options.sourceFiles).sort(),
					archive.sources.map((entry) => entry.source.id).sort(),
				)
			)
				throw new Error("Source file set mismatch");
			for (const { source } of archive.sources) {
				const actual = await snapshotFile(options.sourceFiles[source.id]);
				if (actual.sha256 !== source.sha256 || actual.bytes !== source.bytes)
					throw new Error("Archived source bytes mismatch");
			}
			return true;
		});
		const current = await stage("canonical-sqlite", () => {
			const result = inspectDatabase(paths.candidate, {
				releaseId: request.releaseId,
				sqliteSchemaVersion,
				sourceSetSha256,
				sources: archive.sources.map((entry) => entry.source),
			});
			close.push(() => result.db.close());
			if (result.sourceArchiveCreatedAt !== archive.createdAt)
				throw new Error("Canonical source archive time mismatch");
			return result;
		});
		let baseline: {
			database: ReturnType<typeof inspectDatabase>;
			sizes: Record<string, number>;
			metrics: ReleaseBuildMetrics;
			releaseId: string;
		} | null = null;
		if (options.baseline !== null) {
			const baselinePins = options.baseline;
			baseline = await stage("published-baseline", () => {
				const bundle = r2ReleaseBundleSchema.parse({
					manifest: json(paths.baselineManifest),
					report: json(paths.baselineReport),
				});
				const manifest = bundle.manifest;
				const data = json(paths.baselineDetails) as ValidationDetails;
				if (
					baselinePins.report.sha256 !==
						manifest.verification.artifact.sha256 ||
					baselinePins.report.bytes !== manifest.verification.artifact.bytes ||
					baselinePins.candidate.sha256 !== manifest.candidateSha256 ||
					compareReleaseOrder(manifest.order, request.order) >= 0 ||
					Date.parse(bundle.report.createdAt) > now ||
					!bundle.report.checks.some(
						(check) =>
							check.id === "details-sha256" &&
							check.required &&
							check.status === "pass" &&
							check.reason === baselinePins.details.sha256,
					) ||
					data.schemaVersion !== "1" ||
					data.kind !== "release-validation-details" ||
					data.releaseId !== manifest.releaseId ||
					data.assessedAt !== bundle.report.createdAt ||
					data.inputs.request !== manifest.requestSha256 ||
					data.inputs.configuration !== manifest.build.configSha256 ||
					data.inputs.candidate !== manifest.candidateSha256 ||
					data.inputs.benchmark !== bundle.report.benchmarkSha256 ||
					data.inputs.policy !== bundle.report.policySha256 ||
					!isDeepStrictEqual(
						data.artifacts,
						Object.fromEntries(
							Object.entries(manifest.artifacts).map(([name, artifact]) => [
								name,
								{ sha256: artifact.sha256, bytes: artifact.bytes },
							]),
						),
					)
				)
					throw new Error("Published baseline binding mismatch");
				const metrics = releaseBuildMetricsSchema.parse(data.buildMetrics);
				if (
					metrics.releaseId !== manifest.releaseId ||
					metrics.requestSha256 !== manifest.requestSha256 ||
					metrics.candidateSha256 !== manifest.candidateSha256 ||
					Date.parse(metrics.completedAt) >
						Date.parse(bundle.report.createdAt) ||
					Date.parse(metrics.completedAt) <
						Date.parse(manifest.order.createdAt) ||
					!isDeepStrictEqual(
						metrics.artifactDigests,
						bundle.report.artifactDigests,
					)
				)
					throw new Error("Baseline metrics binding mismatch");
				const database = inspectDatabase(paths.baselineCandidate, {
					releaseId: manifest.releaseId,
					sqliteSchemaVersion: manifest.build.sqliteSchemaVersion,
					sourceSetSha256: manifest.sourceSetSha256,
					sources: manifest.sources,
				});
				close.push(() => database.db.close());
				return {
					database,
					sizes: Object.fromEntries(
						Object.entries(manifest.artifacts).map(([name, pin]) => [
							name,
							pin.bytes,
						]),
					),
					metrics,
					releaseId: manifest.releaseId,
				};
			});
		} else
			add(
				"published-baseline",
				"incomplete",
				"A previous published release is required unless the reviewed quality policy permits an initial release.",
				policy.quality.requireBaseline,
			);
		details.baselineReleaseId = baseline?.releaseId ?? null;
		details.baselineStatistics = baseline?.database.statistics ?? null;
		details.baselineBuildMetrics = baseline?.metrics ?? null;
		if (current !== null) {
			details.statistics = current.statistics;
			const runtime = await stage("verifier-toolchain", async () => {
				const runtime = await prepareWorker(directory);
				if (runtime.executable.sha256 !== configuration.exporterSha256)
					throw new Error(
						"Verifier executable differs from frozen configuration",
					);
				return runtime;
			});
			if (runtime !== null) {
				details.verification.workerSha256 = runtime.executable.sha256;
				for (const [kind, name] of [
					["city", "cityMmdb"],
					["asn", "asnMmdb"],
				] as const) {
					details.verification.parity[kind] = await stage(
						`${kind}-mmdb-parity`,
						() =>
							verifyMMDB(
								current.db,
								kind,
								paths[name],
								request.releaseId,
								Math.floor(Date.parse(request.order.createdAt) / 1000),
								runtime.path,
							),
					);
				}
			} else
				add(
					"mmdb-parity",
					"incomplete",
					"Both independent readers require the pinned verifier executable.",
				);
			await stage("sqlite-gzip", async () => {
				const uncompressed = await verifyGzip(paths.sqliteGzip);
				const compressed = await gzipSQLite(
					paths.candidate,
					join(directory, "canonical.sqlite.gz"),
				);
				if (
					uncompressed.sha256 !== options.candidate.sha256 ||
					uncompressed.bytes !== options.candidate.bytes ||
					compressed.sha256 !== options.artifacts.sqliteGzip.sha256 ||
					compressed.bytes !== options.artifacts.sqliteGzip.bytes
				)
					throw new Error(
						"SQLite gzip bytes or canonical compression mismatch",
					);
				return true;
			});
			details.quality = await stage("independent-quality", () => {
				const reader = openQualityDatabase(paths.candidate);
				close.push(reader.close);
				const previous =
					baseline === null
						? undefined
						: openQualityDatabase(paths.baselineCandidate);
				if (previous) close.push(previous.close);
				return evaluateQuality({
					releaseId: request.releaseId,
					assessedAt: options.assessedAt,
					benchmark: json(paths.benchmark),
					policy: policy.quality,
					inputs: {
						candidateSha256: options.candidate.sha256,
						benchmarkSha256: options.benchmark.sha256,
						policySha256: digestJson(policy.quality),
						baselineSha256:
							baseline === null
								? null
								: (options.baseline as NonNullable<typeof options.baseline>)
										.candidate.sha256,
					},
					lookup: reader.lookup,
					baselineLookup: previous?.lookup,
				});
			});
			if (details.quality !== null)
				add(
					"quality-verdict",
					details.quality.verdict,
					policy.quality.accuracyStatus === "measured"
						? "All required independent benchmark checks must pass; full segmented evidence is in the bound details."
						: "The accuracy is not measured. All other required quality checks must pass.",
				);
			if (baseline !== null) {
				details.churn = await stage("range-churn", () =>
					rangeChurn(current.db, baseline.database.db),
				);
				if (details.churn !== null && policy.changes !== null)
					checks.push(
						...compareStatistics(
							current.statistics,
							baseline.database.statistics,
							details.churn,
							policy.changes,
						),
						...compareSizes(
							Object.fromEntries(
								Object.entries(options.artifacts).map(([name, pin]) => [
									name,
									pin.bytes,
								]),
							),
							baseline.sizes,
							policy.changes.maxArtifactGrowthBps,
						),
					);
			}
		} else
			add(
				"artifact-and-quality-validation",
				"incomplete",
				"A valid canonical database is required before parity and quality can be assessed.",
			);
		add(
			"regression-limits",
			policy.changes === null ? "incomplete" : "pass",
			"Release-wide change limits require a calibrated versioned policy.",
		);
		if (options.buildMetrics !== null) {
			details.buildMetrics = await stage("build-measurements", () => {
				const metrics = releaseBuildMetricsSchema.parse(
					json(paths.buildMetrics),
				);
				if (
					metrics.releaseId !== request.releaseId ||
					metrics.requestSha256 !== bindings.requestSha256 ||
					metrics.candidateSha256 !== bindings.candidateSha256 ||
					!isDeepStrictEqual(metrics.artifactDigests, artifactDigests) ||
					Date.parse(metrics.completedAt) > now ||
					Date.parse(metrics.completedAt) < Date.parse(request.order.createdAt)
				)
					throw new Error("Build metrics binding mismatch");
				return metrics;
			});
			if (details.buildMetrics !== null)
				checks.push(
					...checkResources(
						details.buildMetrics,
						baseline?.metrics ?? null,
						policy,
					),
				);
		} else
			add(
				"build-measurements",
				"incomplete",
				"Pinned build duration, peak RSS, and peak scratch observations are required.",
			);
		const overall = details.quality?.segments[0].current;
		report = releaseReportSchema.parse({
			schemaVersion: "2",
			releaseId: request.releaseId,
			createdAt: options.assessedAt,
			policyVersion: policy.version,
			benchmarkSha256: options.benchmark.sha256,
			...bindings,
			sourceSetSha256,
			policySha256: options.policy.sha256,
			verdict: verdict(checks),
			accuracyStatus: policy.quality.accuracyStatus,
			coverage: {
				eligible: overall?.samples ?? 0,
				found: overall?.metrics.lookup.found ?? 0,
			},
			accuracy: Object.fromEntries(
				["country", "region", "city"].map((key) => {
					const metric = overall?.metrics[key as "country" | "region" | "city"];
					return [
						key,
						{ eligible: metric?.eligible ?? 0, correct: metric?.correct ?? 0 },
					];
				}),
			),
			checks,
		});
	} catch (error) {
		diagnostic(errorMessage(error));
		report = null;
		details = null;
	} finally {
		for (const callback of close) {
			try {
				callback();
			} catch (error) {
				diagnostic(errorMessage(error));
				add(
					"database-close",
					"fail",
					"A private database could not be closed.",
				);
			}
		}
		if (workspace !== undefined) {
			try {
				rmSync(workspace, { recursive: true });
			} catch (error) {
				diagnostic(errorMessage(error));
				add(
					"private-cleanup",
					"fail",
					"Private workspace cleanup did not complete.",
				);
			}
		}
	}
	let result: ValidationResult = failure();
	if (report !== null && details !== null) {
		details.publicFiles = {
			"sources.json": fileDigest(sourcesText),
			"notices.txt": fileDigest(notices),
		};
		const content = `${JSON.stringify(details, null, 2)}\n`;
		add("details-sha256", "pass", fileDigest(content).sha256);
		result = releaseReportSchema.parse({
			...report,
			checks,
			verdict: verdict(checks),
		});
		for (const [name, data] of [
			["sources.json", sourcesText],
			["notices.txt", notices],
			["validation-details.json", content],
		])
			writeFileSync(join(options.outputDirectory, name), data, { flag: "wx" });
	}
	writeFileSync(
		join(options.outputDirectory, "validation.html"),
		renderReleaseValidation(result, details),
		{ flag: "wx" },
	);
	// JSON is the completion record. An interrupted or failed write cannot authorize publication.
	writeFileSync(
		join(options.outputDirectory, "validation.json"),
		`${JSON.stringify(result, null, 2)}\n`,
		{ flag: "wx" },
	);
	return result;
}
