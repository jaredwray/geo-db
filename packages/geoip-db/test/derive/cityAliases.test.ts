import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { close, open } from "../../src/db.js";
import { createCityAliasResolver } from "../../src/derive/cityAliases.js";

describe("createCityAliasResolver", () => {
	let db: ReturnType<typeof open>;

	beforeEach(() => {
		db = open(":memory:");
	});

	afterEach(() => {
		if (db?.open) close(db);
	});

	function insertAlternateName(
		alternateNameId: number,
		geonameId: number,
		alternateName: string,
	) {
		db.prepare(
			"INSERT INTO geonames_alternate_names (alternateNameId, geonameId, isoLanguage, alternateName, isPreferredName, isShortName, isColloquial, isHistoric) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
		).run(alternateNameId, geonameId, "en", alternateName, 0, 0, 0, 0);
	}

	it("should return aliases for a geonameId", () => {
		insertAlternateName(1, 2643743, "City of London");
		insertAlternateName(2, 2643743, "Londres");
		insertAlternateName(3, 2643743, "Londen");

		const resolver = createCityAliasResolver(db);
		const aliases = resolver.resolve(2643743, "London");
		expect(aliases).toContain("City of London");
		expect(aliases).toContain("Londres");
		expect(aliases).toContain("Londen");
		expect(aliases).toHaveLength(3);
	});

	it("should exclude aliases that normalize to the same value as city", () => {
		insertAlternateName(1, 2643743, "London");
		insertAlternateName(2, 2643743, "london");
		insertAlternateName(3, 2643743, "LONDON");
		insertAlternateName(4, 2643743, "City of London");

		const resolver = createCityAliasResolver(db);
		const aliases = resolver.resolve(2643743, "London");
		expect(aliases).toEqual(["City of London"]);
	});

	it("should dedupe aliases by normalized value", () => {
		insertAlternateName(1, 100, "São Paulo");
		insertAlternateName(2, 100, "Sao Paulo");
		insertAlternateName(3, 100, "SAO PAULO");
		insertAlternateName(4, 100, "Sampa");

		const resolver = createCityAliasResolver(db);
		const aliases = resolver.resolve(100, "São Paulo");
		// "Sao Paulo" and "SAO PAULO" normalize to "sao paulo" which is same as city
		// Only "Sampa" should be different
		expect(aliases).toEqual(["Sampa"]);
	});

	it("should return empty array for geonameId 0", () => {
		const resolver = createCityAliasResolver(db);
		expect(resolver.resolve(0, "London")).toEqual([]);
	});

	it("should return empty array for unknown geonameId", () => {
		const resolver = createCityAliasResolver(db);
		expect(resolver.resolve(999999, "London")).toEqual([]);
	});

	it("should cache results", () => {
		insertAlternateName(1, 2643743, "City of London");

		const resolver = createCityAliasResolver(db);
		const first = resolver.resolve(2643743, "London");
		const second = resolver.resolve(2643743, "London");
		expect(first).toBe(second);
	});

	it("should handle empty city string", () => {
		insertAlternateName(1, 100, "TestCity");

		const resolver = createCityAliasResolver(db);
		const aliases = resolver.resolve(100, "");
		expect(aliases).toContain("TestCity");
	});
});
