export type ParsedCountryCode =
	| { status: "known"; code: string }
	| { status: "blank" }
	| { status: "invalid" };

/** ISO 3166-1 alpha-2 as the sources print it: exactly two uppercase ASCII letters. */
const ALPHA_2 = /^[A-Z]{2}$/;

/** What the sources write when they have no country: an empty field, IPtoASN's `None`, or the user-assigned `ZZ`. */
const UNKNOWN_MARKERS = new Set(["", "NONE", "ZZ"]);
const PUBLIC_NON_COUNTRIES = new Set([
	"ZZ",
	"AP",
	"EU",
	"EZ",
	"UN",
	"QO",
	"XA",
	"XB",
]);
const countryNames = new Intl.DisplayNames(["en"], {
	type: "region",
	fallback: "none",
});
const publicNames = new Map<string, string | null>();

/** Cache at most the 676 uppercase alpha-2 codes, including unsupported results. */
export function publicCountryName(value: string): string | null {
	if (!ALPHA_2.test(value) || PUBLIC_NON_COUNTRIES.has(value)) return null;
	let name = publicNames.get(value);
	if (name === undefined) {
		name = countryNames.of(value) ?? null;
		publicNames.set(value, name);
	}
	return name;
}

/** Keep supported countries/territories; regional allocation markers such as AP/EU are unknown. */
export function publicCountryCode(value: string): string | null {
	return publicCountryName(value) === null ? null : value;
}

/**
 * A blank field or an unknown marker means no country. Anything else must be an
 * alpha-2 code as printed; case changes, three-letter codes, or names are malformed.
 */
export function parseCountryCode(text: string | undefined): ParsedCountryCode {
	const field = (text ?? "").trim();
	// Nearly every field is already a valid code, so decide that case without allocating.
	if (ALPHA_2.test(field)) {
		return field === "ZZ"
			? { status: "blank" }
			: { status: "known", code: field };
	}
	if (UNKNOWN_MARKERS.has(field.toUpperCase())) {
		return { status: "blank" };
	}
	return { status: "invalid" };
}
