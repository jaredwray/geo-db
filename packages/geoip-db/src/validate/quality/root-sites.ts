import { readFileSync } from "node:fs";
import { z } from "zod";
import { distance } from "./statistics.js";

const sites = z
	.object({
		sites: z.record(
			z.string().regex(/^[A-Z]{3}$/),
			z.tuple([z.number(), z.number()]),
		),
	})
	.parse(
		JSON.parse(
			readFileSync(
				new URL("../../../config/root-sites-v1.json", import.meta.url),
				"utf8",
			),
		),
	).sites;

/** E-root and F-root put the airport code of the site in their server name. */
const serverNames = [
	/^([a-z]{3})\.cf\.f\.root-servers\.org$/i,
	/^([a-z]{3})\d+[a-z]\.f\.root-servers\.org$/i,
	/^[a-z]\d+\.([a-z]{3})\d*\.eroot$/i,
];

export function rootSite(
	serverName: string,
): { lat: number; lng: number } | null {
	for (const pattern of serverNames) {
		const code = pattern.exec(serverName)?.[1].toUpperCase();
		if (code !== undefined && Object.hasOwn(sites, code)) {
			const [lat, lng] = sites[code];
			return { lat, lng };
		}
	}
	return null;
}

const lightKmPerMs = 299.792458;
/** An airport code names a city. The site can be some distance from the airport. */
const siteToleranceKm = 100;

/**
 * Give the distance by which a location is impossible, or zero.
 * Light in fiber has two thirds of its speed in space. A satellite network can also use links in space.
 */
export function impossibleKm(
	location: { lat: number; lng: number },
	site: { lat: number; lng: number },
	roundTripMs: number,
	inSpace: boolean,
): number {
	const speed = lightKmPerMs * (inSpace ? 1 : 2 / 3);
	const reachable = (roundTripMs / 2) * speed + siteToleranceKm;
	return Math.max(0, distance(location, site) - reachable);
}
