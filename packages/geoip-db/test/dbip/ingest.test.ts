import { copyFileSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../src/download.js", () => ({
	downloadToFile: vi.fn(),
}));

import { getDbipCsvStream, parseDbipRow } from "../../src/dbip/ingest.js";
import { downloadToFile } from "../../src/download.js";

const mockDownload = vi.mocked(downloadToFile);
const TEST_DATA_DIR = path.resolve(import.meta.dirname, "../.test-data-dbip");
const FIXTURES_DIR = path.resolve(import.meta.dirname, "../fixtures");

const testRunId = "test_run";

describe("parseDbipRow", () => {
	it("should parse an IPv4 row", () => {
		const row = [
			"1.0.0.0",
			"1.0.0.255",
			"OC",
			"AU",
			"Queensland",
			"Brisbane",
			"-27.4679",
			"153.0281",
		];
		const result = parseDbipRow(row, testRunId);
		expect(result).toBeDefined();
		expect(result?.type).toBe("v4");
		expect(result?.doc.start).toBe(16777216);
		expect(result?.doc.end).toBe(16777471);
		expect(result?.doc.country).toBe("AU");
		expect(result?.doc.city).toBe("Brisbane");
		expect(result?.doc.runId).toBe(testRunId);
	});

	it("should parse an IPv6 row", () => {
		const row = [
			"2001:200::",
			"2001:200:ffff:ffff:ffff:ffff:ffff:ffff",
			"AS",
			"JP",
			"Tokyo",
			"Tokyo",
			"35.6895",
			"139.6917",
		];
		const result = parseDbipRow(row, testRunId);
		expect(result).toBeDefined();
		expect(result?.type).toBe("v6");
		expect(Buffer.isBuffer(result?.doc.startBin)).toBe(true);
		expect(Buffer.isBuffer(result?.doc.endBin)).toBe(true);
		expect(result?.doc.startBin?.length).toBe(16);
		expect(result?.doc.country).toBe("JP");
	});

	it("should return undefined for rows with less than 8 columns", () => {
		const row = ["1.0.0.0", "1.0.0.255", "OC"];
		expect(parseDbipRow(row, testRunId)).toBeUndefined();
	});

	it.each([
		["192.0.2.255", "192.0.2.0"],
		["2001:db8::2", "2001:db8::1"],
		["192.0.2.0", "2001:db8::1"],
		["2001:db8::1", "192.0.2.0"],
		["192.0.2.0", "invalid"],
		["invalid", "192.0.2.255"],
		["2001:db8::1", "invalid"],
		["invalid", "2001:db8::2"],
		["192.0.2.0", "192.0.2.256"],
		["192.0.2.0", "192.0.2.01"],
		["2001:db8::1", "2001:db8::gggg"],
		["2001:db8::1", "2001:db8::2%eth0"],
	])("rejects invalid or reversed endpoints %s–%s", (start, end) => {
		expect(
			parseDbipRow([start, end, "", "US", "", "", "0", "0"], testRunId),
		).toBeUndefined();
	});

	it.each([
		["0.0.0.0", "255.255.255.255", "v4"],
		["192.0.2.1", "192.0.2.1", "v4"],
		["::", "ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff", "v6"],
		["2001:db8::1", "2001:db8::1", "v6"],
		["2001:db8::1", "2001:db8::2", "v6"],
		["::ffff:192.0.2.1", "::ffff:192.0.2.2", "v6"],
	])("accepts ordered endpoints %s–%s as %s", (start, end, type) => {
		expect(
			parseDbipRow([start, end, "", "US", "", "", "0", "0"], testRunId)?.type,
		).toBe(type);
	});

	it("should handle missing location fields", () => {
		const row = ["1.0.0.0", "1.0.0.255", "", "", "", "", "", ""];
		const result = parseDbipRow(row, testRunId);
		expect(result).toBeDefined();
		expect(result?.doc.region).toBe("");
		expect(result?.doc.city).toBe("");
		expect(result?.doc.lat).toBe(0);
		expect(result?.doc.lng).toBe(0);
		expect(result?.doc.postalCode).toBe("");
		expect(result?.doc.timezone).toBe("");
		expect(result?.doc.geonameId).toBe(0);
	});

	it.each([
		["95", "10"],
		["-91", "10"],
		["10", "181"],
		["10", "-181"],
		["abc", "10"],
		["37.5N", "10"],
		["10", ""],
		["", "10"],
	])("should return undefined for invalid coordinates %s, %s", (lat, lng) => {
		const row = ["1.0.0.0", "1.0.0.255", "OC", "AU", "", "", lat, lng];
		expect(parseDbipRow(row, testRunId)).toBeUndefined();
	});

	it.each(["us", "USA", "United States", "U"])(
		"should return undefined for country code %j",
		(country) => {
			const row = ["1.0.0.0", "1.0.0.255", "NA", country, "", "", "10", "10"];
			expect(parseDbipRow(row, testRunId)).toBeUndefined();
		},
	);

	it.each(["ZZ", "None"])(
		"should store the unknown-country marker %j as an empty country",
		(country) => {
			const row = ["1.0.0.0", "1.0.0.255", "", country, "", "", "10", "10"];
			expect(parseDbipRow(row, testRunId)?.doc.country).toBe("");
		},
	);

	it("should keep explicit zero coordinates and signed decimals", () => {
		const zero = parseDbipRow(
			["1.0.0.0", "1.0.0.255", "", "", "", "", "0", "0"],
			testRunId,
		);
		expect(zero?.doc).toMatchObject({ lat: 0, lng: 0 });
		const signed = parseDbipRow(
			["1.0.0.0", "1.0.0.255", "", "", "", "", "+37.5", "-0.5"],
			testRunId,
		);
		expect(signed?.doc).toMatchObject({ lat: 37.5, lng: -0.5 });
	});

	it("should return undefined for invalid IP addresses", () => {
		const row = [
			"invalid",
			"also_invalid",
			"NA",
			"US",
			"CA",
			"LA",
			"34",
			"-118",
		];
		expect(parseDbipRow(row, testRunId)).toBeUndefined();
	});

	it("should store updatedAt as unix epoch seconds", () => {
		const row = [
			"8.8.8.0",
			"8.8.8.255",
			"NA",
			"US",
			"CA",
			"MV",
			"37.386",
			"-122.0838",
		];
		const result = parseDbipRow(row, testRunId);
		expect(typeof result?.doc.updatedAt).toBe("number");
		expect(result?.doc.updatedAt).toBeGreaterThan(0);
	});

	it("should handle rows with empty country field", () => {
		const row = ["1.0.0.0", "1.0.0.255", "", "", "", "", "0", "0"];
		const result = parseDbipRow(row, testRunId);
		expect(result).toBeDefined();
		expect(result?.doc.country).toBe("");
	});

	it("should use empty strings for missing IPv6 country/region/city", () => {
		const row = [
			"2001:200::",
			"2001:200:ffff:ffff:ffff:ffff:ffff:ffff",
			"",
			"", // empty country
			"", // empty region
			"", // empty city
			"0",
			"0",
		];
		const result = parseDbipRow(row, testRunId);
		expect(result).toBeDefined();
		expect(result?.type).toBe("v6");
		expect(result?.doc.country).toBe("");
		expect(result?.doc.region).toBe("");
		expect(result?.doc.city).toBe("");
	});

	it("should set runId from parameter", () => {
		const row = [
			"2001:200::",
			"2001:200:ffff:ffff:ffff:ffff:ffff:ffff",
			"AS",
			"JP",
			"Tokyo",
			"Tokyo",
			"35.6895",
			"139.6917",
		];
		const result = parseDbipRow(row, "custom_run_123");
		expect(result?.doc.runId).toBe("custom_run_123");
	});
});

describe("getDbipCsvStream", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mkdirSync(TEST_DATA_DIR, { recursive: true });
	});

	afterEach(() => {
		vi.restoreAllMocks();
		rmSync(TEST_DATA_DIR, { recursive: true, force: true });
	});

	it("should return a stream from a local CSV file", async () => {
		const filePath = path.resolve(FIXTURES_DIR, "dbip-sample.csv");
		const stream = await getDbipCsvStream({ filePath });
		expect(stream).toBeDefined();
		// Consume the stream to verify it works
		const chunks: Buffer[] = [];
		for await (const chunk of stream) {
			chunks.push(Buffer.from(chunk as string));
		}
		expect(chunks.length).toBeGreaterThan(0);
	});

	it("should return a stream from a gzipped local file", async () => {
		const filePath = path.resolve(FIXTURES_DIR, "dbip-sample-small.csv.gz");
		const stream = await getDbipCsvStream({ filePath });
		expect(stream).toBeDefined();
		const chunks: Buffer[] = [];
		for await (const chunk of stream) {
			chunks.push(Buffer.from(chunk as string));
		}
		expect(chunks.length).toBeGreaterThan(0);
	});

	async function consume(stream: NodeJS.ReadableStream): Promise<void> {
		for await (const _ of stream) {
			// Drain so stream failures surface here.
		}
	}

	it("rejects a corrupt gzipped file instead of crashing", async () => {
		const filePath = path.join(TEST_DATA_DIR, "corrupt.csv.gz");
		writeFileSync(filePath, "not gzip data");
		const stream = await getDbipCsvStream({ filePath });
		await expect(consume(stream)).rejects.toThrow("incorrect header check");
	});

	it("forwards read failures through the decompressor", async () => {
		const filePath = path.join(TEST_DATA_DIR, "directory.csv.gz");
		mkdirSync(filePath);
		const stream = await getDbipCsvStream({ filePath });
		await expect(consume(stream)).rejects.toThrow("EISDIR");
	});

	it("should throw for file not found", async () => {
		await expect(
			getDbipCsvStream({
				filePath: path.join(TEST_DATA_DIR, "nonexistent.csv"),
			}),
		).rejects.toThrow("File not found");
	});

	it("should download and return a stream from gz URL", async () => {
		const fixture = path.join(FIXTURES_DIR, "dbip-sample-small.csv.gz");
		mockDownload.mockImplementation(async (_url, destPath) => {
			mkdirSync(path.dirname(destPath), { recursive: true });
			copyFileSync(fixture, destPath);
			return destPath;
		});

		const stream = await getDbipCsvStream({
			url: "https://example.com/dbip-city-lite-2026-02.csv.gz",
			dataDir: TEST_DATA_DIR,
		});
		expect(stream).toBeDefined();
		expect(mockDownload).toHaveBeenCalledWith(
			"https://example.com/dbip-city-lite-2026-02.csv.gz",
			path.join(TEST_DATA_DIR, "dbip-city-lite-2026-02.csv.gz"),
			{ force: undefined },
		);
		// Consume to avoid unhandled stream errors
		for await (const _ of stream) {
			/* drain */
		}
	});

	it("should download and return a stream from non-gz URL", async () => {
		const data =
			"1.0.0.0,1.0.0.255,OC,AU,Queensland,Brisbane,-27.4679,153.0281\n";
		mockDownload.mockImplementation(async (_url, destPath) => {
			mkdirSync(path.dirname(destPath), { recursive: true });
			writeFileSync(destPath, data);
			return destPath;
		});

		const stream = await getDbipCsvStream({
			url: "https://example.com/data.csv",
			dataDir: TEST_DATA_DIR,
		});
		expect(stream).toBeDefined();
		// Consume to avoid unhandled stream errors
		for await (const _ of stream) {
			/* drain */
		}
	});

	it("should use default URL when no url or filePath provided", async () => {
		const data =
			"1.0.0.0,1.0.0.255,OC,AU,Queensland,Brisbane,-27.4679,153.0281\n";
		const compressed = gzipSync(Buffer.from(data));

		mockDownload.mockImplementation(async (_url, destPath) => {
			mkdirSync(path.dirname(destPath), { recursive: true });
			writeFileSync(destPath, compressed);
			return destPath;
		});

		const stream = await getDbipCsvStream({ dataDir: TEST_DATA_DIR });
		expect(stream).toBeDefined();
		const calledUrl = mockDownload.mock.calls[0][0];
		expect(calledUrl).toContain("dbip-city-lite-");
		expect(calledUrl).toMatch(/\.csv\.gz$/);
		// Consume to avoid unhandled stream errors
		for await (const _ of stream) {
			/* drain */
		}
	});

	it("should use default fileName when URL has no file part", async () => {
		const data =
			"1.0.0.0,1.0.0.255,OC,AU,Queensland,Brisbane,-27.4679,153.0281\n";
		const compressed = gzipSync(Buffer.from(data));

		mockDownload.mockImplementation(async (_url, destPath) => {
			mkdirSync(path.dirname(destPath), { recursive: true });
			writeFileSync(destPath, compressed);
			return destPath;
		});

		const stream = await getDbipCsvStream({
			url: "https://example.com/",
			dataDir: TEST_DATA_DIR,
		});
		expect(stream).toBeDefined();
		expect(mockDownload).toHaveBeenCalledWith(
			"https://example.com/",
			path.join(TEST_DATA_DIR, "dbip-city-lite.csv.gz"),
			{ force: undefined },
		);
		// Consume to avoid unhandled stream errors
		for await (const _ of stream) {
			/* drain */
		}
	});

	it("should use 'data' as default dataDir when not provided", async () => {
		const data =
			"1.0.0.0,1.0.0.255,OC,AU,Queensland,Brisbane,-27.4679,153.0281\n";
		let capturedDest = "";
		mockDownload.mockImplementation(async (_url, destPath) => {
			capturedDest = destPath;
			mkdirSync(path.dirname(destPath), { recursive: true });
			writeFileSync(destPath, data);
			return destPath;
		});

		const stream = await getDbipCsvStream({
			url: "https://example.com/test.csv",
		});
		expect(capturedDest).toMatch(/^data[/\\]/);
		for await (const _ of stream) {
			/* drain */
		}
		rmSync("data", { recursive: true, force: true });
	});

	it("should pass force option to downloadToFile", async () => {
		const fixture = path.join(FIXTURES_DIR, "dbip-sample-small.csv.gz");
		mockDownload.mockImplementation(async (_url, destPath) => {
			mkdirSync(path.dirname(destPath), { recursive: true });
			copyFileSync(fixture, destPath);
			return destPath;
		});

		const stream = await getDbipCsvStream({
			url: "https://example.com/dbip-city-lite-2026-02.csv.gz",
			dataDir: TEST_DATA_DIR,
			force: true,
		});

		expect(mockDownload).toHaveBeenCalledWith(
			"https://example.com/dbip-city-lite-2026-02.csv.gz",
			path.join(TEST_DATA_DIR, "dbip-city-lite-2026-02.csv.gz"),
			{ force: true },
		);
		// Consume to avoid unhandled stream errors
		for await (const _ of stream) {
			/* drain */
		}
	});
});
