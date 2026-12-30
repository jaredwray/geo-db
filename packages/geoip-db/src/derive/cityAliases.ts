import type Database from "better-sqlite3";
import { normalizeString } from "../validate/compare.js";

export interface CityAliasResolver {
	resolve(geonameId: number, city: string): string[];
}

export function createCityAliasResolver(
	db: Database.Database,
): CityAliasResolver {
	// Preload all alternate names into memory — one query instead of N
	const rawMap = new Map<number, string[]>();
	const rows = db
		.prepare("SELECT geonameId, alternateName FROM geonames_alternate_names")
		.all() as { geonameId: number; alternateName: string }[];
	for (const row of rows) {
		let list = rawMap.get(row.geonameId);
		if (!list) {
			list = [];
			rawMap.set(row.geonameId, list);
		}

		list.push(row.alternateName);
	}

	// Cache deduped results per (geonameId, city) pair
	const cache = new Map<string, string[]>();

	return {
		resolve(geonameId: number, city: string): string[] {
			if (!geonameId) {
				return [];
			}

			const cacheKey = `${geonameId}|${city}`;
			const cached = cache.get(cacheKey);
			if (cached !== undefined) {
				return cached;
			}

			const names = rawMap.get(geonameId);
			if (!names) {
				cache.set(cacheKey, []);
				return [];
			}

			const normalizedCity = normalizeString(city);
			const seen = new Set<string>();
			if (normalizedCity) {
				seen.add(normalizedCity);
			}

			const aliases: string[] = [];
			for (const name of names) {
				const norm = normalizeString(name);
				if (norm && !seen.has(norm)) {
					seen.add(norm);
					aliases.push(name);
				}
			}

			cache.set(cacheKey, aliases);
			return aliases;
		},
	};
}
