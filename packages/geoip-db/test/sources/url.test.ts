import { describe, expect, it } from "vitest";
import { redactUrl, urlFileName } from "../../src/sources/url.js";

describe("redactUrl", () => {
	it("keeps only the scheme, host, and path", () => {
		expect(
			redactUrl(
				"https://user:secret@example.com:8443/free/dbip.csv.gz?X-Amz-Signature=abc&x=1#part",
			),
		).toBe("https://example.com:8443/free/dbip.csv.gz");
		expect(
			redactUrl("https://download.geonames.org/export/dump/allCountries.zip"),
		).toBe("https://download.geonames.org/export/dump/allCountries.zip");
		expect(redactUrl("file:///data/allCountries.zip")).toBe(
			"file:///data/allCountries.zip",
		);
	});

	it("rejects text that is not a URL", () => {
		expect(() => redactUrl("not a url")).toThrow(/Invalid URL/);
	});
});

describe("urlFileName", () => {
	it("uses the last path segment and ignores the query string", () => {
		expect(
			urlFileName(
				"https://user:secret@example.com/free/dbip.csv.gz?X-Amz-Signature=abc",
				"fallback",
			),
		).toBe("dbip.csv.gz");
	});

	it("falls back when the URL has no file part", () => {
		expect(urlFileName("https://example.com/", "allCountries.zip")).toBe(
			"allCountries.zip",
		);
		expect(urlFileName("https://example.com", "allCountries.zip")).toBe(
			"allCountries.zip",
		);
	});
});
