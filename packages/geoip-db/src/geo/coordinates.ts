export interface Coordinates {
	lat: number;
	lng: number;
}

export type ParsedCoordinates =
	| ({ status: "known" } & Coordinates)
	| { status: "blank" }
	| { status: "invalid" };

/** Decimal degrees as the sources print them: an optional sign and digits on both sides of any decimal point. */
const DECIMAL_DEGREES = /^[-+]?\d+(?:\.\d+)?$/;

/**
 * A blank pair means the location is unknown. Anything else must be two decimal
 * degrees within bounds; a lone value, text, or an out-of-range number is malformed
 * and must never be coerced to a real place.
 */
export function parseCoordinates(
	latText: string | undefined,
	lngText: string | undefined,
): ParsedCoordinates {
	const latField = (latText ?? "").trim();
	const lngField = (lngText ?? "").trim();
	if (latField === "" && lngField === "") {
		return { status: "blank" };
	}
	if (!DECIMAL_DEGREES.test(latField) || !DECIMAL_DEGREES.test(lngField)) {
		return { status: "invalid" };
	}
	const lat = Number(latField);
	const lng = Number(lngField);
	if (lat < -90 || lat > 90 || lng < -180 || lng > 180) {
		return { status: "invalid" };
	}
	return {
		status: "known",
		lat: withoutNegativeZero(lat),
		lng: withoutNegativeZero(lng),
	};
}

function withoutNegativeZero(value: number): number {
	return value === 0 ? 0 : value;
}
