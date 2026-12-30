import {
	compareReleaseOrder,
	type IndexedRelease,
	type LatestRelease,
	r2ReleaseManifestSchema,
	releaseIndexSchema,
	releaseReportSchema,
} from "@geo-db/contracts";
import { assertEqual } from "./bundle.js";
import {
	encode,
	hash,
	type RecordStore,
	readLatest,
	readRecord,
	samePointer,
	writeExact,
} from "./records.js";

async function describeRelease(
	api: RecordStore,
	pointer: LatestRelease,
): Promise<IndexedRelease> {
	const read = async (key: string, sha256: string) => {
		const record = await readRecord(api, key);
		assertEqual(record && hash(record.text), sha256, `indexed ${key}`);
		return JSON.parse((record as { text: string }).text);
	};
	const manifest = r2ReleaseManifestSchema.parse(
		await read(pointer.manifestKey, pointer.manifestSha256),
	);
	const { artifact } = manifest.verification;
	const report = releaseReportSchema.parse(
		await read(artifact.objectKey, artifact.sha256),
	);
	const file = ({
		url,
		bytes,
		sha256,
	}: IndexedRelease["files"]["cityMmdb"]) => ({
		url,
		bytes,
		sha256,
	});
	const { cityMmdb, asnMmdb, sqliteGzip } = manifest.artifacts;
	return {
		releaseId: manifest.releaseId,
		order: manifest.order,
		assessedAt: report.createdAt,
		publishedAt: pointer.publishedAt,
		accuracyStatus: report.accuracyStatus,
		manifestUrl: new URL("manifest.json", cityMmdb.url).href,
		manifestSha256: pointer.manifestSha256,
		files: {
			cityMmdb: file(cityMmdb),
			asnMmdb: file(asnMmdb),
			sqliteGzip: file(sqliteGzip),
		},
	};
}

/**
 * Write the public release list after `latest.json` selects a release. `base` is the
 * release before it. An interrupted publisher can leave `base` out of the list.
 */
export async function updateReleaseIndex(
	api: RecordStore,
	pointer: LatestRelease,
	base: LatestRelease | null,
) {
	for (let attempt = 1; ; attempt++) {
		const saved = await readRecord(api, "index.json");
		// The publisher of a later pointer writes the list for that pointer.
		if (!samePointer((await readLatest(api))?.value, pointer)) return;
		const releases =
			saved === null
				? []
				: releaseIndexSchema.parse(JSON.parse(saved.text)).releases;
		for (const entry of [base, pointer])
			if (
				entry !== null &&
				!releases.some((release) => release.releaseId === entry.releaseId)
			)
				releases.push(await describeRelease(api, entry));
		releases.sort((a, b) => compareReleaseOrder(b.order, a.order));
		const index = releaseIndexSchema.parse({
			schemaVersion: "1",
			kind: "geo-db-release-index",
			updatedAt: pointer.publishedAt,
			currentReleaseId: pointer.releaseId,
			releases,
		});
		try {
			await writeExact(
				api,
				"index.json",
				encode(index),
				saved === null ? "absent" : { etag: saved.etag },
			);
			return;
		} catch (error) {
			// A different publisher can write the list between the read and the write.
			if (attempt === 3) throw error;
		}
	}
}
