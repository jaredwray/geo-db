import {
	type Comparison,
	comparisonSchema,
	type ReleaseIndex,
} from "@geo-db/contracts";
import { fetchBytes, HttpError, parseJson } from "../http.js";
import { cacheable, type PageCache } from "./release-list.js";

/** The release build can omit a comparison. Then a page shows the one of an earlier release. */
const maximumReleases = 5;
const savedSeconds = 60 * 60;

/** Return null if the current release and the releases before it have no comparison. */
export async function loadComparison(
	origin: string,
	list: ReleaseIndex,
	siteUrl: URL,
	cache: PageCache,
): Promise<Comparison | null> {
	const key = new URL(`/.comparison/${list.currentReleaseId}`, siteUrl).href;
	const saved = await cache.match(key);
	if (saved) return comparisonSchema.nullable().parse(await saved.json());
	const current = list.releases.findIndex(
		(release) => release.releaseId === list.currentReleaseId,
	);
	let comparison: Comparison | null = null;
	for (const { releaseId } of list.releases.slice(
		current,
		current + maximumReleases,
	)) {
		try {
			comparison = comparisonSchema.parse(
				parseJson(
					await fetchBytes(
						new URL(`releases/${releaseId}/comparison.json`, origin),
						1024 * 1024,
						"The comparison",
						2000,
					),
				),
			);
			break;
		} catch (error) {
			if (!(error instanceof HttpError && error.status === 404)) throw error;
		}
	}
	// The build saves a comparison before it publishes the release. Thus this result does not change.
	await cache.put(key, cacheable(JSON.stringify(comparison), savedSeconds));
	return comparison;
}
