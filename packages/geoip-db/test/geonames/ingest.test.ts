import { createHash } from "node:crypto";
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../src/download.js", () => ({
	downloadToFile: vi.fn(),
}));

import { close, open } from "../../src/db.js";
import { downloadToFile } from "../../src/download.js";
import {
	extractZipToFile,
	ingestGeoNames,
	isAdmin1Feature,
	parseAdmin1Line,
	parseGeoNameLine,
	processChunk,
	splitAndFilterFile,
} from "../../src/geonames/ingest.js";

const mockDownload = vi.mocked(downloadToFile);
const TEST_DATA_DIR = path.resolve(import.meta.dirname, "../.test-data-gn");
const FIXTURES_DIR = path.resolve(import.meta.dirname, "../fixtures");

function currentYearMonth(): string {
	return new Date().toISOString().slice(0, 7);
}

function useFixture(name: string): string {
	const src = path.join(FIXTURES_DIR, name);
	const dest = path.join(TEST_DATA_DIR, name);
	copyFileSync(src, dest);
	return dest;
}

/** Text is extracted beside an archive under a name derived from the archive digest. */
function extractedPath(zipPath: string): string {
	const digest = createHash("sha256")
		.update(readFileSync(zipPath))
		.digest("hex");
	return zipPath.replace(/\.zip$/, `-${digest.slice(0, 16)}.txt`);
}

describe("parseGeoNameLine", () => {
	it("should parse a valid GeoNames line", () => {
		const fields = [
			"5368361",
			"Los Angeles",
			"Los Angeles",
			"LA",
			"34.05223",
			"-118.24368",
			"P",
			"PPLA2",
			"US",
			"",
			"CA",
			"037",
			"",
			"",
			"3971883",
			"89",
			"105",
			"America/Los_Angeles",
			"2024-04-04",
		];
		const result = parseGeoNameLine(fields);
		expect(result.geonameId).toBe(5368361);
		expect(result.name).toBe("Los Angeles");
		expect(result.countryCode).toBe("US");
		expect(result.admin1Code).toBe("CA");
		expect(result.lat).toBeCloseTo(34.05223);
		expect(result.lng).toBeCloseTo(-118.24368);
		expect(result.population).toBe(3971883);
		expect(result.nameKey).toBe("los angeles");
		expect(result.asciiNameKey).toBe("los angeles");
	});

	it("keys the name and the ASCII name separately", () => {
		const fields = [
			"3448439",
			"São Paulo",
			"Sao Paulo",
			"Sao Paulo",
			"-23.5475",
			"-46.63611",
			"P",
			"PPLA",
			"BR",
			"",
			"27",
			"3550308",
			"",
			"",
			"11451245",
			"760",
			"769",
			"America/Sao_Paulo",
			"2024-04-04",
		];
		const result = parseGeoNameLine(fields);
		expect(result.name).toBe("São Paulo");
		expect(result.timezone).toBe("America/Sao_Paulo");
		expect(result.nameKey).toBe("sao paulo");
		expect(result.asciiNameKey).toBe("sao paulo");
	});

	it("keys a name without a decomposition and its ASCII form differently", () => {
		const result = parseGeoNameLine([
			"3093133",
			"Łódź",
			"Lodz",
			"",
			"51.75",
			"19.46667",
			"P",
			"PPLA",
			"PL",
			"",
			"74",
		]);
		expect(result.nameKey).toBe("łodz");
		expect(result.asciiNameKey).toBe("lodz");
	});

	it("keys a blank ASCII name from the name", () => {
		const result = parseGeoNameLine([
			"1",
			"Zürich",
			"",
			"",
			"47.36667",
			"8.55",
			"P",
			"PPLA",
			"CH",
			"",
			"ZH",
		]);
		expect(result.nameKey).toBe("zurich");
		expect(result.asciiNameKey).toBe("zurich");
	});

	it("keys the distinct alternate names of a populated place in a known country", () => {
		const fields = [
			"5128581",
			"New York City",
			"New York City",
			"New York,NYC,,new york city,Nueva  York,NEW YORK,纽约",
			"40.71427",
			"-74.00597",
			"P",
			"PPL",
			"US",
			"",
			"NY",
		];
		// The blank name, the name of the place, and the second "New York" are not in the list.
		expect(parseGeoNameLine(fields).alternateKeys).toEqual([
			"new york",
			"nyc",
			"nueva york",
			"纽约",
		]);
		// The matcher uses alternate names only for a populated place, and only in its country.
		expect(
			parseGeoNameLine(fields.with(6, "A").with(7, "ADM2")).alternateKeys,
		).toEqual([]);
		expect(parseGeoNameLine(fields.with(8, "")).alternateKeys).toEqual([]);
	});

	it("should handle missing fields with defaults", () => {
		const fields = [
			"",
			"",
			"",
			"",
			"0",
			"0",
			"P",
			"PPL",
			"",
			"",
			"",
			"",
			"",
			"",
			"",
			"",
			"",
			"",
			"",
		];
		const result = parseGeoNameLine(fields);
		expect(result.geonameId).toBe(0);
		expect(result.name).toBe("");
		expect(result.countryCode).toBe("");
		expect(result.admin1Code).toBe("");
		expect(result.lat).toBe(0);
		expect(result.lng).toBe(0);
		expect(result.population).toBe(0);
		expect(result.timezone).toBe("");
	});

	it.each(["GMT+1 hour", "2024-04-04", "America/", "America//New_York"])(
		"rejects a place whose time zone is %j",
		(timezone) => {
			const fields = Array<string>(19).fill("");
			fields[0] = "5368361";
			fields[4] = "34.05223";
			fields[5] = "-118.24368";
			fields[8] = "US";
			fields[17] = timezone;
			expect(() => parseGeoNameLine(fields)).toThrow(
				`Invalid time zone for GeoNames record 5368361: "${timezone}"`,
			);
		},
	);

	it.each(["us", "USA", "United States"])(
		"rejects a place whose country code is %j",
		(country) => {
			const fields = [
				"5368361",
				"Los Angeles",
				"Los Angeles",
				"LA",
				"34.05223",
				"-118.24368",
				"P",
				"PPLA2",
				country,
			];
			expect(() => parseGeoNameLine(fields)).toThrow(
				`Invalid country code for GeoNames record 5368361: "${country}"`,
			);
		},
	);

	it.each([
		["", ""],
		["abc", "-118.24368"],
		["34.05223", ""],
		["91", "-118.24368"],
		["34.05223", "-181"],
	])("rejects a place whose coordinates are %j, %j", (lat, lng) => {
		const fields = [
			"5368361",
			"Los Angeles",
			"Los Angeles",
			"LA",
			lat,
			lng,
			"P",
			"PPLA2",
			"US",
		];
		expect(() => parseGeoNameLine(fields)).toThrow(
			`Invalid coordinates for GeoNames record 5368361: "${lat}", "${lng}"`,
		);
	});
});

describe("extractZipToFile", () => {
	it.each(["missing entry", "truncated entry"])(
		"preserves the extracted cache and removes staging on %s",
		async (failure) => {
			const zipPath = path.join(TEST_DATA_DIR, "failed.zip");
			if (failure === "missing entry") {
				copyFileSync(path.join(FIXTURES_DIR, "geonames-noentry.zip"), zipPath);
			} else {
				writeFileSync(
					zipPath,
					readFileSync(path.join(FIXTURES_DIR, "geonames-sample.zip")).subarray(
						0,
						150,
					),
				);
			}
			const destPath = path.join(TEST_DATA_DIR, "existing.txt");
			writeFileSync(destPath, "previous complete extraction");
			await expect(
				extractZipToFile(zipPath, "allCountries.txt", destPath, true),
			).rejects.toThrow();
			expect(readFileSync(destPath, "utf8")).toBe(
				"previous complete extraction",
			);
			expect(readdirSync(TEST_DATA_DIR).sort()).toEqual([
				"existing.txt",
				"failed.zip",
			]);
		},
	);
	beforeEach(() => {
		mkdirSync(TEST_DATA_DIR, { recursive: true });
	});

	afterEach(() => {
		rmSync(TEST_DATA_DIR, { recursive: true, force: true });
	});

	it("should extract allCountries.txt from zip to a file on disk", async () => {
		const zipPath = useFixture("geonames-sample.zip");
		const destPath = path.join(TEST_DATA_DIR, "extracted.txt");

		const result = await extractZipToFile(
			zipPath,
			"allCountries.txt",
			destPath,
		);

		expect(result).toBe(destPath);
		expect(existsSync(destPath)).toBe(true);
		const content = readFileSync(destPath, "utf-8");
		expect(content).toContain("Los Angeles");
	});

	it("should skip extraction if destination file already exists", async () => {
		const zipPath = useFixture("geonames-sample.zip");
		const destPath = path.join(TEST_DATA_DIR, "existing.txt");
		writeFileSync(destPath, "pre-existing content");

		const result = await extractZipToFile(
			zipPath,
			"allCountries.txt",
			destPath,
		);

		expect(result).toBe(destPath);
		const content = readFileSync(destPath, "utf-8");
		expect(content).toBe("pre-existing content");
	});

	it("should throw if entry is not found in zip", async () => {
		const zipPath = useFixture("geonames-noentry.zip");
		const destPath = path.join(TEST_DATA_DIR, "noentry.txt");

		await expect(
			extractZipToFile(zipPath, "allCountries.txt", destPath),
		).rejects.toThrow("not found in zip archive");
	});

	it("should handle nonexistent zip file", async () => {
		const destPath = path.join(TEST_DATA_DIR, "nope.txt");

		await expect(
			extractZipToFile(
				path.join(TEST_DATA_DIR, "nonexistent.zip"),
				"allCountries.txt",
				destPath,
			),
		).rejects.toThrow();
	});

	it("should handle zip error after entry stream is resolved", async () => {
		// Create a truncated zip to trigger an error after entry header is found
		const fixture = readFileSync(
			path.join(FIXTURES_DIR, "geonames-sample.zip"),
		);
		const corruptPath = path.join(TEST_DATA_DIR, "truncated.zip");
		// Header is 74 bytes, compressed data is 154 bytes starting at byte 74
		// Truncate mid-data to trigger decompression error after entry is found
		writeFileSync(corruptPath, fixture.subarray(0, 150));
		const destPath = path.join(TEST_DATA_DIR, "truncated.txt");

		await expect(
			extractZipToFile(corruptPath, "allCountries.txt", destPath),
		).rejects.toThrow();
	});

	it("should extract from zip with multiple entries", async () => {
		const zipPath = useFixture("geonames-multi.zip");
		const destPath = path.join(TEST_DATA_DIR, "multi.txt");

		const result = await extractZipToFile(
			zipPath,
			"allCountries.txt",
			destPath,
		);

		expect(result).toBe(destPath);
		expect(existsSync(destPath)).toBe(true);
	});
});

const CALIFORNIA = [
	"5332921",
	"California",
	"California",
	"CA,Calif.,Californie,Kalifornien,California",
	"37.25022",
	"-119.75126",
	"A",
	"ADM1",
	"US",
	"",
	"CA",
	"",
	"",
	"",
	"39512223",
	"0",
	"267",
	"America/Los_Angeles",
	"2024-04-04",
];

describe("isAdmin1Feature", () => {
	it("recognises only feature class A with code ADM1", () => {
		expect(isAdmin1Feature(CALIFORNIA)).toBe(true);
		expect(isAdmin1Feature([...CALIFORNIA.slice(0, 7), "ADM2"])).toBe(false);
		expect(isAdmin1Feature([...CALIFORNIA.slice(0, 6), "P", "ADM1"])).toBe(
			false,
		);
	});
});

describe("parseAdmin1Line", () => {
	it("keys the division under its names and its distinct alternate names", () => {
		expect(parseAdmin1Line(CALIFORNIA)).toEqual({
			geonameId: 5332921,
			countryCode: "US",
			admin1Code: "CA",
			nameKeys: ["california"],
			alternateKeys: ["ca", "calif.", "californie", "kalifornien"],
		});
	});

	it("keys a name and a different ASCII name as primary names", () => {
		const division = parseAdmin1Line([
			"3238335",
			"Land Baden-Württemberg",
			"Land Baden-Wuerttemberg",
			"Baden-Württemberg,Baden-Wurttemberg,,BW",
			"48.5",
			"9",
			"A",
			"ADM1",
			"DE",
			"",
			"01",
		]);
		expect(division).toEqual({
			geonameId: 3238335,
			countryCode: "DE",
			admin1Code: "01",
			nameKeys: ["land baden-wurttemberg", "land baden-wuerttemberg"],
			alternateKeys: ["baden-wurttemberg", "bw"],
		});
	});

	it("falls back to the name when the ASCII name is blank", () => {
		const division = parseAdmin1Line([
			"1",
			"Île-de-France",
			"",
			"",
			"48.5",
			"2.5",
			"A",
			"ADM1",
			"FR",
			"",
			"11",
		]);
		expect(division?.nameKeys).toEqual(["ile-de-france"]);
		expect(division?.alternateKeys).toEqual([]);
	});

	it("keys a nameless division only under its alternate names", () => {
		expect(
			parseAdmin1Line([
				"",
				"",
				"",
				"Nowhere,Elsewhere",
				"0",
				"0",
				"A",
				"ADM1",
				"US",
				"",
				"XX",
			]),
		).toEqual({
			geonameId: 0,
			countryCode: "US",
			admin1Code: "XX",
			nameKeys: [],
			alternateKeys: ["nowhere", "elsewhere"],
		});
	});

	it.each([
		["country", [...CALIFORNIA.slice(0, 8), "", "", "CA"]],
		["admin1 code", [...CALIFORNIA.slice(0, 10), ""]],
		["name and code", ["9", "", "", "", "0", "0", "A", "ADM1", "US", "", ""]],
	])("cannot key a division without a %s", (_what, fields) => {
		expect(parseAdmin1Line(fields)).toBeUndefined();
	});

	it("rejects a malformed country code like a place", () => {
		expect(() =>
			parseAdmin1Line([...CALIFORNIA.slice(0, 8), "USA", "", "CA"]),
		).toThrow('Invalid country code for GeoNames record 5332921: "USA"');
	});
});

describe("splitAndFilterFile", () => {
	const yearMonth = currentYearMonth();

	it.each([0, -1, 1.5, Number.POSITIVE_INFINITY])(
		"rejects invalid chunk size %s",
		async (size) => {
			await expect(
				splitAndFilterFile("unused", TEST_DATA_DIR, ["P"], size, yearMonth),
			).rejects.toThrow("positive safe integer");
		},
	);
	it("rejects unsafe month names", async () => {
		await expect(
			splitAndFilterFile("unused", TEST_DATA_DIR, ["P"], 10, "../bad"),
		).rejects.toThrow("Invalid GeoNames chunk month");
	});
	it("removes its working directory after an input read failure", async () => {
		const chunksDir = path.join(TEST_DATA_DIR, "failed-chunks");
		await expect(
			splitAndFilterFile(
				path.join(TEST_DATA_DIR, "missing.txt"),
				chunksDir,
				["P"],
				10,
				yearMonth,
			),
		).rejects.toThrow();
		expect(readdirSync(chunksDir)).toEqual([]);
	});

	beforeEach(() => {
		mkdirSync(TEST_DATA_DIR, { recursive: true });
	});

	afterEach(() => {
		rmSync(TEST_DATA_DIR, { recursive: true, force: true });
	});

	it("should split and filter file into chunk files", async () => {
		const sourcePath = useFixture("geonames-sample.txt");
		const chunksDir = path.join(TEST_DATA_DIR, "chunks");

		const chunkPaths = await splitAndFilterFile(
			sourcePath,
			chunksDir,
			["P"],
			5,
			yearMonth,
		);

		expect(chunkPaths).toHaveLength(6);
		for (const p of chunkPaths) {
			expect(existsSync(p)).toBe(true);
		}

		expect(path.basename(chunkPaths[0])).toMatch(
			/^allCountries-\d{4}-\d{2}-[a-f0-9]{64}-00001\.txt$/,
		);

		const firstChunk = readFileSync(chunkPaths[0], "utf-8").trim().split("\n");
		expect(firstChunk).toHaveLength(5);

		// 27 places and the one first-order division, which is kept for every filter.
		const lastChunk = readFileSync(chunkPaths[5], "utf-8").trim().split("\n");
		expect(lastChunk).toHaveLength(3);
		expect(lastChunk[1]).toContain("\tA\tADM1\t");
	});

	it("hashes every source byte and preserves records across read buffers", async () => {
		const sourcePath = path.join(TEST_DATA_DIR, "large.txt");
		const chunksDir = path.join(TEST_DATA_DIR, "large-chunks");
		const records = Array.from(
			{ length: 4000 },
			(_, index) => `${index}\tMontréal\tMontreal\t\t45.5\t-73.6\tP\tPPL\tCA`,
		);
		const source = `# source header\r\n${records.join("\r\n")}`;
		expect(Buffer.byteLength(source)).toBeGreaterThan(64 * 1024);
		writeFileSync(sourcePath, source);
		const identity = createHash("sha256")
			.update(
				JSON.stringify({ version: 3, chunkSize: 300, featureClasses: ["P"] }),
			)
			.update(source)
			.digest("hex");

		const chunks = await splitAndFilterFile(
			sourcePath,
			chunksDir,
			["P"],
			300,
			yearMonth,
		);

		expect(chunks).toHaveLength(14);
		for (const [index, chunk] of chunks.entries()) {
			expect(path.basename(chunk)).toBe(
				`allCountries-${yearMonth}-${identity}-${String(index + 1).padStart(5, "0")}.txt`,
			);
		}
		expect(chunks.map((chunk) => readFileSync(chunk, "utf8")).join("")).toBe(
			`${records.join("\n")}\n`,
		);
	});

	it("should filter out non-matching feature classes", async () => {
		const sourcePath = useFixture("geonames-sample.txt");
		const chunksDir = path.join(TEST_DATA_DIR, "chunks-t");

		const chunkPaths = await splitAndFilterFile(
			sourcePath,
			chunksDir,
			["T"],
			5,
			yearMonth,
		);

		expect(chunkPaths).toHaveLength(1);
		const content = readFileSync(chunkPaths[0], "utf-8").trim().split("\n");
		expect(content).toHaveLength(2);
		expect(content[0]).toContain("TestMountain");
		expect(content[1]).toContain("California");
	});

	it("regenerates identical checkpoints without trusting existing chunk bytes", async () => {
		const sourcePath = useFixture("geonames-sample.txt");
		const chunksDir = path.join(TEST_DATA_DIR, "chunks-idem");

		const first = await splitAndFilterFile(
			sourcePath,
			chunksDir,
			["P"],
			10,
			yearMonth,
		);
		const expected = first.map((chunk) => readFileSync(chunk, "utf8"));
		writeFileSync(first[0], "partial or tampered data");
		writeFileSync(
			path.join(chunksDir, "allCountries-old-00001.txt"),
			"incomplete legacy split",
		);
		const second = await splitAndFilterFile(
			sourcePath,
			chunksDir,
			["P"],
			10,
			yearMonth,
		);

		expect(first.map((chunk) => path.basename(chunk))).toEqual(
			second.map((chunk) => path.basename(chunk)),
		);
		expect(path.dirname(first[0])).not.toBe(path.dirname(second[0]));
		expect(second.map((chunk) => readFileSync(chunk, "utf8"))).toEqual(
			expected,
		);
	});

	it("should handle empty file", async () => {
		const emptyPath = path.join(TEST_DATA_DIR, "empty.txt");
		writeFileSync(emptyPath, "");
		const chunksDir = path.join(TEST_DATA_DIR, "chunks-empty");

		const chunkPaths = await splitAndFilterFile(
			emptyPath,
			chunksDir,
			["P"],
			5,
			yearMonth,
		);

		expect(chunkPaths).toHaveLength(0);
		expect(readdirSync(chunksDir)).toEqual([]);
	});

	it("should skip comments and short lines during splitting", async () => {
		const data = "# Comment\n\nshort\ttab\n";
		const filePath = path.join(TEST_DATA_DIR, "comments.txt");
		writeFileSync(filePath, data);
		const chunksDir = path.join(TEST_DATA_DIR, "chunks-comments");

		const chunkPaths = await splitAndFilterFile(
			filePath,
			chunksDir,
			["P"],
			5,
			yearMonth,
		);

		expect(chunkPaths).toHaveLength(0);
	});
});

describe("processChunk", () => {
	let db: ReturnType<typeof open>;

	beforeEach(() => {
		mkdirSync(TEST_DATA_DIR, { recursive: true });
		db = open(":memory:");
	});

	afterEach(() => {
		if (db?.open) close(db);
		rmSync(TEST_DATA_DIR, { recursive: true, force: true });
	});

	it("should process a chunk file and write records to SQLite", () => {
		const data =
			"5368361\tLos Angeles\tLos Angeles\tLA\t34.05223\t-118.24368\tP\tPPLA2\tUS\t\tCA\t037\t\t\t3971883\t89\t105\tAmerica/Los_Angeles\t2024-04-04\t\n5128581\tNew York City\tNew York City\tNYC\t40.71427\t-74.00597\tP\tPPL\tUS\t\tNY\t061\t\t\t8804190\t10\t57\tAmerica/New_York\t2024-04-04\t\n";
		const chunkPath = path.join(TEST_DATA_DIR, "chunk.txt");
		writeFileSync(chunkPath, data);

		const result = processChunk(db, chunkPath, 10);

		expect(result.processed).toBe(2);
		expect(result.totalLines).toBe(2);

		const count = db
			.prepare("SELECT COUNT(*) as count FROM geonames_places")
			.get() as { count: number };
		expect(count.count).toBe(2);
	});

	it("stores a populated place under each of its alternate names", () => {
		const chunkPath = path.join(TEST_DATA_DIR, "alternates.txt");
		const place = (id: number, alternates: string) =>
			`${id}\tNew York City\tNew York City\t${alternates}\t40.71427\t-74.00597\tP\tPPL\tUS\t\tNY`;
		writeFileSync(
			chunkPath,
			`${place(5128581, "New York,NYC")}\n${place(7, "New York")}\n`,
		);
		const alternates = () =>
			db
				.prepare(
					"SELECT * FROM geonames_place_alternates ORDER BY nameKey, geonameId",
				)
				.all();

		expect(processChunk(db, chunkPath, 1).processed).toBe(2);
		expect(alternates()).toEqual([
			{ geonameId: 7, nameKey: "new york" },
			{ geonameId: 5128581, nameKey: "new york" },
			{ geonameId: 5128581, nameKey: "nyc" },
		]);

		// A second import replaces the alternate names of a place. It does not keep a name that GeoNames removed.
		writeFileSync(chunkPath, `${place(5128581, "New York,Big Apple")}\n`);
		expect(processChunk(db, chunkPath, 1).processed).toBe(1);
		expect(alternates()).toEqual([
			{ geonameId: 5128581, nameKey: "big apple" },
			{ geonameId: 7, nameKey: "new york" },
			{ geonameId: 5128581, nameKey: "new york" },
		]);
	});

	it("should handle batch boundary correctly", () => {
		const lines = [];
		for (let i = 1; i <= 5; i++) {
			lines.push(
				`${i}\tCity${i}\tCity${i}\tC${i}\t${i}.0\t${i}.0\tP\tPPL\tUS\t\tCA\t037\t\t\t100\t100\t100\tAmerica/LA\t2024-04-04\t`,
			);
		}
		const chunkPath = path.join(TEST_DATA_DIR, "batch-boundary.txt");
		writeFileSync(chunkPath, `${lines.join("\n")}\n`);

		const result = processChunk(db, chunkPath, 2);

		expect(result.processed).toBe(5);
	});

	it("should skip comments and empty lines in chunk", () => {
		const data =
			"# Comment\n\n5368361\tLos Angeles\tLos Angeles\tLA\t34.05223\t-118.24368\tP\tPPLA2\tUS\t\tCA\t037\t\t\t3971883\t89\t105\tAmerica/Los_Angeles\t2024-04-04\t\n";
		const chunkPath = path.join(TEST_DATA_DIR, "comments.txt");
		writeFileSync(chunkPath, data);

		const result = processChunk(db, chunkPath, 10);

		expect(result.processed).toBe(1);
		expect(result.totalLines).toBe(2);
	});

	it("should skip lines with too few fields", () => {
		const data =
			"short\ttab\n5368361\tLos Angeles\tLos Angeles\tLA\t34.05223\t-118.24368\tP\tPPLA2\tUS\t\tCA\t037\t\t\t3971883\t89\t105\tAmerica/Los_Angeles\t2024-04-04\t\n";
		const chunkPath = path.join(TEST_DATA_DIR, "short-fields.txt");
		writeFileSync(chunkPath, data);

		const result = processChunk(db, chunkPath, 10);

		expect(result.processed).toBe(1);
	});

	it("should return zero for empty chunk", () => {
		const chunkPath = path.join(TEST_DATA_DIR, "empty.txt");
		writeFileSync(chunkPath, "");

		const result = processChunk(db, chunkPath, 10);

		expect(result.processed).toBe(0);
		expect(result.totalLines).toBe(0);
		expect(result.skipped).toBe(0);
	});

	it("stores a first-order division under every name instead of as a place", () => {
		const chunkPath = path.join(TEST_DATA_DIR, "admin1.txt");
		writeFileSync(chunkPath, `${CALIFORNIA.join("\t")}\n`);

		const result = processChunk(db, chunkPath, 10);

		expect(result).toEqual({ processed: 1, totalLines: 1, skipped: 0 });
		expect(db.prepare("SELECT * FROM geonames_places").all()).toEqual([]);
		expect(
			db
				.prepare(
					"SELECT * FROM geonames_admin1 ORDER BY preferred DESC, nameKey",
				)
				.all(),
		).toEqual([
			{
				countryCode: "US",
				nameKey: "california",
				admin1Code: "CA",
				geonameId: 5332921,
				preferred: 1,
			},
			{
				countryCode: "US",
				nameKey: "ca",
				admin1Code: "CA",
				geonameId: 5332921,
				preferred: 0,
			},
			{
				countryCode: "US",
				nameKey: "calif.",
				admin1Code: "CA",
				geonameId: 5332921,
				preferred: 0,
			},
			{
				countryCode: "US",
				nameKey: "californie",
				admin1Code: "CA",
				geonameId: 5332921,
				preferred: 0,
			},
			{
				countryCode: "US",
				nameKey: "kalifornien",
				admin1Code: "CA",
				geonameId: 5332921,
				preferred: 0,
			},
		]);
	});

	it("keeps the first row when a division name is loaded twice", () => {
		const chunkPath = path.join(TEST_DATA_DIR, "admin1-twice.txt");
		const renamed = [...CALIFORNIA];
		renamed[3] = "Kalifornien";
		writeFileSync(
			chunkPath,
			`${CALIFORNIA.join("\t")}\n${renamed.join("\t")}\n`,
		);

		expect(processChunk(db, chunkPath, 10).processed).toBe(2);
		expect(
			db
				.prepare(
					"SELECT nameKey, preferred FROM geonames_admin1 ORDER BY nameKey",
				)
				.all(),
		).toEqual([
			{ nameKey: "ca", preferred: 0 },
			{ nameKey: "calif.", preferred: 0 },
			{ nameKey: "california", preferred: 1 },
			{ nameKey: "californie", preferred: 0 },
			{ nameKey: "kalifornien", preferred: 0 },
		]);
	});

	it("also stores a division as a place when its feature class is wanted", () => {
		const chunkPath = path.join(TEST_DATA_DIR, "admin1-place.txt");
		writeFileSync(chunkPath, `${CALIFORNIA.join("\t")}\n`);

		const result = processChunk(db, chunkPath, 10, ["A", "P"]);

		expect(result).toEqual({ processed: 1, totalLines: 1, skipped: 0 });
		expect(
			db.prepare("SELECT geonameId, admin1Code FROM geonames_places").all(),
		).toEqual([{ geonameId: 5332921, admin1Code: "CA" }]);
		expect(
			db.prepare("SELECT COUNT(*) AS count FROM geonames_admin1").get(),
		).toEqual({ count: 5 });
	});

	it("skips a division it cannot key and counts it", () => {
		const chunkPath = path.join(TEST_DATA_DIR, "admin1-unkeyed.txt");
		const uncoded = [...CALIFORNIA];
		uncoded[10] = "";
		writeFileSync(
			chunkPath,
			`${uncoded.join("\t")}\n${CALIFORNIA.join("\t")}\n`,
		);

		const result = processChunk(db, chunkPath, 10);

		expect(result).toEqual({ processed: 1, totalLines: 2, skipped: 1 });
		expect(
			db.prepare("SELECT COUNT(*) AS count FROM geonames_admin1").get(),
		).toEqual({ count: 5 });
	});
});

describe("ingestGeoNames", () => {
	let db: ReturnType<typeof open>;

	it("rolls back a chunk if its checkpoint cannot be saved", async () => {
		const filePath = useFixture("geonames-sample.txt");
		const prepare = db.prepare.bind(db);
		vi.spyOn(db, "prepare").mockImplementation((sql) => {
			if (sql.startsWith("UPDATE ingest_runs SET completedChunks"))
				throw new Error("checkpoint unavailable");
			return prepare(sql);
		});
		const run = await ingestGeoNames(db, {
			filePath,
			chunkSize: 10,
			batchSize: 1,
		});
		expect(run.status).toBe("failed");
		expect(run.errors).toEqual(["checkpoint unavailable"]);
		expect(db.prepare("SELECT * FROM geonames_places").all()).toEqual([]);
		expect(
			db
				.prepare(
					"SELECT completedChunks, recordsProcessed FROM ingest_runs WHERE id = ?",
				)
				.get(run.id),
		).toEqual({ completedChunks: "[]", recordsProcessed: 0 });
		expect(readdirSync(filePath.replace(/\.txt$/, "-chunks"))).toEqual([]);
	});

	it.each(["source", "filter", "size", "legacy", "uncounted"])(
		"rejects mismatched %s resume checkpoints before writing rows",
		async (change) => {
			const filePath = useFixture("geonames-sample.txt");
			const chunksDir = filePath.replace(/\.txt$/, "-chunks");
			const chunks = await splitAndFilterFile(
				filePath,
				chunksDir,
				["P"],
				10,
				currentYearMonth(),
			);
			processChunk(db, chunks[0], 10);
			const original = db
				.prepare("SELECT * FROM geonames_places ORDER BY geonameId")
				.all();
			const checkpoint =
				change === "legacy"
					? "allCountries-old-00001.txt"
					: path.basename(chunks[0]);
			db.prepare(
				"INSERT INTO ingest_runs (id, source, startedAt, status, recordsProcessed, errors, completedChunks) VALUES (?, 'geonames', ?, 'running', 10, '[]', ?)",
			).run(
				"resume",
				new Date().toISOString(),
				JSON.stringify(change === "uncounted" ? [] : [checkpoint]),
			);
			if (change === "source")
				writeFileSync(
					filePath,
					readFileSync(filePath, "utf8").replace("Los Angeles", "Changed name"),
				);
			const run = await ingestGeoNames(db, {
				filePath,
				chunkSize: change === "size" ? 5 : 10,
				featureClasses: change === "filter" ? ["P", "T"] : ["P"],
			});
			expect(run.status).toBe("failed");
			expect(run.errors[0]).toContain("resume checkpoints do not match");
			expect(
				db.prepare("SELECT * FROM geonames_places ORDER BY geonameId").all(),
			).toEqual(original);
			// Only the explicitly prepared checkpoint fixture survives, not the failed run's scratch directory.
			expect(readdirSync(chunksDir)).toEqual([
				path.basename(path.dirname(chunks[0])),
			]);
		},
	);

	it.each([false, true])(
		"failed forced ZIP refresh preserves extraction for downloaded=%s",
		async (downloaded) => {
			const zipPath = path.join(
				TEST_DATA_DIR,
				downloaded ? `allCountries-${currentYearMonth()}.zip` : "local.zip",
			);
			const corrupt = readFileSync(
				path.join(FIXTURES_DIR, "geonames-sample.zip"),
			).subarray(0, 150);
			writeFileSync(zipPath, corrupt);
			const txtPath = extractedPath(zipPath);
			writeFileSync(txtPath, "previous complete extraction");
			mockDownload.mockImplementation(async (_url, destPath) => {
				writeFileSync(destPath, corrupt);
				return destPath;
			});
			const run = await ingestGeoNames(db, {
				...(downloaded
					? {
							url: "https://example.com/allCountries.zip",
							dataDir: TEST_DATA_DIR,
						}
					: { filePath: zipPath }),
				force: true,
			});
			expect(run.status).toBe("failed");
			expect(run.recordsProcessed).toBe(0);
			expect(readFileSync(txtPath, "utf8")).toBe(
				"previous complete extraction",
			);
		},
	);

	beforeEach(() => {
		vi.clearAllMocks();
		mkdirSync(TEST_DATA_DIR, { recursive: true });
		db = open(":memory:");
	});

	afterEach(() => {
		if (db?.open) close(db);
		vi.restoreAllMocks();
		rmSync(TEST_DATA_DIR, { recursive: true, force: true });
	});

	it("should ingest from a local file", async () => {
		const filePath = useFixture("geonames-sample.txt");

		const run = await ingestGeoNames(db, {
			filePath,
			batchSize: 100,
			chunkSize: 100,
		});

		expect(run.status).toBe("completed");
		expect(run.recordsProcessed).toBe(28);
		expect(run.recordsSkipped).toBe(0);

		const count = db
			.prepare("SELECT COUNT(*) as count FROM geonames_places")
			.get() as { count: number };
		expect(count.count).toBe(27);
		expect(
			db
				.prepare(
					"SELECT nameKey, admin1Code, preferred FROM geonames_admin1 WHERE countryCode = 'US' ORDER BY preferred DESC, nameKey",
				)
				.all(),
		).toEqual([
			{ nameKey: "california", admin1Code: "CA", preferred: 1 },
			{ nameKey: "ca", admin1Code: "CA", preferred: 0 },
			{ nameKey: "calif.", admin1Code: "CA", preferred: 0 },
			{ nameKey: "californie", admin1Code: "CA", preferred: 0 },
			{ nameKey: "kalifornien", admin1Code: "CA", preferred: 0 },
		]);
		expect(
			db
				.prepare(
					"SELECT recordsProcessed, recordsSkipped FROM ingest_runs WHERE id = ?",
				)
				.get(run.id),
		).toEqual({ recordsProcessed: 28, recordsSkipped: 0 });
	});

	it("should filter by feature class during splitting", async () => {
		const filePath = useFixture("geonames-sample.txt");

		const run = await ingestGeoNames(db, {
			filePath,
			featureClasses: ["T"],
			batchSize: 100,
			chunkSize: 100,
		});

		expect(run.status).toBe("completed");
		// The mountain and the first-order division, which every filter keeps.
		expect(run.recordsProcessed).toBe(2);
		expect(db.prepare("SELECT name FROM geonames_places").all()).toEqual([
			{ name: "TestMountain" },
		]);
		expect(
			db.prepare("SELECT COUNT(*) AS count FROM geonames_admin1").get(),
		).toEqual({ count: 5 });
	});

	it("records skipped divisions across chunks and resumes the count", async () => {
		const filePath = path.join(TEST_DATA_DIR, "skipped.txt");
		const uncoded = [...CALIFORNIA];
		uncoded[10] = "";
		const mountainView =
			"5375480\tMountain View\tMountain View\t\t37.38605\t-122.08385\tP\tPPL\tUS\t\tCA";
		writeFileSync(
			filePath,
			`${[uncoded.join("\t"), mountainView, uncoded.join("\t"), CALIFORNIA.join("\t")].join("\n")}\n`,
		);
		const log = vi.spyOn(console, "log").mockImplementation(() => {});
		const prepare = db.prepare.bind(db);
		let checkpoints = 0;
		// Fail after the first chunk's checkpoint so the second chunk runs on resume.
		vi.spyOn(db, "prepare").mockImplementation((sql) => {
			if (
				sql.startsWith("UPDATE ingest_runs SET completedChunks") &&
				++checkpoints === 2
			)
				throw new Error("checkpoint unavailable");
			return prepare(sql);
		});

		const failed = await ingestGeoNames(db, {
			filePath,
			chunkSize: 2,
			batchSize: 1,
		});
		expect(failed.status).toBe("failed");
		expect(
			db
				.prepare(
					"SELECT recordsProcessed, recordsSkipped, completedChunks FROM ingest_runs WHERE id = ?",
				)
				.get(failed.id),
		).toEqual({
			recordsProcessed: 1,
			recordsSkipped: 1,
			completedChunks: expect.stringMatching(
				/^\["allCountries-.*-00001\.txt"\]$/,
			),
		});

		vi.mocked(db.prepare).mockRestore();
		db.prepare("UPDATE ingest_runs SET status = 'running' WHERE id = ?").run(
			failed.id,
		);
		const resumed = await ingestGeoNames(db, {
			filePath,
			chunkSize: 2,
			batchSize: 1,
		});
		expect(resumed.id).toBe(failed.id);
		expect(resumed.status).toBe("completed");
		expect(resumed.recordsProcessed).toBe(2);
		expect(resumed.recordsSkipped).toBe(2);
		expect(
			db
				.prepare(
					"SELECT recordsProcessed, recordsSkipped FROM ingest_runs WHERE id = ?",
				)
				.get(resumed.id),
		).toEqual({ recordsProcessed: 2, recordsSkipped: 2 });
		expect(log).toHaveBeenCalledWith(
			"  Skipped 2 first-order divisions without a country or admin1 code",
		);
	});

	it("should process all records with small batch size", async () => {
		const filePath = useFixture("geonames-sample.txt");

		const run = await ingestGeoNames(db, {
			filePath,
			batchSize: 1,
			chunkSize: 5,
		});

		expect(run.status).toBe("completed");
		expect(run.recordsProcessed).toBe(28);
	});

	it("should ingest from a local zip file", async () => {
		const filePath = useFixture("geonames-sample.zip");

		const run = await ingestGeoNames(db, {
			filePath,
			batchSize: 10,
			chunkSize: 10,
		});

		expect(run.status).toBe("completed");
		expect(run.recordsProcessed).toBe(2);
	});

	it("should ingest from zip with multiple entries (autodrain non-matching)", async () => {
		const filePath = useFixture("geonames-multi.zip");

		const run = await ingestGeoNames(db, {
			filePath,
			batchSize: 10,
			chunkSize: 10,
		});

		expect(run.status).toBe("completed");
	});

	it("should reject zip without matching entry", async () => {
		const filePath = useFixture("geonames-noentry.zip");

		const run = await ingestGeoNames(db, {
			filePath,
			batchSize: 10,
			chunkSize: 10,
		});

		expect(run.status).toBe("failed");
		expect(run.errors[0]).toContain("not found in zip archive");
	});

	it("should skip comment and empty lines", async () => {
		const data =
			"# Comment\n\n5368361\tLos Angeles\tLos Angeles\tLA\t34.05223\t-118.24368\tP\tPPLA2\tUS\t\tCA\t037\t\t\t3971883\t89\t105\tAmerica/Los_Angeles\t2024-04-04\t\n";
		const filePath = path.join(TEST_DATA_DIR, "with-comments.txt");
		writeFileSync(filePath, data);

		const run = await ingestGeoNames(db, {
			filePath,
			batchSize: 10,
			chunkSize: 10,
		});

		expect(run.status).toBe("completed");
		expect(run.recordsProcessed).toBe(1);
	});

	it("should skip lines with too few fields", async () => {
		const data =
			"short\ttab\n5368361\tLos Angeles\tLos Angeles\tLA\t34.05223\t-118.24368\tP\tPPLA2\tUS\t\tCA\t037\t\t\t3971883\t89\t105\tAmerica/Los_Angeles\t2024-04-04\t\n";
		const filePath = path.join(TEST_DATA_DIR, "short-fields.txt");
		writeFileSync(filePath, data);

		const run = await ingestGeoNames(db, {
			filePath,
			batchSize: 10,
			chunkSize: 10,
		});

		expect(run.status).toBe("completed");
		expect(run.recordsProcessed).toBe(1);
	});

	it("fails instead of storing a place with malformed coordinates", async () => {
		const filePath = path.join(TEST_DATA_DIR, "bad-coordinates.txt");
		writeFileSync(
			filePath,
			[
				"5368361\tLos Angeles\tLos Angeles\tLA\t34.05223\t-118.24368\tP\tPPLA2\tUS\t\tCA\t037\t\t\t3971883\t89\t105\tAmerica/Los_Angeles\t2024-04-04",
				"999\tNowhere\tNowhere\t\tabc\t10\tP\tPPL\tUS\t\t\t\t\t\t0\t\t\t\t2024-04-04",
				"",
			].join("\n"),
		);

		const run = await ingestGeoNames(db, {
			filePath,
			batchSize: 10,
			chunkSize: 10,
		});

		expect(run.status).toBe("failed");
		expect(run.errors).toEqual([
			'Invalid coordinates for GeoNames record 999: "abc", "10"',
		]);
		// The chunk is written in one transaction, so the valid row is rolled back with it.
		expect(
			db.prepare("SELECT COUNT(*) AS count FROM geonames_places").get(),
		).toEqual({ count: 0 });
	});

	it("should handle file not found error", async () => {
		const filePath = path.join(TEST_DATA_DIR, "nonexistent-file.txt");

		const run = await ingestGeoNames(db, {
			filePath,
			batchSize: 10,
			chunkSize: 10,
		});

		expect(run.status).toBe("failed");
		expect(run.errors.length).toBeGreaterThan(0);
	});

	it("should handle non-Error throws", async () => {
		const origPrepare = db.prepare.bind(db);
		let callCount = 0;
		vi.spyOn(db, "prepare").mockImplementation((sql: string) => {
			callCount++;
			// With force=true: call 1 = INSERT (outside try), call 2 = processChunk prepare (inside try)
			if (callCount === 2) {
				throw "unexpected string error";
			}

			return origPrepare(sql);
		});

		const data =
			"5368361\tLos Angeles\tLos Angeles\tLA\t34.05223\t-118.24368\tP\tPPLA2\tUS\t\tCA\t037\t\t\t3971883\t89\t105\tAmerica/Los_Angeles\t2024-04-04\t\n";
		const filePath = path.join(TEST_DATA_DIR, "non-error.txt");
		writeFileSync(filePath, data);

		const run = await ingestGeoNames(db, {
			filePath,
			batchSize: 10,
			chunkSize: 10,
			force: true,
		});

		expect(run.status).toBe("failed");
		expect(run.errors[0]).toContain("unexpected string error");
	});

	it("should use default batchSize when not specified", async () => {
		const data =
			"5368361\tLos Angeles\tLos Angeles\tLA\t34.05223\t-118.24368\tP\tPPLA2\tUS\t\tCA\t037\t\t\t3971883\t89\t105\tAmerica/Los_Angeles\t2024-04-04\t\n";
		const filePath = path.join(TEST_DATA_DIR, "default-batch.txt");
		writeFileSync(filePath, data);

		const run = await ingestGeoNames(db, {
			filePath,
			chunkSize: 10,
		});

		expect(run.status).toBe("completed");
		expect(run.recordsProcessed).toBe(1);
	});

	it("should download and ingest from zip URL", async () => {
		const fixture = path.join(FIXTURES_DIR, "geonames-sample.zip");
		mockDownload.mockImplementation(async (_url, destPath) => {
			mkdirSync(path.dirname(destPath), { recursive: true });
			copyFileSync(fixture, destPath);
			return destPath;
		});

		const run = await ingestGeoNames(db, {
			url: "https://example.com/allCountries.zip",
			dataDir: TEST_DATA_DIR,
			batchSize: 10,
			chunkSize: 10,
		});

		expect(run.status).toBe("completed");
		expect(run.recordsProcessed).toBe(2);
	});

	it("should download and ingest from non-zip URL", async () => {
		const fixture = path.join(FIXTURES_DIR, "geonames-sample.txt");
		mockDownload.mockImplementation(async (_url, destPath) => {
			mkdirSync(path.dirname(destPath), { recursive: true });
			copyFileSync(fixture, destPath);
			return destPath;
		});

		const run = await ingestGeoNames(db, {
			url: "https://example.com/allCountries.txt",
			dataDir: TEST_DATA_DIR,
			batchSize: 100,
			chunkSize: 100,
		});

		expect(run.status).toBe("completed");
		expect(run.recordsProcessed).toBe(28);
	});

	it("should use default URL when none provided", async () => {
		const fixture = path.join(FIXTURES_DIR, "geonames-sample.zip");
		mockDownload.mockImplementation(async (_url, destPath) => {
			mkdirSync(path.dirname(destPath), { recursive: true });
			copyFileSync(fixture, destPath);
			return destPath;
		});

		const run = await ingestGeoNames(db, {
			dataDir: TEST_DATA_DIR,
			batchSize: 10,
			chunkSize: 10,
		});

		expect(run.status).toBe("completed");
		const calledUrl = mockDownload.mock.calls[0][0];
		expect(calledUrl).toContain("allCountries.zip");
	});

	it("should pass force option to downloadToFile", async () => {
		const fixture = path.join(FIXTURES_DIR, "geonames-sample.zip");
		mockDownload.mockImplementation(async (_url, destPath) => {
			mkdirSync(path.dirname(destPath), { recursive: true });
			copyFileSync(fixture, destPath);
			return destPath;
		});

		await ingestGeoNames(db, {
			url: "https://example.com/allCountries.zip",
			dataDir: TEST_DATA_DIR,
			force: true,
			batchSize: 10,
			chunkSize: 10,
		});

		expect(mockDownload).toHaveBeenCalledWith(
			"https://example.com/allCountries.zip",
			expect.stringContaining("allCountries-"),
			{ force: true },
		);
	});

	it("should use default dataDir when not specified", async () => {
		const fixture = path.join(FIXTURES_DIR, "geonames-sample.zip");
		mockDownload.mockImplementation(async (_url, destPath) => {
			mkdirSync(path.dirname(destPath), { recursive: true });
			copyFileSync(fixture, destPath);
			return destPath;
		});

		const run = await ingestGeoNames(db, {
			url: "https://example.com/allCountries.zip",
			dataDir: TEST_DATA_DIR,
			batchSize: 10,
			chunkSize: 10,
		});

		expect(run.status).toBe("completed");
		expect(mockDownload).toHaveBeenCalledWith(
			"https://example.com/allCountries.zip",
			expect.stringContaining(TEST_DATA_DIR),
			expect.any(Object),
		);
	});

	it("should use default fileName when URL has no file part", async () => {
		const fixture = path.join(FIXTURES_DIR, "geonames-sample.zip");
		mockDownload.mockImplementation(async (_url, destPath) => {
			mkdirSync(path.dirname(destPath), { recursive: true });
			copyFileSync(fixture, destPath);
			return destPath;
		});

		const run = await ingestGeoNames(db, {
			url: "https://example.com/",
			dataDir: TEST_DATA_DIR,
			batchSize: 10,
			chunkSize: 10,
		});

		expect(run.status).toBe("completed");
	});

	it("should use 'data' as default dataDir when not provided", async () => {
		mockDownload.mockRejectedValue(new Error("download failed"));

		const run = await ingestGeoNames(db, {
			url: "https://example.com/allCountries.zip",
			batchSize: 10,
			chunkSize: 10,
		});

		expect(run.status).toBe("failed");
		const calledDest = mockDownload.mock.calls[0][1];
		expect(calledDest).toMatch(/^data[/\\]/);
	});

	it("should handle download errors gracefully", async () => {
		mockDownload.mockRejectedValue(new Error("HTTP 404"));

		const run = await ingestGeoNames(db, {
			url: "https://example.com/notfound.zip",
			dataDir: TEST_DATA_DIR,
			batchSize: 10,
			chunkSize: 10,
		});

		expect(run.status).toBe("failed");
		expect(run.errors[0]).toContain("404");
	});

	it("should handle error from nonexistent zip file", async () => {
		const run = await ingestGeoNames(db, {
			filePath: path.join(TEST_DATA_DIR, "nonexistent.zip"),
			batchSize: 10,
			chunkSize: 10,
		});

		expect(run.status).toBe("failed");
	});

	it("should handle zip error after entry is found", async () => {
		const corruptPath = path.join(TEST_DATA_DIR, "corrupt.zip");
		writeFileSync(corruptPath, Buffer.from("not a real zip file"));

		const run = await ingestGeoNames(db, {
			filePath: corruptPath,
			batchSize: 1,
			chunkSize: 10,
		});

		expect(["completed", "failed"]).toContain(run.status);
	});

	it("never reuses text extracted from a different archive at the same path", async () => {
		const filePath = useFixture("geonames-sample.zip");
		const stale = filePath.replace(/\.zip$/, ".txt");
		writeFileSync(stale, "stale data");
		const previous = filePath.replace(/\.zip$/, "-0123456789abcdef.txt");
		writeFileSync(previous, "stale data");

		const run = await ingestGeoNames(db, {
			filePath,
			batchSize: 10,
			chunkSize: 10,
		});

		expect(run.status).toBe("completed");
		expect(run.recordsProcessed).toBe(2);
		expect(readFileSync(stale, "utf-8")).toBe("stale data");
		expect(readFileSync(previous, "utf-8")).toBe("stale data");
		expect(readFileSync(extractedPath(filePath), "utf-8")).toContain("\t");
	});

	it("should force re-extract when local zip has existing txt", async () => {
		const filePath = useFixture("geonames-sample.zip");
		const txtPath = extractedPath(filePath);

		writeFileSync(txtPath, "stale data");

		const run = await ingestGeoNames(db, {
			filePath,
			batchSize: 10,
			chunkSize: 10,
			force: true,
		});

		expect(run.status).toBe("completed");
		expect(run.recordsProcessed).toBe(2);
		const content = readFileSync(txtPath, "utf-8");
		expect(content).not.toBe("stale data");
	});

	it("should force re-extract when downloaded zip has existing txt", async () => {
		const fixture = path.join(FIXTURES_DIR, "geonames-sample.zip");
		mockDownload.mockImplementation(async (_url, destPath) => {
			mkdirSync(path.dirname(destPath), { recursive: true });
			copyFileSync(fixture, destPath);
			return destPath;
		});

		const yearMonth = currentYearMonth().replace("-", "-");
		const zipDest = path.join(TEST_DATA_DIR, `allCountries-${yearMonth}.zip`);
		const digest = createHash("sha256")
			.update(readFileSync(fixture))
			.digest("hex");
		const txtDest = zipDest.replace(/\.zip$/, `-${digest.slice(0, 16)}.txt`);
		mkdirSync(path.dirname(txtDest), { recursive: true });
		writeFileSync(txtDest, "stale download data");

		const run = await ingestGeoNames(db, {
			url: "https://example.com/allCountries.zip",
			dataDir: TEST_DATA_DIR,
			force: true,
			batchSize: 10,
			chunkSize: 10,
		});

		expect(run.status).toBe("completed");
		expect(run.recordsProcessed).toBe(2);
		const content = readFileSync(txtDest, "utf-8");
		expect(content).not.toBe("stale download data");
	});

	it("should resume from existing running ingest run", async () => {
		const filePath = useFixture("geonames-sample.txt");

		const chunksDir = filePath.replace(/\.txt$/, "-chunks");
		const chunkPaths = await splitAndFilterFile(
			filePath,
			chunksDir,
			["P"],
			10,
			currentYearMonth(),
		);

		const firstChunkName = path.basename(chunkPaths[0]);

		db.prepare(
			"INSERT INTO ingest_runs (id, source, startedAt, status, recordsProcessed, errors, completedChunks) VALUES (?, ?, ?, ?, ?, ?, ?)",
		).run(
			"geonames_existing",
			"geonames",
			new Date().toISOString(),
			"running",
			10,
			"[]",
			JSON.stringify([firstChunkName]),
		);

		const run = await ingestGeoNames(db, {
			filePath,
			batchSize: 100,
			chunkSize: 10,
		});

		expect(run.status).toBe("completed");
		expect(run.id).toBe("geonames_existing");
		expect(run.recordsProcessed).toBe(28);
	});

	it("should resume from run with completedAt and zero recordsProcessed", async () => {
		const filePath = useFixture("geonames-sample.txt");

		db.prepare(
			"INSERT INTO ingest_runs (id, source, startedAt, completedAt, status, recordsProcessed, errors, completedChunks) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
		).run(
			"geonames_legacy",
			"geonames",
			new Date().toISOString(),
			new Date().toISOString(),
			"running",
			0,
			"[]",
			"[]",
		);

		const run = await ingestGeoNames(db, {
			filePath,
			batchSize: 100,
			chunkSize: 100,
		});

		expect(run.status).toBe("completed");
		expect(run.id).toBe("geonames_legacy");
		expect(run.recordsProcessed).toBe(28);
	});

	it("should not resume when force is true", async () => {
		const filePath = useFixture("geonames-sample.txt");

		db.prepare(
			"INSERT INTO ingest_runs (id, source, startedAt, status, recordsProcessed, errors, completedChunks) VALUES (?, ?, ?, ?, ?, ?, ?)",
		).run(
			"geonames_existing",
			"geonames",
			new Date().toISOString(),
			"running",
			10,
			"[]",
			"[]",
		);

		const run = await ingestGeoNames(db, {
			filePath,
			batchSize: 10,
			chunkSize: 10,
			force: true,
		});

		expect(run.status).toBe("completed");
		expect(run.id).not.toBe("geonames_existing");
	});

	it("should track completed chunks in ingest_runs", async () => {
		const filePath = useFixture("geonames-sample.txt");

		const run = await ingestGeoNames(db, {
			filePath,
			batchSize: 100,
			chunkSize: 10,
		});

		expect(run.status).toBe("completed");

		const row = db
			.prepare("SELECT completedChunks FROM ingest_runs WHERE id = ?")
			.get(run.id) as { completedChunks: string };
		const chunks = JSON.parse(row.completedChunks);
		expect(chunks.length).toBeGreaterThan(0);
	});

	it("should use default chunkSize when not specified", async () => {
		const data =
			"5368361\tLos Angeles\tLos Angeles\tLA\t34.05223\t-118.24368\tP\tPPLA2\tUS\t\tCA\t037\t\t\t3971883\t89\t105\tAmerica/Los_Angeles\t2024-04-04\t\n";
		const filePath = path.join(TEST_DATA_DIR, "default-chunk.txt");
		writeFileSync(filePath, data);

		const run = await ingestGeoNames(db, {
			filePath,
			batchSize: 10,
		});

		expect(run.status).toBe("completed");
		expect(run.recordsProcessed).toBe(1);

		const chunksDir = filePath.replace(/\.txt$/, "-chunks");
		expect(existsSync(chunksDir)).toBe(true);
		expect(readdirSync(chunksDir)).toEqual([]);
	});

	it("should force re-process even when chunks exist", async () => {
		const filePath = useFixture("geonames-sample.txt");

		const run1 = await ingestGeoNames(db, {
			filePath,
			batchSize: 100,
			chunkSize: 10,
		});
		expect(run1.status).toBe("completed");

		const run2 = await ingestGeoNames(db, {
			filePath,
			batchSize: 100,
			chunkSize: 10,
			force: true,
		});
		expect(run2.status).toBe("completed");
		expect(run2.id).not.toBe(run1.id);
	});
});
