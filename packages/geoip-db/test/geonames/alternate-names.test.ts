import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { close, open } from "../../src/db.js";
import {
	parseAlternateNameLine,
	processAlternateNamesChunk,
} from "../../src/geonames/ingest.js";

const TEST_DATA_DIR = path.resolve(
	import.meta.dirname,
	"../.test-data-altnames",
);

describe("parseAlternateNameLine", () => {
	it("should parse a valid alternate name line", () => {
		// alternateNameId, geonameId, isoLanguage, alternateName, isPreferredName, isShortName, isColloquial, isHistoric
		const fields = [
			"1000",
			"2643743",
			"en",
			"City of London",
			"1",
			"0",
			"0",
			"0",
		];
		const result = parseAlternateNameLine(fields);
		expect(result).toBeDefined();
		expect(result?.alternateNameId).toBe(1000);
		expect(result?.geonameId).toBe(2643743);
		expect(result?.isoLanguage).toBe("en");
		expect(result?.alternateName).toBe("City of London");
		expect(result?.isPreferredName).toBe(true);
		expect(result?.isShortName).toBe(false);
		expect(result?.isColloquial).toBe(false);
		expect(result?.isHistoric).toBe(false);
	});

	it("should return undefined for lines with too few fields", () => {
		const fields = ["1000", "2643743", "en"];
		expect(parseAlternateNameLine(fields)).toBeUndefined();
	});

	it("should return undefined for empty alternate name", () => {
		const fields = ["1000", "2643743", "en", "", "0", "0", "0", "0"];
		expect(parseAlternateNameLine(fields)).toBeUndefined();
	});

	it("should return undefined for whitespace-only alternate name", () => {
		const fields = ["1000", "2643743", "en", "   ", "0", "0", "0", "0"];
		expect(parseAlternateNameLine(fields)).toBeUndefined();
	});

	it("should return undefined for historic names", () => {
		const fields = ["1000", "2643743", "en", "Londinium", "0", "0", "0", "1"];
		expect(parseAlternateNameLine(fields)).toBeUndefined();
	});

	it("should filter out link, post, iata, icao, faac, fr_1793, wkdt identifiers", () => {
		for (const lang of [
			"link",
			"post",
			"iata",
			"icao",
			"faac",
			"fr_1793",
			"wkdt",
		]) {
			const fields = ["1000", "2643743", lang, "LHR", "0", "0", "0", "0"];
			expect(parseAlternateNameLine(fields)).toBeUndefined();
		}
	});

	it("should accept names with empty isoLanguage", () => {
		const fields = ["1000", "2643743", "", "London", "0", "0", "0", "0"];
		const result = parseAlternateNameLine(fields);
		expect(result).toBeDefined();
		expect(result?.isoLanguage).toBe("");
		expect(result?.alternateName).toBe("London");
	});

	it("should parse colloquial names", () => {
		const fields = [
			"2000",
			"5128581",
			"en",
			"The Big Apple",
			"0",
			"0",
			"1",
			"0",
		];
		const result = parseAlternateNameLine(fields);
		expect(result).toBeDefined();
		expect(result?.isColloquial).toBe(true);
	});

	it("should parse short names", () => {
		const fields = ["3000", "5128581", "en", "NYC", "0", "1", "0", "0"];
		const result = parseAlternateNameLine(fields);
		expect(result).toBeDefined();
		expect(result?.isShortName).toBe(true);
	});

	it("should handle missing boolean fields (fewer than 8 fields)", () => {
		const fields = ["1000", "2643743", "en", "London"];
		const result = parseAlternateNameLine(fields);
		expect(result).toBeDefined();
		expect(result?.isPreferredName).toBe(false);
		expect(result?.isShortName).toBe(false);
		expect(result?.isColloquial).toBe(false);
		expect(result?.isHistoric).toBe(false);
	});
});

describe("processAlternateNamesChunk", () => {
	let db: ReturnType<typeof open>;

	beforeEach(() => {
		mkdirSync(TEST_DATA_DIR, { recursive: true });
		db = open(":memory:");
	});

	afterEach(() => {
		if (db?.open) close(db);
		rmSync(TEST_DATA_DIR, { recursive: true, force: true });
	});

	it("should process alternate names and write to database", () => {
		const data = [
			"1000\t2643743\ten\tCity of London\t1\t0\t0\t0",
			"1001\t2643743\tfr\tLondres\t0\t0\t0\t0",
			"1002\t2643743\tde\tLondon\t0\t0\t0\t0",
		].join("\n");
		const chunkPath = path.join(TEST_DATA_DIR, "altnames.txt");
		writeFileSync(chunkPath, data);

		const result = processAlternateNamesChunk(db, chunkPath, 10);
		expect(result.processed).toBe(3);
		expect(result.totalLines).toBe(3);

		const count = db
			.prepare("SELECT COUNT(*) as count FROM geonames_alternate_names")
			.get() as { count: number };
		expect(count.count).toBe(3);
	});

	it("should skip empty lines and comments", () => {
		const data = "# comment\n\n1000\t2643743\ten\tLondon\t0\t0\t0\t0\n";
		const chunkPath = path.join(TEST_DATA_DIR, "skip.txt");
		writeFileSync(chunkPath, data);

		const result = processAlternateNamesChunk(db, chunkPath, 10);
		expect(result.processed).toBe(1);
		expect(result.totalLines).toBe(2);
	});

	it("should skip historic names", () => {
		const data = [
			"1000\t2643743\ten\tLondinium\t0\t0\t0\t1",
			"1001\t2643743\ten\tLondon\t0\t0\t0\t0",
		].join("\n");
		const chunkPath = path.join(TEST_DATA_DIR, "historic.txt");
		writeFileSync(chunkPath, data);

		const result = processAlternateNamesChunk(db, chunkPath, 10);
		expect(result.processed).toBe(1);
	});

	it("should handle empty chunk", () => {
		const chunkPath = path.join(TEST_DATA_DIR, "empty.txt");
		writeFileSync(chunkPath, "");

		const result = processAlternateNamesChunk(db, chunkPath, 10);
		expect(result.processed).toBe(0);
		expect(result.totalLines).toBe(0);
	});

	it("should handle batch boundary correctly", () => {
		const lines = [];
		for (let i = 1; i <= 5; i++) {
			lines.push(`${i}\t100\ten\tName${i}\t0\t0\t0\t0`);
		}
		const chunkPath = path.join(TEST_DATA_DIR, "batch.txt");
		writeFileSync(chunkPath, `${lines.join("\n")}\n`);

		const result = processAlternateNamesChunk(db, chunkPath, 2);
		expect(result.processed).toBe(5);
	});

	it("should store isShortName and isColloquial as 1 when true", () => {
		// alternateNameId=0 also triggers the || 0 fallback in parseInt
		const data = ["0\t0\ten\tShortColloquial\t0\t1\t1\t0"].join("\n");
		const chunkPath = path.join(TEST_DATA_DIR, "short-colloquial.txt");
		writeFileSync(chunkPath, data);

		const result = processAlternateNamesChunk(db, chunkPath, 10);
		expect(result.processed).toBe(1);

		const row = db
			.prepare(
				"SELECT isShortName, isColloquial FROM geonames_alternate_names LIMIT 1",
			)
			.get() as Record<string, number>;
		expect(row.isShortName).toBe(1);
		expect(row.isColloquial).toBe(1);
	});
});
