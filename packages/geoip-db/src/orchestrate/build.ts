import { randomUUID } from "node:crypto";
import {
	createReadStream,
	existsSync,
	mkdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import {
	releaseBuildMetricsSchema,
	releaseReportSchema,
	releaseValidationConfigurationSchema,
	releaseValidationPolicySchema,
} from "@geo-db/contracts";
import { z } from "zod";
import { errorMessage } from "../errors.js";
import { writeHashedStream } from "../hashed-stream.js";
import { assertEqual } from "../publish/bundle.js";
import { fetchRelease } from "../publish/download.js";
import { HttpReleaseReader } from "../publish/http.js";
import {
	assertPublicationInputLimits,
	publicationOptionsSchema,
} from "../publish/prepare.js";
import { encode, hash, writeExact } from "../publish/records.js";
import { readState, registerState, requestStateKey } from "../publish/state.js";
import { type ObjectStore, restoreObject } from "../release/objects.js";
import { sqliteSchemaVersion } from "../release/schema.js";
import {
	acquireSourceArchive,
	defaultReleaseSources,
	releaseSourcesFor,
	replaySourceArchive,
	type SourceArchive,
	sourceArchiveSchema,
} from "../sources/archive.js";
import { snapshotFile } from "../sources/snapshot.js";
import { digestJson } from "../validate/release/sources.js";
import { buildOptionsSchema, buildRequestSchema } from "./inputs.js";
import { BuildObserver } from "./observe.js";
import { runBuildStage } from "./process.js";
import type { BuildStage } from "./stage.js";

const json = (path: string): unknown => JSON.parse(readFileSync(path, "utf8"));
export async function pinFile(path: string) {
	const { sha256, bytes } = await snapshotFile(path);
	return { path, sha256, bytes };
}
interface PrivateFile {
	objectKey: string;
	sha256: string;
	bytes: number;
	etag: string;
}
export interface BuildOutcome {
	schemaVersion: "1";
	kind: "release-build-outcome";
	releaseId: string;
	attemptId: string;
	requestSha256: string;
	/** An incomplete build saved all files, but its policy or benchmark has no approval. */
	status: "ready" | "incomplete" | "failed";
	stage: string;
	completedAt: string;
	files: Record<string, PrivateFile>;
	timingsMs: Record<string, number>;
	verdict: "pass" | "fail" | "incomplete" | null;
}

/** Builds only private artifacts. Publication requires the separate F2 publisher identity. */
export async function runReleaseBuild(
	store: ObjectStore,
	input: unknown,
	diagnostic: (message: string) => void,
): Promise<BuildOutcome> {
	const options = buildOptionsSchema.parse(input);
	const reader = new HttpReleaseReader(options.origin);
	const directory = resolve(options.outputDirectory);
	mkdirSync(directory, { mode: 0o700 });
	for (const name of [
		"inputs",
		"tmp",
		"baseline",
		"verify",
		"publication-scratch",
	])
		mkdirSync(join(directory, name), { mode: 0o700 });
	const pins = {} as Record<
		"request" | "configuration" | "policy" | "benchmark",
		Awaited<ReturnType<typeof pinFile>>
	>;
	for (const name of [
		"request",
		"configuration",
		"policy",
		"benchmark",
	] as const) {
		const pin = options[name];
		const path = join(directory, "inputs", `${name}.json`);
		const actual = await writeHashedStream(
			createReadStream(pin.path),
			path,
			pin.bytes,
		);
		assertEqual(
			actual,
			{ sha256: pin.sha256, bytes: pin.bytes },
			`frozen ${name}`,
		);
		pins[name] = { path, ...actual };
	}
	const request = buildRequestSchema.parse(json(pins.request.path));
	assertEqual(
		request.mode === "replay",
		options.replayArchive !== null,
		"replay archive input",
	);
	let replay: SourceArchive | null = null;
	if (options.replayArchive !== null) {
		const pin = options.replayArchive;
		const path = join(directory, "inputs", "replay-archive.json");
		assertEqual(
			await writeHashedStream(createReadStream(pin.path), path, pin.bytes),
			{ sha256: pin.sha256, bytes: pin.bytes },
			"frozen replay archive",
		);
		replay = sourceArchiveSchema.parse(json(path));
		assertEqual(replay.releaseId, request.replayReleaseId, "replayed release");
	}
	const configuration = releaseValidationConfigurationSchema.parse(
		json(pins.configuration.path),
	);
	releaseValidationPolicySchema.parse(json(pins.policy.path));
	let definitions = releaseSourcesFor(request.order.createdAt);
	if (replay !== null) {
		const dbip = replay.sources.find((entry) => entry.source.id === "dbip");
		if (dbip === undefined)
			throw new Error("Replay archive is missing the dbip source");
		if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(dbip.source.edition))
			throw new Error("Replay dbip edition must be a valid YYYY-MM month");
		definitions = defaultReleaseSources(
			new Date(`${dbip.source.edition}-01T00:00:00Z`),
		);
	}
	assertEqual(
		configuration.sourceDefinitionSha256,
		digestJson(definitions),
		"source configuration",
	);
	assertEqual(
		request.build.configSha256,
		pins.configuration.sha256,
		"request configuration",
	);
	assertEqual(
		configuration.validationPolicySha256,
		pins.policy.sha256,
		"policy configuration",
	);
	assertEqual(
		configuration.benchmarkSha256,
		pins.benchmark.sha256,
		"benchmark configuration",
	);
	assertEqual(
		[
			request.build.sqliteSchemaVersion,
			request.build.mmdbSchemaVersion,
			request.build.exporterVersion,
		],
		[sqliteSchemaVersion, "1", "1"],
		"build formats",
	);
	const attemptId = randomUUID();
	const prefix = `runs/${request.releaseId}/builds/${attemptId}`;
	const files: Record<string, PrivateFile> = {};
	const timingsMs: Record<string, number> = {};
	let stageName = "register";
	let verdict: BuildOutcome["verdict"] = null;
	let status: BuildOutcome["status"] = "failed";
	const observer = new BuildObserver(directory, options.budgets);
	const active = async () => {
		const state = await readState(
			store,
			requestStateKey(request.releaseId),
			pins.request.sha256,
		);
		assertEqual(state.value.state, "active", "active build request");
		return state;
	};
	const stage = async <T>(name: string, task: () => Promise<T>): Promise<T> => {
		stageName = name;
		observer.snapshot();
		await active();
		await writeExact(
			store,
			`${prefix}/stages/${name}-started.json`,
			encode({ startedAt: new Date().toISOString() }),
			"absent",
		);
		const start = performance.now();
		try {
			const result = await task();
			observer.snapshot();
			await active();
			await writeExact(
				store,
				`${prefix}/stages/${name}-completed.json`,
				encode({ completedAt: new Date().toISOString() }),
				"absent",
			);
			return result;
		} finally {
			timingsMs[name] = Math.ceil(performance.now() - start);
		}
	};
	const child = (name: BuildStage, input: unknown) =>
		runBuildStage(
			name,
			input,
			directory,
			Math.max(
				1,
				options.budgets.maxDurationMs - observer.snapshot().durationMs,
			),
		);
	const save = async (name: string, path: string) => {
		const pin = await pinFile(path);
		const objectKey = `${prefix}/files/${name}.${pin.sha256}`;
		await writeExact(
			store,
			`${prefix}/uploads/${name}.json`,
			encode({ objectKey, sha256: pin.sha256, bytes: pin.bytes }),
			"absent",
		);
		const etag = await store.upload(objectKey, path);
		const verification = join(directory, "verify", name);
		await restoreObject(store, objectKey, verification, pin);
		rmSync(verification);
		files[name] = { objectKey, sha256: pin.sha256, bytes: pin.bytes, etag };
	};
	try {
		await writeExact(
			store,
			`runs/${request.releaseId}/request.json`,
			readFileSync(pins.request.path, "utf8"),
			"absent",
		);
		await registerState(
			store,
			requestStateKey(request.releaseId),
			pins.request.sha256,
		);
		await active();
		const identities = Object.fromEntries(
			Object.entries(pins).map(([name, { sha256, bytes }]) => [
				name,
				{ sha256, bytes },
			]),
		);
		await writeExact(
			store,
			`runs/${request.releaseId}/build-plan.json`,
			encode({
				schemaVersion: "1",
				inputs: identities,
				baseline: options.baseline,
				origin: options.origin,
				limits: options.limits,
				intake: options.intake,
				budgets: options.budgets,
				maxAssessmentAgeMs: options.maxAssessmentAgeMs,
				replayArchive:
					options.replayArchive === null
						? null
						: {
								sha256: options.replayArchive.sha256,
								bytes: options.replayArchive.bytes,
							},
			}),
			"absent",
		);
		await writeExact(
			store,
			`${prefix}/started.json`,
			encode({
				releaseId: request.releaseId,
				requestSha256: pins.request.sha256,
				startedAt: new Date().toISOString(),
			}),
			"absent",
		);
		await stage("inputs", async () => {
			for (const [name, pin] of Object.entries(pins))
				await save(`${name}.json`, pin.path);
		});
		const sourceDirectory = join(directory, "sources");
		const archive = await stage("intake", async () => {
			if (replay !== null) {
				await replaySourceArchive(store, replay, sourceDirectory);
				return replay;
			}
			return acquireSourceArchive({
				releaseId: request.releaseId,
				directory: sourceDirectory,
				definitions,
				store,
				...options.intake,
			});
		});
		const archivePath = join(directory, "archive.json");
		writeFileSync(archivePath, encode(archive), { flag: "wx" });
		const sourceFiles = Object.fromEntries(
			archive.sources.map((entry) => [
				entry.source.id,
				join(
					sourceDirectory,
					`${entry.source.id}.${entry.format === "geonames-zip" ? "zip" : "gz"}`,
				),
			]),
		);
		const candidatePath = join(directory, "canonical.sqlite");
		await stage("sqlite", async () => {
			const sqlite = await child("sqlite", {
				releaseId: request.releaseId,
				archive,
				files: sourceFiles,
				outputPath: candidatePath,
			});
			assertEqual(
				z.object({ cleanupErrors: z.array(z.string()) }).parse(sqlite)
					.cleanupErrors,
				[],
				"SQLite cleanup",
			);
		});
		const candidate = await pinFile(candidatePath);
		const exportDirectory = join(directory, "export");
		await stage("export", async () => {
			const exported = await child("export", {
				releaseId: request.releaseId,
				buildEpoch: Math.floor(Date.parse(request.order.createdAt) / 1000),
				sqlite: candidate,
				outputDirectory: exportDirectory,
			});
			assertEqual(
				z
					.object({
						toolchain: z.object({
							executable: z.object({ sha256: z.string() }),
						}),
					})
					.parse(exported).toolchain.executable.sha256,
				configuration.exporterSha256,
				"actual exporter",
			);
		});
		const artifacts = {
			cityMmdb: await pinFile(join(exportDirectory, "city.mmdb")),
			asnMmdb: await pinFile(join(exportDirectory, "asn.mmdb")),
			sqliteGzip: await pinFile(join(exportDirectory, "database.sqlite.gz")),
		};
		const measurements = observer.snapshot();
		const metrics = releaseBuildMetricsSchema.parse({
			schemaVersion: "1",
			releaseId: request.releaseId,
			requestSha256: pins.request.sha256,
			candidateSha256: candidate.sha256,
			artifactDigests: Object.fromEntries(
				Object.entries(artifacts).map(([name, pin]) => [name, pin.sha256]),
			),
			completedAt: new Date().toISOString(),
			durationMs: measurements.durationMs,
			peakRssBytes: measurements.peakRssBytes,
			peakScratchBytes: measurements.peakScratchBytes,
		});
		const metricsPath = join(directory, "build-metrics.json");
		writeFileSync(metricsPath, encode(metrics), { flag: "wx" });
		// Only the validation uses the previous release. Do not keep its large files on
		// the disk during the build, and do not include them in the measurements above.
		const baseline = await stage("baseline", async () => {
			if (options.baseline === null) return null;
			const bundle = await fetchRelease(reader, {
				pin: options.baseline,
				outputDirectory: join(directory, "baseline"),
				limits: options.limits,
			});
			return {
				manifest: await pinFile(join(bundle.path, "manifest.json")),
				report: await pinFile(join(bundle.path, "validation.json")),
				details: await pinFile(join(bundle.path, "validation-details.json")),
				candidate: await pinFile(join(bundle.path, "canonical.sqlite")),
			};
		});
		const assessment = join(directory, "assessment");
		const archivePin = await pinFile(archivePath);
		const metricsPin = await pinFile(metricsPath);
		const report = await stage("validate", () =>
			child("validate", {
				assessedAt: new Date().toISOString(),
				...pins,
				archive: archivePin,
				candidate,
				artifacts,
				sourceFiles,
				buildMetrics: metricsPin,
				baseline,
				outputDirectory: assessment,
			}),
		);
		verdict = z
			.object({ verdict: z.enum(["pass", "fail", "incomplete"]) })
			.parse(report).verdict;
		await stage("evidence", async () => {
			for (const name of [
				"validation.json",
				"validation-details.json",
				"validation.html",
				"sources.json",
				"notices.txt",
			])
				if (existsSync(join(assessment, name)))
					await save(name, join(assessment, name));
			await save("archive.json", archivePath);
			await save("build-metrics.json", metricsPath);
			await save("export.json", join(exportDirectory, "export.json"));
			for (const [name, pin] of Object.entries(artifacts))
				await save(name, pin.path);
		});
		if (verdict === "incomplete") status = "incomplete";
		assertEqual(
			releaseReportSchema.parse(report).verdict,
			"pass",
			"passing release assessment",
		);
		const handoffSha256 = await stage("handoff", async () => {
			const publication = publicationOptionsSchema.parse({
				request: pins.request,
				report: await pinFile(join(assessment, "validation.json")),
				details: await pinFile(join(assessment, "validation-details.json")),
				sources: await pinFile(join(assessment, "sources.json")),
				notices: await pinFile(join(assessment, "notices.txt")),
				artifacts,
				origin: options.origin,
				scratchDirectory: join(directory, "publication-scratch"),
				limits: options.limits,
				maxAssessmentAgeMs: options.maxAssessmentAgeMs,
			});
			assertPublicationInputLimits(publication);
			if (candidate.bytes > options.limits.sqliteBytes)
				throw new Error("Build candidate exceeds SQLite byte limit");
			writeFileSync(join(directory, "publication.json"), encode(publication), {
				flag: "wx",
			});
			const handoff = encode({
				schemaVersion: "1",
				releaseId: request.releaseId,
				requestSha256: pins.request.sha256,
				candidate: { sha256: candidate.sha256, bytes: candidate.bytes },
				files,
				baseline: options.baseline,
				observations: observer.snapshot(),
			});
			await writeExact(store, `${prefix}/handoff.json`, handoff, "absent");
			return hash(handoff);
		});
		const readyState = await active();
		// Readiness and cancellation compete on one ETag. Later cancellation
		// revokes this receipt; a historical ready outcome is not authority.
		await writeExact(
			store,
			requestStateKey(request.releaseId),
			encode({
				...readyState.value,
				readyBuild: { attemptId, handoffSha256 },
			}),
			{ etag: readyState.etag },
		);
		status = "ready";
	} catch (error) {
		diagnostic(errorMessage(error));
	} finally {
		observer.close();
	}
	const outcome: BuildOutcome = {
		schemaVersion: "1",
		kind: "release-build-outcome",
		releaseId: request.releaseId,
		attemptId,
		requestSha256: pins.request.sha256,
		status,
		stage: stageName,
		completedAt: new Date().toISOString(),
		files,
		timingsMs,
		verdict,
	};
	writeFileSync(join(directory, "outcome.json"), encode(outcome), {
		flag: "wx",
	});
	await writeExact(store, `${prefix}/outcome.json`, encode(outcome), "absent");
	return outcome;
}
