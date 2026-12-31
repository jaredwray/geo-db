import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Readable } from "node:stream";
import { setTimeout } from "node:timers/promises";
import {
	identifier,
	releaseSourceSchema,
	sha256,
	sourceSnapshotSchema,
	timestamp,
} from "@geo-db/contracts";
import { z } from "zod";
import { writeFileAtomically } from "../atomic-file.js";
import { writeHashedStream } from "../hashed-stream.js";
import {
	type ObjectStore,
	readObjectJson,
	restoreObject,
} from "../release/objects.js";
import { redactUrl } from "./url.js";

const formatSchema = z.enum(["geonames-zip", "dbip-gzip", "asn-gzip"]);
export const releaseSourceDefinitionSchema = sourceSnapshotSchema
	.omit({
		sha256: true,
		bytes: true,
		retrievedAt: true,
	})
	.extend({ format: formatSchema });
export type ReleaseSourceDefinition = z.infer<
	typeof releaseSourceDefinitionSchema
>;

const archivedSourceSchema = z
	.strictObject({
		source: releaseSourceSchema,
		format: formatSchema,
		key: z.string(),
	})
	.refine((entry) => {
		const prefix = `sources/${entry.source.id}/${entry.source.sha256}/`;
		return (
			entry.key.startsWith(prefix) &&
			/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(entry.key.slice(prefix.length))
		);
	}, "Archive key must bind the source identity and digest without traversal");

export const sourceArchiveSchema = z
	.strictObject({
		schemaVersion: z.literal("1"),
		releaseId: identifier,
		definitionSha256: sha256,
		createdAt: timestamp,
		sources: z.array(archivedSourceSchema).min(1),
	})
	.refine(
		(archive) =>
			new Set(archive.sources.map((entry) => entry.source.id)).size ===
			archive.sources.length,
		"Archive source IDs must be unique",
	);
export type SourceArchive = z.infer<typeof sourceArchiveSchema>;

const intakeRequestSchema = z.strictObject({
	definitionSha256: sha256,
	startedAt: timestamp,
});

/** Public build inputs exclude the boundary-timezone source that the policy blocks. */
export function defaultReleaseSources(date: Date): ReleaseSourceDefinition[] {
	const edition = date.toISOString().slice(0, 7);
	const geonames = {
		id: "geonames",
		edition: "live-snapshot",
		url: "https://download.geonames.org/export/dump/allCountries.zip",
		licenseId: "CC-BY-4.0",
		licenseUrl: "https://creativecommons.org/licenses/by/4.0/",
		attribution: "GeoNames, https://www.geonames.org/",
		transformationNotice:
			"Normalized places and administrative names; matched GeoNames identifiers and the time zones of the matched places. See the source snapshot digest for the exact edition.",
		publication: "allowed" as const,
		format: "geonames-zip" as const,
	};
	const asn = {
		edition: "live-snapshot",
		licenseId: "PDDL-1.0",
		licenseUrl: "https://opendatacommons.org/licenses/pddl/1-0/",
		attribution: "IPtoASN, https://iptoasn.com/",
		transformationNotice:
			"Normalized independent network ranges; registration country is not physical location.",
		publication: "allowed" as const,
		format: "asn-gzip" as const,
	};
	// Use the same schema field order as intake before hashing the catalog.
	return z.array(releaseSourceDefinitionSchema).parse([
		geonames,
		{
			...asn,
			id: "iptoasn_v4",
			url: "https://iptoasn.com/data/ip2asn-v4.tsv.gz",
		},
		{
			...asn,
			id: "iptoasn_v6",
			url: "https://iptoasn.com/data/ip2asn-v6.tsv.gz",
		},
		{
			id: "dbip",
			edition,
			url: `https://download.db-ip.com/free/dbip-city-lite-${edition}.csv.gz`,
			licenseId: "CC-BY-4.0",
			licenseUrl: "https://creativecommons.org/licenses/by/4.0/",
			attribution: "IP Geolocation by DB-IP, https://db-ip.com/",
			transformationNotice:
				"Normalized location ranges, excluded special-purpose space, and matched supported GeoNames places. City Lite has reduced coverage and accuracy.",
			publication: "allowed",
			format: "dbip-gzip",
		},
		{
			...geonames,
			id: "geonames_postal",
			url: "https://download.geonames.org/export/zip/allCountries.zip",
			attribution: "GeoNames Postal Codes, https://www.geonames.org/",
			transformationNotice:
				"Selected the nearest postal code in the same country for each location. The postal code is an estimate. See the source snapshot digest for the exact edition.",
		},
	]);
}

/**
 * Select the sources for a new build. DB-IP adds the edition of a month during
 * its first day, thus a build that starts on that day uses the previous one.
 */
export function releaseSourcesFor(
	createdAt: string,
): ReleaseSourceDefinition[] {
	return defaultReleaseSources(new Date(Date.parse(createdAt) - 86400000));
}

export interface ArchiveIntakeOptions {
	releaseId: string;
	directory: string;
	definitions: ReleaseSourceDefinition[];
	store: ObjectStore;
	/** Every attempt fetches upstream; retries never read the legacy monthly cache. */
	attempts?: number;
	timeoutMs?: number;
}

/** Freeze current upstream bytes before ingestion, retaining every archive in private storage. */
export async function acquireSourceArchive(
	options: ArchiveIntakeOptions,
): Promise<SourceArchive> {
	identifier.parse(options.releaseId);
	const definitions = z
		.array(releaseSourceDefinitionSchema)
		.min(1)
		.parse(options.definitions);
	if (
		new Set(definitions.map((source) => source.id)).size !== definitions.length
	)
		throw new Error("Duplicate source definition");
	const attempts = z
		.number()
		.int()
		.min(1)
		.max(5)
		.parse(options.attempts ?? 3);
	const timeoutMs = z
		.number()
		.int()
		.positive()
		.parse(options.timeoutMs ?? 300_000);
	const definitionSha256 = createHash("sha256")
		.update(JSON.stringify(definitions))
		.digest("hex");
	const manifestKey = `runs/${options.releaseId}/sources.json`;
	const sealed = await readObjectJson(options.store, manifestKey);
	if (sealed) {
		const archive = sourceArchiveSchema.parse(sealed.value);
		if (
			archive.releaseId !== options.releaseId ||
			archive.definitionSha256 !== definitionSha256
		)
			throw new Error("Archived intake does not match the release request");
		await replaySourceArchive(options.store, archive, options.directory);
		return archive;
	}
	const requestKey = `runs/${options.releaseId}/intake.json`;
	const existing = await readObjectJson(options.store, requestKey);
	const request = existing
		? intakeRequestSchema.parse(existing.value)
		: { definitionSha256, startedAt: new Date().toISOString() };
	if (request.definitionSha256 !== definitionSha256)
		throw new Error("Source definitions changed during intake");
	if (!existing)
		await options.store.put(requestKey, JSON.stringify(request), "absent");
	assertIntakeWindow(request.startedAt);
	mkdirSync(options.directory, { recursive: true });
	const sources: SourceArchive["sources"] = [];
	for (const definition of definitions) {
		const entryKey = `runs/${options.releaseId}/intake/${definition.id}.json`;
		const completed = await readObjectJson(options.store, entryKey);
		if (completed) {
			const entry = archivedSourceSchema.parse(completed.value);
			if (entry.source.id !== definition.id)
				throw new Error("Stored source ID does not match intake");
			sources.push(entry);
			continue;
		}
		const extension = definition.format === "geonames-zip" ? "zip" : "gz";
		const path = join(options.directory, `${definition.id}.${extension}`);
		const { headers, ...snapshot } = await downloadFreshSource(
			definition.url,
			path,
			attempts,
			timeoutMs,
		);
		const checkedAt = new Date().toISOString();
		const { format, ...metadata } = definition;
		const source = releaseSourceSchema.parse({
			...metadata,
			...snapshot,
			retrievedAt: checkedAt,
			url: redactUrl(definition.url),
			checkedAt,
			lastModified: parseLastModified(headers.get("last-modified")),
			httpEtag: headers.get("etag"),
			edition:
				definition.edition === "live-snapshot"
					? `${checkedAt}:${snapshot.sha256}`
					: definition.edition,
		});
		// A new physical key per upload avoids assuming multipart conditional completion.
		const key = `sources/${source.id}/${source.sha256}/${randomUUID()}.${extension}`;
		await options.store.upload(key, path);
		await restoreObject(options.store, key, path, source);
		const entry = { source, format, key };
		await options.store.put(entryKey, JSON.stringify(entry), "absent");
		sources.push(entry);
	}
	assertIntakeWindow(request.startedAt);
	const archive = sourceArchiveSchema.parse({
		schemaVersion: "1",
		releaseId: options.releaseId,
		definitionSha256,
		createdAt: new Date().toISOString(),
		sources,
	});
	await options.store.put(manifestKey, JSON.stringify(archive), "absent");
	await replaySourceArchive(options.store, archive, options.directory);
	writeFileSync(
		join(options.directory, "sources.json"),
		`${JSON.stringify(archive, null, 2)}\n`,
		{ flag: "wx" },
	);
	return archive;
}

function assertIntakeWindow(startedAt: string): void {
	const age = Date.now() - Date.parse(startedAt);
	if (age < 0 || age > 24 * 60 * 60 * 1000)
		throw new Error(
			"Source intake exceeded its 24-hour window; create a new release request",
		);
}

/** Original IDs, compressed-byte digests, editions, and retrieval times survive replay. */
export async function replaySourceArchive(
	store: ObjectStore,
	input: unknown,
	directory: string,
): Promise<Record<string, string>> {
	const archive = sourceArchiveSchema.parse(input);
	mkdirSync(directory, { recursive: true });
	const files: Record<string, string> = {};
	for (const entry of archive.sources) {
		const extension = entry.format === "geonames-zip" ? "zip" : "gz";
		const path = join(directory, `${entry.source.id}.${extension}`);
		await restoreObject(store, entry.key, path, entry.source);
		files[entry.source.id] = path;
	}
	return files;
}

function parseLastModified(value: string | null): string | null {
	if (value === null || !Number.isFinite(Date.parse(value))) return null;
	return new Date(value).toISOString();
}

async function downloadFreshSource(
	url: string,
	destination: string,
	attempts: number,
	timeoutMs: number,
): Promise<{ headers: Headers; sha256: string; bytes: number }> {
	for (let attempt = 1; ; attempt++) {
		try {
			const response = await fetch(url, {
				signal: AbortSignal.timeout(timeoutMs),
				headers: { "accept-encoding": "identity" },
			});
			if (!response.ok || !response.body)
				throw new Error("Source response is not a complete success");
			let snapshot!: { sha256: string; bytes: number };
			await writeFileAtomically(destination, async (temporaryPath) => {
				snapshot = await writeHashedStream(
					Readable.fromWeb(
						response.body as Parameters<typeof Readable.fromWeb>[0],
					),
					temporaryPath,
				);
				const length = response.headers.get("content-length");
				if (
					snapshot.bytes === 0 ||
					(length !== null &&
						(!/^[0-9]+$/.test(length) || snapshot.bytes !== Number(length)))
				)
					throw new Error("Source length mismatch");
			});
			return { headers: response.headers, ...snapshot };
		} catch {
			// Upstream errors can contain credentials or signed URLs; do not attach them.
			if (attempt === attempts)
				throw new Error(
					`Unable to retrieve source after ${attempts} attempts: ${redactUrl(url)}`,
				);
			await setTimeout(1000 * 2 ** (attempt - 1));
		}
	}
}
