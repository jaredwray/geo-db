import type Database from "better-sqlite3";
import { haversineDistance } from "../geo/distance.js";

export interface PostalCodeResolver {
	resolve(country: string, lat: number, lng: number): string;
}

interface PostalEntry {
	postalCode: string;
	lat: number;
	lng: number;
}

const DEFAULT_THRESHOLD_KM = 50;

export function createPostalCodeResolver(
	db: Database.Database,
	thresholdKm = DEFAULT_THRESHOLD_KM,
): PostalCodeResolver {
	// Load all postal codes grouped by country, bucketed by rounded lat/lng
	const countryBuckets = new Map<string, Map<string, PostalEntry[]>>();

	const rows = db
		.prepare(
			"SELECT countryCode, postalCode, lat, lng FROM geonames_postal_codes",
		)
		.all() as Array<{
		countryCode: string;
		postalCode: string;
		lat: number;
		lng: number;
	}>;

	for (const row of rows) {
		let buckets = countryBuckets.get(row.countryCode);
		if (!buckets) {
			buckets = new Map();
			countryBuckets.set(row.countryCode, buckets);
		}

		const bucketKey = `${Math.floor(row.lat)}:${Math.floor(row.lng)}`;
		let bucket = buckets.get(bucketKey);
		if (!bucket) {
			bucket = [];
			buckets.set(bucketKey, bucket);
		}

		bucket.push({
			postalCode: row.postalCode,
			lat: row.lat,
			lng: row.lng,
		});
	}

	const cache = new Map<string, string>();

	return {
		resolve(country: string, lat: number, lng: number): string {
			if (!country || (lat === 0 && lng === 0)) {
				return "";
			}

			const cacheKey = `${country}|${Math.round(lat * 100)}:${Math.round(lng * 100)}`;
			const cached = cache.get(cacheKey);
			if (cached !== undefined) {
				return cached;
			}

			const buckets = countryBuckets.get(country);
			if (!buckets) {
				cache.set(cacheKey, "");
				return "";
			}

			// Search the bucket containing the target and all 8 surrounding buckets
			const baseLat = Math.floor(lat);
			const baseLng = Math.floor(lng);
			let bestCode = "";
			let bestDist = thresholdKm;

			for (let dLat = -1; dLat <= 1; dLat++) {
				for (let dLng = -1; dLng <= 1; dLng++) {
					const bKey = `${baseLat + dLat}:${baseLng + dLng}`;
					const bucket = buckets.get(bKey);
					if (!bucket) {
						continue;
					}

					for (const entry of bucket) {
						const dist = haversineDistance(lat, lng, entry.lat, entry.lng);
						if (dist < bestDist) {
							bestDist = dist;
							bestCode = entry.postalCode;
						}
					}
				}
			}

			cache.set(cacheKey, bestCode);
			return bestCode;
		},
	};
}
