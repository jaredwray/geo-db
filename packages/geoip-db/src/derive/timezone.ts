import { find } from "geo-tz";

export function lookupTimezone(lat: number, lng: number): string {
	if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
		return "";
	}

	if (lat < -90 || lat > 90 || lng < -180 || lng > 180) {
		return "";
	}

	const results = find(lat, lng);
	return results[0] ?? "";
}
