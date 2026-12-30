import { afterEach, describe, expect, it, vi } from "vitest";
import {
	parseCountryCode,
	publicCountryCode,
	publicCountryName,
} from "../../src/geo/country.js";

afterEach(() => vi.restoreAllMocks());

describe("parseCountryCode", () => {
	it.each(["US", "AU", " DE "])("accepts %j as printed", (text) => {
		expect(parseCountryCode(text)).toEqual({
			status: "known",
			code: text.trim(),
		});
	});

	it.each(["", " ", undefined, "ZZ", "None", "none", "zz"])(
		"treats %j as no country",
		(text) => {
			expect(parseCountryCode(text)).toEqual({ status: "blank" });
		},
	);

	it.each(["us", "Us", "USA", "U", "U1", "United States", "ZZZ", "N/A"])(
		"rejects %j as malformed",
		(text) => {
			expect(parseCountryCode(text)).toEqual({ status: "invalid" });
		},
	);
});

describe("publicCountryCode", () => {
	it.each(["US", "AU", "GB", "XK"])(
		"retains supported country/territory %s",
		(code) => {
			expect(publicCountryCode(code)).toBe(code);
		},
	);
	it.each([
		"AP",
		"EU",
		"AA",
		"ZZ",
		"EZ",
		"UN",
		"QO",
		"XA",
		"XB",
		"",
		"us",
		" US",
	])("does not invent a country for %j", (code) => {
		expect(publicCountryCode(code)).toBeNull();
	});
});

describe("publicCountryName", () => {
	it("shares cached country names and unsupported results with code validation", () => {
		const lookup = vi.spyOn(Intl.DisplayNames.prototype, "of");
		expect(publicCountryName("CA")).toBe("Canada");
		expect(publicCountryCode("CA")).toBe("CA");
		expect(publicCountryName("CA")).toBe("Canada");
		expect(publicCountryName("YY")).toBeNull();
		expect(publicCountryCode("YY")).toBeNull();
		expect(publicCountryName("YY")).toBeNull();
		expect(lookup.mock.calls).toEqual([["CA"], ["YY"]]);
	});
	it("excludes regional allocations even when ICU would recognize their names", () => {
		const lookup = vi
			.spyOn(Intl.DisplayNames.prototype, "of")
			.mockReturnValue("Regional group");
		for (const code of ["AP", "EU"]) {
			expect(publicCountryCode(code)).toBeNull();
			expect(publicCountryName(code)).toBeNull();
		}
		expect(lookup).not.toHaveBeenCalled();
	});
});
