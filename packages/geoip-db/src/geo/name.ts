/**
 * The one form place names are compared in: compatibility-decomposed, diacritics
 * stripped, lowercased, and inner whitespace collapsed, so "São Paulo", "Sao Paulo",
 * and "SAO  PAULO" are the same key. Letters without a decomposition ("ß", "Ł") are
 * kept, so the ASCII form of a name is keyed separately from the name itself.
 */
export function normalizePlaceName(text: string): string {
	return text
		.normalize("NFKD")
		.replace(/[̀-ͯ]/g, "")
		.toLowerCase()
		.replace(/\s+/g, " ")
		.trim();
}
