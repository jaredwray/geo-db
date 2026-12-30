import { createReadStream, readFileSync } from "node:fs";
import { join } from "node:path";
import {
	r2ReleaseManifestSchema,
	releaseReportSchema,
	releaseRequestSchema,
} from "@geo-db/contracts";
import { z } from "zod";
import { writeHashedStream } from "../hashed-stream.js";
import { filePinSchema } from "../validate/release/inputs.js";
import {
	assertEqual,
	downloadLimitsSchema,
	type ReleaseReader,
} from "./bundle.js";
import { HttpReleaseReader } from "./http.js";
import { encode, hash } from "./records.js";
import { verifyCopy, withManifest } from "./verification.js";

export const publicationOptionsSchema = z.strictObject({
	request: filePinSchema,
	report: filePinSchema,
	details: filePinSchema,
	sources: filePinSchema,
	notices: filePinSchema,
	artifacts: z.strictObject({
		cityMmdb: filePinSchema,
		asnMmdb: filePinSchema,
		sqliteGzip: filePinSchema,
	}),
	origin: z.string(),
	scratchDirectory: z.string().min(1),
	limits: downloadLimitsSchema,
	maxAssessmentAgeMs: z.number().int().positive().max(86400000),
});
export type PublicationOptions = z.infer<typeof publicationOptionsSchema>;

/** Apply the publisher's input bounds before accepting a build handoff. */
export function assertPublicationInputLimits(options: PublicationOptions) {
	for (const [name, pin] of Object.entries({
		request: options.request,
		report: options.report,
		details: options.details,
		sources: options.sources,
		notices: options.notices,
		...options.artifacts,
	})) {
		const maximum =
			name in options.artifacts
				? options.limits.artifactBytes
				: options.limits.metadataBytes;
		if (pin.bytes > maximum)
			throw new Error(`Publication input exceeds byte limit: ${name}`);
	}
}

/** Freeze caller-owned files before any public write. Local configuration is trusted. */
export async function preparePublication(
	options: PublicationOptions,
	directory: string,
) {
	new HttpReleaseReader(options.origin);
	assertPublicationInputLimits(options);
	const paths: Record<string, string> = {};
	for (const [name, pin] of Object.entries({
		request: options.request,
		report: options.report,
		details: options.details,
		sources: options.sources,
		notices: options.notices,
		...options.artifacts,
	})) {
		const path = join(directory, name);
		const actual = await writeHashedStream(
			createReadStream(pin.path),
			path,
			pin.bytes,
		);
		assertEqual(
			actual,
			{ sha256: pin.sha256, bytes: pin.bytes },
			`publication input ${name}`,
		);
		paths[name] = path;
	}
	const read = (name: string) => readFileSync(paths[name], "utf8");
	const request = releaseRequestSchema.parse(JSON.parse(read("request")));
	assertEqual(request.mode, "publish", "publication request mode");
	const report = releaseReportSchema.parse(JSON.parse(read("report")));
	const sourceDocument = JSON.parse(read("sources"));
	const objectFiles = new Map<string, string>();
	const prefix = `releases/${request.releaseId}/`;
	const descriptor = (
		name: string,
		filename: string,
		pin: { sha256: string; bytes: number },
	) => {
		const objectKey = `${prefix}${filename}`;
		objectFiles.set(objectKey, paths[name]);
		return {
			...pin,
			storage: "r2",
			objectKey,
			url: new URL(objectKey, options.origin).href,
			etag: "local-preview",
		};
	};
	const manifest = r2ReleaseManifestSchema.parse({
		schemaVersion: "2",
		releaseId: request.releaseId,
		order: request.order,
		build: request.build,
		requestSha256: options.request.sha256,
		sourceSetSha256: report.sourceSetSha256,
		candidateSha256: report.candidateSha256,
		sources: sourceDocument.sources,
		state: "published",
		artifacts: Object.fromEntries(
			Object.entries(options.artifacts).map(([name, pin]) => [
				name,
				descriptor(name, `${name}.${pin.sha256}.preview`, {
					sha256: pin.sha256,
					bytes: pin.bytes,
				}),
			]),
		),
		sourceManifest: descriptor(
			"sources",
			`sources.${options.sources.sha256}.json`,
			{ sha256: options.sources.sha256, bytes: options.sources.bytes },
		),
		notices: descriptor("notices", `notices.${options.notices.sha256}.txt`, {
			sha256: options.notices.sha256,
			bytes: options.notices.bytes,
		}),
		verification: {
			artifact: descriptor(
				"report",
				`validation.${options.report.sha256}.json`,
				{ sha256: options.report.sha256, bytes: options.report.bytes },
			),
			policyVersion: report.policyVersion,
			policySha256: report.policySha256,
			benchmarkSha256: report.benchmarkSha256,
			verdict: "pass",
		},
	});
	const detailsKey = `${prefix}validation-details.${options.details.sha256}.json`;
	objectFiles.set(detailsKey, paths.details);
	const reader: ReleaseReader = {
		get: async (key) => {
			const path = objectFiles.get(key);
			return path === undefined
				? undefined
				: { body: createReadStream(path), etag: "local-preview" };
		},
	};
	const body = encode(manifest);
	const verified = await verifyCopy(
		withManifest(reader, body),
		body,
		directory,
		options.limits,
	);
	const details = z
		.object({ baselineReleaseId: z.string().nullable() })
		.parse(JSON.parse(read("details")));
	assertEqual(hash(read("request")), manifest.requestSha256, "frozen request");
	return {
		request,
		manifest,
		paths,
		read,
		detailsKey,
		baselineReleaseId: details.baselineReleaseId,
		verified,
	};
}
