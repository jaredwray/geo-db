import { type ReleaseIndex, releaseIndexSchema } from "@geo-db/contracts";
import { fetchBytes, HttpError, parseJson } from "../http.js";

/** The part of the Cloudflare cache that the Worker uses. */
export type PageCache = Pick<Cache, "match" | "put">;

const freshSeconds = 300;
const retrySeconds = 60;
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
 * Read `index.json`, at most one time in five minutes for each Cloudflare location.
 * If the read fails, use the last good copy. Return null before the first release.
 */
export async function loadReleaseList(
	origin: string,
	siteUrl: URL,
	cache: PageCache,
): Promise<ReleaseIndex | null> {
	// The two sites can have different code, thus each hostname has its own copies.
	const fresh = new URL("/.release-list/fresh", siteUrl).href;
	const saved = new URL("/.release-list/saved", siteUrl).href;
	const read = async (key: string) => {
		const copy = await cache.match(key);
		return copy && releaseIndexSchema.parse(await copy.json());
	};
	const recent = await read(fresh);
	if (recent) return recent;
	try {
		const index = parseIndex(
			await fetchBytes(
				new URL("index.json", origin),
				5 * 1024 * 1024,
				"The release list",
				5000,
			),
			origin,
		);
		const body = JSON.stringify(index);
		await cache.put(saved, cacheable(body, savedSeconds));
		await cache.put(fresh, cacheable(body, freshSeconds));
		return index;
	} catch (error) {
		const last = await read(saved);
		if (last) {
			console.error(error);
			await cache.put(fresh, cacheable(JSON.stringify(last), retrySeconds));
			return last;
		}
		if (error instanceof HttpError && error.status === 404) return null;
		throw error;
	}
}
