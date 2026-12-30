import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { Readable } from "node:stream";
import { r2ReleaseManifestSchema } from "@geo-db/contracts";
import {
	assertEqual,
	type DownloadLimits,
	type ReleaseReader,
} from "./bundle.js";
import { fetchRelease } from "./download.js";
import { hash, readRecord } from "./records.js";

/** Verify staged objects without probing (and negatively caching) an absent manifest. */
export function withManifest(
	reader: ReleaseReader,
	manifest: string,
): ReleaseReader {
	const parsed = r2ReleaseManifestSchema.parse(JSON.parse(manifest));
	const key = `releases/${parsed.releaseId}/manifest.json`;
	return {
		get: async (name) =>
			name === key
				? { body: Readable.from([manifest]), etag: "staged-manifest" }
				: reader.get(name),
	};
}

export async function verifyCopy(
	reader: ReleaseReader,
	manifest: string,
	parent: string,
	limits: DownloadLimits,
) {
	const parsed = r2ReleaseManifestSchema.parse(JSON.parse(manifest));
	const directory = mkdtempSync(join(parent, ".verify-"));
	try {
		const { path: _path, ...bundle } = await fetchRelease(reader, {
			pin: { releaseId: parsed.releaseId, manifestSha256: hash(manifest) },
			outputDirectory: directory,
			limits,
		});
		return bundle;
	} finally {
		rmSync(directory, { recursive: true, force: true });
	}
}

export async function verifyRemote(
	api: ReleaseReader,
	publicReader: ReleaseReader,
	manifest: string,
	parent: string,
	limits: DownloadLimits,
	allowUnsealed: boolean,
) {
	const parsed = r2ReleaseManifestSchema.parse(JSON.parse(manifest));
	const current = await readRecord(
		api,
		`releases/${parsed.releaseId}/manifest.json`,
	);
	if (current !== null)
		assertEqual(hash(current.text), hash(manifest), "immutable manifest");
	else if (!allowUnsealed) throw new Error("Published manifest is missing");
	const bundle = await verifyCopy(
		current === null ? withManifest(api, manifest) : api,
		manifest,
		parent,
		limits,
	);
	await verifyCopy(
		current === null ? withManifest(publicReader, manifest) : publicReader,
		manifest,
		parent,
		limits,
	);
	return bundle;
}
