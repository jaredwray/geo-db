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
// One degree of latitude is 111.19 km. The smaller value makes the search area slightly larger.
const KM_PER_DEGREE = 111;

/** The bucket holds one degree of latitude and longitude. Longitude continues across 180 degrees. */
function bucketKey(lat: number, lng: number): string {
	return `${Math.floor(lat)}:${(((Math.floor(lng) + 180) % 360) + 360) % 360}`;
}

/** Return how many longitude buckets the threshold can cross. A degree is shorter near a pole. */
function longitudeSpan(lat: number, thresholdDegrees: number): number {
	const farthest = Math.abs(lat) + thresholdDegrees;
	if (farthest >= 90) return 180;
	const width = Math.cos((farthest * Math.PI) / 180);
	return Math.min(180, Math.ceil(thresholdDegrees / width));
}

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

		const key = bucketKey(row.lat, row.lng);
		let bucket = buckets.get(key);
		if (!bucket) {
			bucket = [];
			buckets.set(key, bucket);
		}

		bucket.push({
			postalCode: row.postalCode,
			lat: row.lat,
			lng: row.lng,
		});
	}

	const cache = new Map<string, string>();
	const thresholdDegrees = thresholdKm / KM_PER_DEGREE;
	const latSpan = Math.ceil(thresholdDegrees);

	return {
		resolve(country: string, lat: number, lng: number): string {
			if (!country || (lat === 0 && lng === 0)) {
				return "";
			}

			// Do not round the coordinates. A nearby location can have a different result.
			const cacheKey = `${country}|${lat}:${lng}`;
			const cached = cache.get(cacheKey);
			if (cached !== undefined) {
				return cached;
			}

			const buckets = countryBuckets.get(country);
			if (!buckets) {
				cache.set(cacheKey, "");
				return "";
			}

			const lngSpan = longitudeSpan(lat, thresholdDegrees);
			let bestCode = "";
			let bestDist = thresholdKm;

			for (let dLat = -latSpan; dLat <= latSpan; dLat++) {
				for (let dLng = -lngSpan; dLng <= lngSpan; dLng++) {
					const bucket = buckets.get(bucketKey(lat + dLat, lng + dLng));
					if (!bucket) {
						continue;
					}

					for (const entry of bucket) {
						// The latitude alone can show that an entry is too far. Some buckets have
						// more than 100,000 entries, thus do not calculate each full distance.
						if (Math.abs(entry.lat - lat) * KM_PER_DEGREE >= bestDist) continue;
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
