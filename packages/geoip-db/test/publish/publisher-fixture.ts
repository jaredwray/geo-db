import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { LatestRelease } from "@geo-db/contracts";
import type { PublicationOptions } from "../../src/publish/prepare.js";
import { encode, hash } from "../../src/publish/records.js";
import { MemoryStore } from "../release/memory-store.js";
import {
	pin,
	readJson,
	rebind,
	writePin,
} from "../validate/release/fixtures.js";
import { commit, type Fixture, limits, releaseFixture } from "./fixture.js";

export function publishedPointer(
	fixture: Fixture,
	publicationId = randomUUID(),
): LatestRelease {
	const target = commit(fixture);
	return {
		schemaVersion: "2",
		publicationId,
		publishedAt: "2026-09-19T03:00:00Z",
		...target,
		order: fixture.manifest.order,
		manifestKey: `releases/${target.releaseId}/manifest.json`,
		previousReleaseId: null,
		action: "publish",
		reason: null,
	};
}
export async function nextFixture(directory: string, prior: Fixture) {
	const pointer = publishedPointer(prior);
	return releaseFixture(directory, "2026-09-20", async (options) => {
		options.baseline = {
			manifest: await writePin(
				join(directory, "baseline-manifest.json"),
				prior.manifest,
			),
			report: await writePin(
				join(directory, "baseline-report.json"),
				prior.report,
			),
			details: await writePin(
				join(directory, "baseline-details.json"),
				prior.details,
			),
			candidate: prior.options.candidate,
		};
		// Use the exact remote serializations, including their report/details hash chain.
		for (const [name, key] of [
			["manifest", pointer.manifestKey],
			["report", prior.manifest.verification.artifact.objectKey],
			[
				"details",
				`releases/${prior.manifest.releaseId}/validation-details.${prior.report.checks.find((check) => check.id === "details-sha256")?.reason}.json`,
			],
		] as const) {
			const file = options.baseline[name].path;
			const { writeFileSync } = await import("node:fs");
			writeFileSync(file, prior.store.objects.get(key)?.bytes as Buffer);
			options.baseline[name] = await pin(file);
		}
		const policy = readJson(options.policy.path);
		policy.quality.requireBaseline = true;
		options.policy = await writePin(options.policy.path, policy);
		await rebind(options);
	});
}
export async function publicationOptions(
	fixture: Fixture,
	scratchDirectory: string,
): Promise<PublicationOptions> {
	return {
		request: fixture.options.request,
		report: await pin(join(fixture.options.outputDirectory, "validation.json")),
		details: await pin(
			join(fixture.options.outputDirectory, "validation-details.json"),
		),
		sources: await pin(join(fixture.options.outputDirectory, "sources.json")),
		notices: await pin(join(fixture.options.outputDirectory, "notices.txt")),
		artifacts: fixture.options.artifacts,
		origin: "https://releases.example/",
		scratchDirectory,
		limits: { ...limits },
		maxAssessmentAgeMs: 3600000,
	};
}
export function stores() {
	const api = new MemoryStore(),
		control = new MemoryStore();
	return {
		api,
		control,
		publicReader: { get: api.get.bind(api) },
		uploader: {
			upload: async (input: {
				releaseId: string;
				name: string;
				file: { path: string; sha256: string };
			}) => {
				const objectKey = `releases/${input.releaseId}/${input.name}.${input.file.sha256}.${randomUUID()}.bin`;
				return {
					objectKey,
					etag: api.set(objectKey, readFileSync(input.file.path)),
				};
			},
		},
	};
}
export function installPrior(
	target: ReturnType<typeof stores>,
	fixture: Fixture,
) {
	const pointer = publishedPointer(fixture);
	for (const [key, value] of fixture.store.objects)
		target.api.set(key, value.bytes);
	target.api.set("latest.json", encode(pointer));
	return pointer;
}
export const rollbackBinding = (input: {
	target: unknown;
	reason: string;
	expectedPublicationId: string;
}) =>
	hash(
		encode({
			target: input.target,
			reason: input.reason,
			expectedPublicationId: input.expectedPublicationId,
		}),
	);
