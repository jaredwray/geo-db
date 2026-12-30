import { createReadStream, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { createGunzip } from "node:zlib";
import { z } from "zod";
import { openReleaseMMDB } from "../export/verify.js";
import { writeHashedStream } from "../hashed-stream.js";
import { openQualityDatabase } from "../validate/quality/database.js";
import {
	assertEqual,
	downloadLimitsSchema,
	downloadObject,
	type ReleaseReader,
	readReleaseBundle,
	releasePinSchema,
} from "./bundle.js";

export const fetchReleaseOptionsSchema = z.strictObject({
	pin: releasePinSchema,
	outputDirectory: z.string().min(1),
	limits: downloadLimitsSchema,
});

/** The output parent and its ancestors must be trusted. Install with no replacement. */
export async function fetchRelease(store: ReleaseReader, input: unknown) {
	const options = fetchReleaseOptionsSchema.parse(input);
	const parent = resolve(options.outputDirectory);
	const directory = mkdtempSync(join(parent, ".fetch-"));
	let installed = false;
	try {
		const bundle = await readReleaseBundle(
			store,
			options.pin,
			directory,
			options.limits.metadataBytes,
		);
		const { manifest } = bundle;
		for (const [name, artifact] of Object.entries(manifest.artifacts))
			await downloadObject(
				store,
				artifact.objectKey,
				join(directory, name),
				artifact,
				options.limits.artifactBytes,
			);
		const sqlitePath = join(directory, "canonical.sqlite");
		const sqlite = await writeHashedStream(
			createReadStream(join(directory, "sqliteGzip")),
			sqlitePath,
			options.limits.sqliteBytes,
			[createGunzip()],
		);
		assertEqual(sqlite.sha256, manifest.candidateSha256, "decompressed SQLite");
		const db = openQualityDatabase(sqlitePath);
		try {
			assertEqual(db.releaseId, manifest.releaseId, "SQLite release ID");
		} finally {
			db.close();
		}
		for (const [kind, name] of [
			["city", "cityMmdb"],
			["asn", "asnMmdb"],
		] as const)
			await openReleaseMMDB(
				kind,
				join(directory, name),
				manifest.releaseId,
				Math.floor(Date.parse(manifest.order.createdAt) / 1000),
			);
		const path = join(
			parent,
			`${options.pin.releaseId}.${options.pin.manifestSha256}`,
		);
		// A symlink is atomic and fails on EEXIST, including a dangling destination.
		// Retain its private target only after the complete bundle passes verification.
		symlinkSync(basename(directory), path, "dir");
		installed = true;
		return { path, ...bundle };
	} finally {
		if (!installed) rmSync(directory, { recursive: true, force: true });
	}
}
