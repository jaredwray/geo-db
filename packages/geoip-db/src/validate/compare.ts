export type FieldResultStatus =
	| "match"
	| "mismatch"
	| "customOnly"
	| "maxmindOnly"
	| "bothMissing";

export interface FieldResult {
	field: string;
	status: FieldResultStatus;
	customValue: string | number | undefined;
	maxmindValue: string | number | undefined;
	detail?: string;
}

export interface LookupResult {
	country: string;
	region: string;
	city: string;
	cityAliases?: string[];
	postalCode: string;
	lat: number;
	lng: number;
	timezone: string;
	geonameId: number;
	asn?: number;
	asnOrg?: string;
	asnCountry?: string;
	networkType?: string;
	locationConfidence?: string;
}

export interface ComparisonResult {
	ip: string;
	version: 4 | 6;
	label: string;
	foundInCustom: boolean;
	foundInMaxmind: boolean;
	foundInIp2: boolean;
	customResult?: LookupResult;
	maxmindResult?: LookupResult;
	ip2Result?: LookupResult;
	fields: FieldResult[];
	context?: {
		asn?: number;
		asnOrg?: string;
		networkType?: string;
		locationConfidence?: string;
	};
}

function isEmpty(value: string | number | undefined): boolean {
	if (value === undefined || value === null) {
		return true;
	}

	if (typeof value === "string") {
		return value.trim() === "";
	}

	return value === 0;
}

function classifyField(
	field: string,
	customValue: string | number | undefined,
	maxmindValue: string | number | undefined,
	isMatch: boolean,
): FieldResult {
	const customEmpty = isEmpty(customValue);
	const maxmindEmpty = isEmpty(maxmindValue);

	if (customEmpty && maxmindEmpty) {
		return { field, status: "bothMissing", customValue, maxmindValue };
	}

	if (customEmpty) {
		return { field, status: "maxmindOnly", customValue, maxmindValue };
	}

	if (maxmindEmpty) {
		return { field, status: "customOnly", customValue, maxmindValue };
	}

	return {
		field,
		status: isMatch ? "match" : "mismatch",
		customValue,
		maxmindValue,
	};
}

export function normalizeString(s: string): string {
	return s
		.normalize("NFD")
		.replace(/[\u0300-\u036f]/g, "")
		.trim()
		.toLowerCase();
}

export function compareExact(
	field: string,
	customValue: string | undefined,
	maxmindValue: string | undefined,
): FieldResult {
	const isMatch =
		!isEmpty(customValue) &&
		!isEmpty(maxmindValue) &&
		(customValue as string).trim().toLowerCase() ===
			(maxmindValue as string).trim().toLowerCase();
	return classifyField(field, customValue, maxmindValue, isMatch);
}

export function compareCity(
	customValue: string | undefined,
	maxmindValue: string | undefined,
	customAliases?: string[],
): FieldResult {
	let isMatch =
		!isEmpty(customValue) &&
		!isEmpty(maxmindValue) &&
		normalizeString(customValue as string) ===
			normalizeString(maxmindValue as string);

	if (
		!isMatch &&
		!isEmpty(maxmindValue) &&
		customAliases &&
		customAliases.length > 0
	) {
		const normalizedMaxmind = normalizeString(maxmindValue as string);
		isMatch = customAliases.some(
			(alias) => normalizeString(alias) === normalizedMaxmind,
		);
	}

	return classifyField("city", customValue, maxmindValue, isMatch);
}

import { haversineDistance } from "../geo/distance.js";

export { haversineDistance };

export function compareCoordinates(
	customLat: number,
	customLng: number,
	maxmindLat: number,
	maxmindLng: number,
	thresholdKm: number,
): FieldResult {
	const customEmpty = customLat === 0 && customLng === 0;
	const maxmindEmpty = maxmindLat === 0 && maxmindLng === 0;

	if (customEmpty && maxmindEmpty) {
		return {
			field: "lat/lng",
			status: "bothMissing",
			customValue: undefined,
			maxmindValue: undefined,
		};
	}

	if (customEmpty) {
		return {
			field: "lat/lng",
			status: "maxmindOnly",
			customValue: undefined,
			maxmindValue: `${maxmindLat},${maxmindLng}`,
		};
	}

	if (maxmindEmpty) {
		return {
			field: "lat/lng",
			status: "customOnly",
			customValue: `${customLat},${customLng}`,
			maxmindValue: undefined,
		};
	}

	const distance = haversineDistance(
		customLat,
		customLng,
		maxmindLat,
		maxmindLng,
	);
	const isMatch = distance <= thresholdKm;
	return {
		field: "lat/lng",
		status: isMatch ? "match" : "mismatch",
		customValue: `${customLat},${customLng}`,
		maxmindValue: `${maxmindLat},${maxmindLng}`,
		detail: `distance: ${distance.toFixed(1)}km`,
	};
}

export function compareNumeric(
	field: string,
	customValue: number | undefined,
	maxmindValue: number | undefined,
): FieldResult {
	const isMatch =
		!isEmpty(customValue) &&
		!isEmpty(maxmindValue) &&
		customValue === maxmindValue;
	return classifyField(field, customValue, maxmindValue, isMatch);
}

export function compareRecords(
	custom: LookupResult | undefined,
	maxmind: LookupResult | undefined,
	ip2: LookupResult | undefined,
	ip: string,
	version: 4 | 6,
	label: string,
	distanceThresholdKm = 50,
): ComparisonResult {
	const foundInCustom = custom !== undefined;
	const foundInMaxmind = maxmind !== undefined;
	const foundInIp2 = ip2 !== undefined;

	const fields: FieldResult[] = [
		compareExact("country", custom?.country, maxmind?.country),
		compareExact("region", custom?.region, maxmind?.region),
		compareCity(custom?.city, maxmind?.city, custom?.cityAliases),
		compareExact("postalCode", custom?.postalCode, maxmind?.postalCode),
		compareCoordinates(
			custom?.lat ?? 0,
			custom?.lng ?? 0,
			maxmind?.lat ?? 0,
			maxmind?.lng ?? 0,
			distanceThresholdKm,
		),
		compareExact("timezone", custom?.timezone, maxmind?.timezone),
		compareNumeric("geonameId", custom?.geonameId, maxmind?.geonameId),
	];

	const context = custom?.asn
		? {
				asn: custom.asn,
				asnOrg: custom.asnOrg,
				networkType: custom.networkType,
				locationConfidence: custom.locationConfidence,
			}
		: undefined;

	return {
		ip,
		version,
		label,
		foundInCustom,
		foundInMaxmind,
		foundInIp2,
		customResult: custom,
		maxmindResult: maxmind,
		ip2Result: ip2,
		fields,
		context,
	};
}

export interface GroundTruth {
	country?: string;
	region?: string;
	city?: string;
}

export interface GroundTruthMatch {
	country: boolean;
	region: boolean;
	city: boolean;
	hasCountry: boolean;
	hasRegion: boolean;
	hasCity: boolean;
}

function matchString(
	actual: string | undefined,
	expected: string | undefined,
): boolean {
	if (!actual || !expected) {
		return false;
	}

	return normalizeString(actual) === normalizeString(expected);
}

export function compareAgainstTruth(
	result: LookupResult | undefined,
	truth: GroundTruth,
): GroundTruthMatch {
	const hasCountry = !!truth.country;
	const hasRegion = !!truth.region;
	const hasCity = !!truth.city;

	if (!result) {
		return {
			country: false,
			region: false,
			city: false,
			hasCountry,
			hasRegion,
			hasCity,
		};
	}

	let cityMatch = false;
	if (hasCity) {
		cityMatch = matchString(result.city, truth.city);
		if (!cityMatch && result.cityAliases && result.cityAliases.length > 0) {
			const normalizedExpected = normalizeString(truth.city as string);
			cityMatch = result.cityAliases.some(
				(alias) => normalizeString(alias) === normalizedExpected,
			);
		}
	}

	return {
		country: hasCountry ? matchString(result.country, truth.country) : false,
		region: hasRegion ? matchString(result.region, truth.region) : false,
		city: cityMatch,
		hasCountry,
		hasRegion,
		hasCity,
	};
}
