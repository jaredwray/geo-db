import type Database from "better-sqlite3";
import { haversineDistance } from "../geo/distance.js";
import { normalizePlaceName } from "../geo/name.js";

export interface GeonameIdResolver {
	/**
	 * The ID of the one GeoNames place a row's country, region, city, and coordinates
	 * agree on, or 0 when no place is consistent with all of them.
	 */
	resolve(
		country: string,
		region: string,
		city: string,
		lat: number,
		lng: number,
	): number;
}

/**
 * DB-IP city coordinates and GeoNames place coordinates both mark the place itself,
 * so a matching place lies within a few kilometres; this bound only has to separate
 * places that share a name.
 */
export const DEFAULT_MAX_DISTANCE_KM = 50;

interface PlaceCandidate {
	geonameId: number;
	admin1Code: string;
	lat: number;
	lng: number;
	population: number;
}

/** The admin1 codes a region name is a primary name of, and those it is only an alternate name of. */
interface Admin1Names {
	preferred: Set<string>;
	alternate: Set<string>;
}

export function createGeonameIdResolver(
	db: Database.Database,
	maxDistanceKm = DEFAULT_MAX_DISTANCE_KM,
	zeroCoordinatesAreKnown = false,
): GeonameIdResolver {
	const admin1Names = loadAdmin1Names(db);
	const candidatesStmt = db.prepare(
		`SELECT geonameId, admin1Code, lat, lng, population FROM geonames_places WHERE countryCode = ? AND nameKey = ?
		 UNION SELECT geonameId, admin1Code, lat, lng, population FROM geonames_places WHERE countryCode = ? AND asciiNameKey = ?`,
	);
	const cache = new Map<string, number>();

	function lookup(
		country: string,
		region: string,
		city: string,
		lat: number,
		lng: number,
	): number {
		const cityKey = normalizePlaceName(city);
		let candidates = candidatesStmt.all(
			country,
			cityKey,
			country,
			cityKey,
		) as PlaceCandidate[];

		// A region that names one of the country's first-order divisions must be the
		// place's division; an unknown or ambiguous region name constrains nothing.
		const admin1Code = admin1ForRegion(admin1Names, country, region);
		if (admin1Code !== undefined) {
			candidates = candidates.filter(
				(candidate) => candidate.admin1Code === admin1Code,
			);
		}

		const consistent = candidates
			.map((candidate) => ({
				candidate,
				distance: haversineDistance(lat, lng, candidate.lat, candidate.lng),
			}))
			.filter((entry) => entry.distance <= maxDistanceKm)
			.sort(
				(a, b) =>
					a.distance - b.distance ||
					b.candidate.population - a.candidate.population ||
					a.candidate.geonameId - b.candidate.geonameId,
			);

		return consistent[0]?.candidate.geonameId ?? 0;
	}

	return {
		resolve(country, region, city, lat, lng): number {
			// Legacy callers use (0, 0) for missing values; explicit-null builds can opt out.
			if (
				!country ||
				!city ||
				(!zeroCoordinatesAreKnown && lat === 0 && lng === 0)
			) {
				return 0;
			}

			const cacheKey = `${country}|${region}|${city}|${lat}|${lng}`;
			const cached = cache.get(cacheKey);
			if (cached !== undefined) {
				return cached;
			}

			const geonameId = lookup(country, region, city, lat, lng);
			cache.set(cacheKey, geonameId);
			return geonameId;
		},
	};
}

function loadAdmin1Names(db: Database.Database): Map<string, Admin1Names> {
	const names = new Map<string, Admin1Names>();
	const rows = db
		.prepare(
			"SELECT countryCode, nameKey, admin1Code, preferred FROM geonames_admin1",
		)
		.all() as {
		countryCode: string;
		nameKey: string;
		admin1Code: string;
		preferred: number;
	}[];
	for (const row of rows) {
		const key = `${row.countryCode}|${row.nameKey}`;
		let entry = names.get(key);
		if (!entry) {
			entry = { preferred: new Set(), alternate: new Set() };
			names.set(key, entry);
		}
		(row.preferred ? entry.preferred : entry.alternate).add(row.admin1Code);
	}
	return names;
}

/**
 * The admin1 code a region name identifies: the one division it is a primary name
 * of, else the one division it is an alternate name of. A blank or unknown name,
 * or one shared by several divisions, identifies nothing.
 */
function admin1ForRegion(
	admin1Names: Map<string, Admin1Names>,
	country: string,
	region: string,
): string | undefined {
	const regionKey = normalizePlaceName(region);
	const entry = regionKey
		? admin1Names.get(`${country}|${regionKey}`)
		: undefined;
	if (!entry) {
		return undefined;
	}
	const codes = entry.preferred.size > 0 ? entry.preferred : entry.alternate;
	return codes.size === 1 ? [...codes][0] : undefined;
}
