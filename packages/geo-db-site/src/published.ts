import {
	HttpReleaseReader,
	releasePinSchema,
} from "@geo-db/geoip-db/reporting";
import { z } from "zod";
import { sha256 } from "./files.js";
import { fetchBytes, parseJson } from "./http.js";

/** A bound for thousands of releases, not an expected size. */
const limit = 8 * 1024 ** 2;
const snapshotSchema = z.object({
	schemaVersion: z.literal("1"),
	files: z.array(z.object({ path: z.string(), sha256: z.string() })),
});
const releasesSchema = z.object({
	schemaVersion: z.literal("1"),
	kind: z.literal("geo-db-site-discovery"),
	releases: z.array(z.object(releasePinSchema.shape)),
});

/**
 * Read what a deployed snapshot of the site published: the release pins its
 * `releases.json` lists, and the paths of the pages its `snapshot.json`
 * inventories. Both files must come from the same snapshot. Like discovery,
 * this trusts the operator's HTTPS URL and never selects another server.
 */
export async function readPublishedSite(site: string) {
	new HttpReleaseReader(site);
	const snapshot = snapshotSchema.parse(
		parseJson(
			await fetchBytes(
				new URL("snapshot.json", site),
				limit,
				"Published snapshot.json",
			),
		),
	);
	const releases = await fetchBytes(
		new URL("releases.json", site),
		limit,
		"Published releases.json",
	);
	if (
		snapshot.files.find((file) => file.path === "releases.json")?.sha256 !==
		sha256(releases)
	)
		throw new Error(
			"The published releases.json is not the one its snapshot.json lists; build again once the deployment is complete",
		);
	return {
		releases: releasesSchema.parse(parseJson(releases)).releases,
		pages: snapshot.files
			.map((file) => file.path)
			.filter((path) => path.endsWith(".html")),
	};
}
export type PublishedSite = Awaited<ReturnType<typeof readPublishedSite>>;
