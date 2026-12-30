import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { r2ReleaseBundleSchema } from "@geo-db/contracts";
import { runReleaseValidation } from "../../src/validate/release/command.js";
import type { ReleaseValidationOptions } from "../../src/validate/release/inputs.js";
import type { ValidationDetails } from "../../src/validate/release/types.js";
import { MemoryStore } from "../release/memory-store.js";
import { readJson, setup } from "../validate/release/fixtures.js";

export const digest = (bytes: Buffer | string) => ({
	sha256: createHash("sha256").update(bytes).digest("hex"),
	bytes: Buffer.byteLength(bytes),
});
export const limits = {
	metadataBytes: 5 * 1024 * 1024,
	artifactBytes: 1024 * 1024,
	sqliteBytes: 1024 * 1024,
};

/** Synthetic passing E2 evidence with real SQLite, gzip, and both MMDB files. */
export async function releaseFixture(
	directory: string,
	day?: string,
	configure?: (options: ReleaseValidationOptions) => Promise<void>,
) {
	const options = await setup(directory, day);
	await configure?.(options);
	const diagnostics: string[] = [];
	const result = await runReleaseValidation(options, (message) =>
		diagnostics.push(message),
	);
	if (result.verdict !== "pass") throw new Error(JSON.stringify(diagnostics));
	const store = new MemoryStore();
	const request = readJson(options.request.path);
	const report = readJson(join(options.outputDirectory, "validation.json"));
	const details = readJson(
		join(options.outputDirectory, "validation-details.json"),
	) as ValidationDetails;
	const artifact = (name: string, path: string) => {
		const bytes = readFileSync(path);
		const objectKey = `releases/${request.releaseId}/${name}`;
		const etag = store.set(objectKey, bytes);
		return {
			storage: "r2",
			objectKey,
			etag,
			url: `https://releases.example/${objectKey}`,
			...digest(bytes),
		};
	};
	const manifest = {
		schemaVersion: "2",
		releaseId: request.releaseId,
		order: request.order,
		build: request.build,
		requestSha256: options.request.sha256,
		sourceSetSha256: report.sourceSetSha256,
		candidateSha256: options.candidate.sha256,
		sources: readJson(options.archive.path).sources.map(
			(entry: { source: unknown }) => entry.source,
		),
		state: "published",
		artifacts: Object.fromEntries(
			Object.entries(options.artifacts).map(([name, file]) => [
				name,
				artifact(`${name}.bin`, file.path),
			]),
		),
		sourceManifest: artifact(
			"sources.json",
			join(options.outputDirectory, "sources.json"),
		),
		notices: artifact(
			"notices.txt",
			join(options.outputDirectory, "notices.txt"),
		),
		verification: {
			artifact: artifact(
				"validation.json",
				join(options.outputDirectory, "validation.json"),
			),
			policyVersion: report.policyVersion,
			policySha256: report.policySha256,
			benchmarkSha256: report.benchmarkSha256,
			verdict: "pass",
		},
	};
	return {
		...r2ReleaseBundleSchema.parse({ manifest, report }),
		details,
		store,
		options,
	};
}
export type Fixture = Awaited<ReturnType<typeof releaseFixture>>;

/** Re-pin modified evidence so negative tests exercise semantic checks, not only hash checks. */
export function commit(
	fixture: Pick<Fixture, "manifest" | "report" | "details" | "store">,
) {
	const { manifest, report, details, store } = fixture;
	const prefix = `releases/${manifest.releaseId}/`;
	const detailsText = JSON.stringify(details);
	const detailsSha = digest(detailsText).sha256;
	store.set(`${prefix}validation-details.${detailsSha}.json`, detailsText);
	const binding = report.checks.find((check) => check.id === "details-sha256");
	if (binding) binding.reason = detailsSha;
	const reportText = JSON.stringify(report);
	store.set(manifest.verification.artifact.objectKey, reportText);
	Object.assign(manifest.verification.artifact, digest(reportText));
	const manifestText = JSON.stringify(manifest);
	store.set(`${prefix}manifest.json`, manifestText);
	return {
		releaseId: manifest.releaseId,
		manifestSha256: digest(manifestText).sha256,
	};
}

export function replaceArtifact(
	fixture: Fixture,
	name: keyof Fixture["manifest"]["artifacts"],
	bytes: Buffer,
) {
	const metadata = digest(bytes);
	fixture.store.set(fixture.manifest.artifacts[name].objectKey, bytes);
	Object.assign(fixture.manifest.artifacts[name], metadata);
	fixture.report.artifactDigests[name] = metadata.sha256;
	fixture.details.artifacts[name] = metadata;
	fixture.details.inputs[name] = metadata.sha256;
	if (fixture.details.buildMetrics)
		fixture.details.buildMetrics.artifactDigests[name] = metadata.sha256;
}
