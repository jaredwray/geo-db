import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	type ReleaseValidationPolicy,
	releaseRequestSchema,
	releaseValidationPolicySchema,
} from "@geo-db/contracts";
import Database from "better-sqlite3";
import requestFixture from "../../../../contracts/fixtures/release-request-v2.json";
import { exportPublicDatabase } from "../../../src/export/build.js";
import { exporterPath } from "../../../src/export/worker.js";
import {
	defaultReleaseSources,
	sourceArchiveSchema,
} from "../../../src/sources/archive.js";
import { snapshotFile } from "../../../src/sources/snapshot.js";
import type { ReleaseValidationOptions } from "../../../src/validate/release/inputs.js";
import { digestJson } from "../../../src/validate/release/sources.js";
import { fixture } from "../../export/fixture.js";
import {
	benchmark,
	policy as qualityPolicy,
	unmeasured,
} from "../quality/fixtures.js";

export async function pin(path: string) {
	const { sha256, bytes } = await snapshotFile(path);
	return { path, sha256, bytes };
}
export async function writePin(path: string, value: unknown) {
	writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
	return pin(path);
}
export const readJson = (path: string) =>
	JSON.parse(readFileSync(path, "utf8"));
export function policy(): ReleaseValidationPolicy {
	const quality = qualityPolicy();
	quality.requireBaseline = false;
	return releaseValidationPolicySchema.parse({
		schemaVersion: "1",
		version: "synthetic-release-policy-v1",
		review: {
			state: "approved",
			reviewerId: "synthetic-reviewer",
			reviewedAt: "2026-09-03T00:00:00Z",
		},
		calibrationSha256: "f".repeat(64),
		quality,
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
			maxRangeChurnBps: 100,
			maxArtifactGrowthBps: 1000,
			maxRuntimeGrowthBps: 1000,
			maxMemoryGrowthBps: 1000,
			maxScratchGrowthBps: 1000,
		},
		limits: {
			maxBuildRuntimeMs: 7200000,
			maxPeakRssBytes: 1000000,
			maxPeakScratchBytes: 10000000,
		},
	});
}

export async function setup(
	directory: string,
	day = "2026-09-20",
): Promise<ReleaseValidationOptions> {
	const candidate = await fixture(directory);
	const request = releaseRequestSchema.parse({
		...structuredClone(requestFixture),
		releaseId: `${day}.123456789.1`,
		order: { ...requestFixture.order, createdAt: `${day}T00:23:00Z` },
	});
	const definitions = defaultReleaseSources(new Date(day));
	const db = new Database(candidate.path);
	const original = JSON.parse(
		(
			db
				.prepare("SELECT value FROM release_metadata WHERE key='sources'")
				.get() as { value: string }
		).value,
	) as { id: string; sha256: string; bytes: number }[];
	const sources = definitions.map(({ format, ...definition }) => {
		const source = original.find(
			(source) => source.id === definition.id,
		) as (typeof original)[number];
		const checkedAt = `${day}T00:24:00Z`;
		return {
			format,
			key: `sources/${definition.id}/${source.sha256}/original`,
			source: {
				...definition,
				sha256: source.sha256,
				bytes: source.bytes,
				retrievedAt: checkedAt,
				checkedAt,
				lastModified: null,
				httpEtag: null,
				edition:
					definition.id === "dbip"
						? definition.edition
						: `${checkedAt}:${source.sha256}`,
			},
		};
	});
	const archive = sourceArchiveSchema.parse({
		schemaVersion: "1",
		releaseId: request.releaseId,
		definitionSha256: digestJson(definitions),
		createdAt: `${day}T00:25:00Z`,
		sources,
	});
	for (const [key, value] of Object.entries({
		releaseId: request.releaseId,
		sourceSetSha256: digestJson(archive),
		sourceArchiveCreatedAt: archive.createdAt,
		sources: JSON.stringify(sources.map((entry) => entry.source)),
	}))
		db.prepare("UPDATE release_metadata SET value=? WHERE key=?").run(
			value,
			key,
		);
	db.exec("VACUUM");
	db.close();
	const candidatePin = await pin(candidate.path);
	const exported = await exportPublicDatabase({
		releaseId: request.releaseId,
		buildEpoch: Math.floor(Date.parse(request.order.createdAt) / 1000),
		sqlite: candidatePin,
		outputDirectory: join(directory, "export"),
	});
	const artifacts = {
		cityMmdb: await pin(
			join(directory, "export", exported.artifacts.city.name),
		),
		asnMmdb: await pin(join(directory, "export", exported.artifacts.asn.name)),
		sqliteGzip: await pin(
			join(directory, "export", exported.artifacts.sqlite.name),
		),
	};
	const benchmarkPin = await writePin(
		join(directory, "benchmark.json"),
		benchmark(),
	);
	const policyPin = await writePin(join(directory, "policy.json"), policy());
	const configuration = await writePin(join(directory, "configuration.json"), {
		schemaVersion: "1",
		sourceDefinitionSha256: archive.definitionSha256,
		benchmarkSha256: benchmarkPin.sha256,
		validationPolicySha256: policyPin.sha256,
		exporterSha256: (await pin(exporterPath)).sha256,
	});
	request.build.configSha256 = configuration.sha256;
	const requestPin = await writePin(join(directory, "request.json"), request);
	const buildMetrics = await writePin(join(directory, "metrics.json"), {
		schemaVersion: "1",
		releaseId: request.releaseId,
		requestSha256: requestPin.sha256,
		candidateSha256: candidatePin.sha256,
		artifactDigests: {
			cityMmdb: artifacts.cityMmdb.sha256,
			asnMmdb: artifacts.asnMmdb.sha256,
			sqliteGzip: artifacts.sqliteGzip.sha256,
		},
		completedAt: `${day}T01:00:00Z`,
		durationMs: 1000,
		peakRssBytes: 10000,
		peakScratchBytes: 100000,
	});
	return {
		assessedAt: `${day}T02:00:00Z`,
		request: requestPin,
		configuration,
		archive: await writePin(join(directory, "archive.json"), archive),
		policy: policyPin,
		benchmark: benchmarkPin,
		candidate: candidatePin,
		artifacts,
		sourceFiles: Object.fromEntries(
			definitions.map((definition) => [
				definition.id,
				join(directory, definition.id),
			]),
		),
		buildMetrics,
		baseline: null,
		outputDirectory: join(directory, "validation"),
	};
}

/** Use a reviewed policy that does not measure accuracy, and an empty benchmark. */
export async function skipAccuracy(options: ReleaseValidationOptions) {
	const { policy: quality, benchmark } = unmeasured();
	options.policy = await writePin(options.policy.path, {
		...policy(),
		quality,
	});
	options.benchmark = await writePin(options.benchmark.path, benchmark);
	await rebind(options);
}

export async function rebind(options: ReleaseValidationOptions) {
	const config = readJson(options.configuration.path);
	config.validationPolicySha256 = options.policy.sha256;
	config.benchmarkSha256 = options.benchmark.sha256;
	config.sourceDefinitionSha256 = readJson(
		options.archive.path,
	).definitionSha256;
	options.configuration = await writePin(options.configuration.path, config);
	const request = readJson(options.request.path);
	request.build.configSha256 = options.configuration.sha256;
	options.request = await writePin(options.request.path, request);
	if (options.buildMetrics !== null) {
		const metrics = readJson(options.buildMetrics.path);
		metrics.requestSha256 = options.request.sha256;
		metrics.candidateSha256 = options.candidate.sha256;
		metrics.artifactDigests = Object.fromEntries(
			Object.entries(options.artifacts).map(([name, pin]) => [
				name,
				pin.sha256,
			]),
		);
		options.buildMetrics = await writePin(options.buildMetrics.path, metrics);
	}
}
