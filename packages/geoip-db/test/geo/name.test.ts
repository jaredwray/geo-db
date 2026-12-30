import { describe, expect, it } from "vitest";
import { normalizePlaceName } from "../../src/geo/name.js";

describe("normalizePlaceName", () => {
	it.each([
		["São Paulo", "sao paulo"],
		["Sao Paulo", "sao paulo"],
		["  SÃO   PAULO ", "sao paulo"],
		["Zürich", "zurich"],
		["Île-de-France", "ile-de-france"],
		["Hô Chi Minh", "ho chi minh"],
		["Ｔｏｋｙｏ", "tokyo"],
		["Mountain\tView", "mountain view"],
		["", ""],
		["   ", ""],
	])("keys %j as %j", (text, key) => {
		expect(normalizePlaceName(text)).toBe(key);
	});

	it("keeps letters that have no decomposition", () => {
		expect(normalizePlaceName("Łódź")).toBe("łodz");
		expect(normalizePlaceName("Straße")).toBe("straße");
		expect(normalizePlaceName("Ærøskøbing")).toBe("ærøskøbing");
	});
});
