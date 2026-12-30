import { type ReleaseIndex, releaseIndexSchema } from "@geo-db/contracts";
import { fetchBytes, HttpError, parseJson } from "../http.js";

/** The part of the Cloudflare cache that the Worker uses. */
export type PageCache = Pick<Cache, "match" | "put">;

const savedSeconds = 7 * 24 * 60 * 60;

export const cacheable = (body: string, seconds: number) =>
	new Response(body, { headers: { "cache-control": `max-age=${seconds}` } });

function parseIndex(body: Buffer, origin: string): ReleaseIndex {
	const index = releaseIndexSchema.parse(parseJson(body));
	// The list never selects another server.
	for (const release of index.releases)
		for (const url of [
			release.manifestUrl,
			...Object.values(release.files).map((file) => file.url),
		])
			if (!url.startsWith(`${origin}releases/${release.releaseId}/`))
				throw new Error("The release list has a file from another location");
	return index;
}

/**
 * Read `index.json` for each page, thus a new release appears immediately.
 * If the read fails, use the last good copy. Return null before the first release.
 */
export async function loadReleaseList(
	origin: string,
	siteUrl: URL,
	cache: PageCache,
	waitUntil: (work: Promise<unknown>) => void,
): Promise<ReleaseIndex | null> {
	// The two sites can have different code, thus each hostname has its own copy.
	const key = new URL("/.release-list", siteUrl).href;
	try {
		const index = parseIndex(
			await fetchBytes(
				new URL("index.json", origin),
				5 * 1024 * 1024,
				"The release list",
				2000,
			),
			origin,
		);
		// The page does not wait for the copy.
		waitUntil(cache.put(key, cacheable(JSON.stringify(index), savedSeconds)));
		return index;
	} catch (error) {
		const saved = await cache.match(key);
		if (saved) {
			console.error(error);
			return releaseIndexSchema.parse(await saved.json());
		}
		if (error instanceof HttpError && error.status === 404) return null;
		throw error;
	}
}
