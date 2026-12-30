import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../src/download.js", () => ({
	downloadToFile: vi.fn(),
}));

vi.mock("./../../src/geonames/ingest.js", async (importOriginal) => {
	const original =
		await importOriginal<typeof import("../../src/geonames/ingest.js")>();
	return {
		...original,
		extractIfZip: vi.fn(original.extractIfZip),
	};
});

const { downloadToFile } = await import("../../src/download.js");
const { extractIfZip } = await import("../../src/geonames/ingest.js");
const { ingestPostalCodes } = await import("../../src/geonames/postal.js");

import { close, open } from "../../src/db.js";

const TEST_DIR = path.resolve(import.meta.dirname, "../.test-data-postal-dl");

const now = new Date();
const yearMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;

describe("ingestPostalCodes with URL download", () => {
	let db: ReturnType<typeof open>;

	beforeEach(() => {
		mkdirSync(TEST_DIR, { recursive: true });
		db = open(":memory:");
		vi.clearAllMocks();
	});

	afterEach(() => {
		if (db?.open) close(db);
		rmSync(TEST_DIR, { recursive: true, force: true });
	});

	it("should download and process a non-zip URL", async () => {
		// resolvePostalInput constructs: postal-<basename>-<yearMonth>.<ext>
		// For URL "https://example.com/postal.txt" -> postal-postal-YYYY-MM.txt
		vi.mocked(downloadToFile).mockImplementation(async (_url, dest) => {
			writeFileSync(
				dest as string,
				"US\t94043\tMountain View\tCalifornia\tCA\tSanta Clara\t085\t\t\t37.3861\t-122.0839\t1",
			);
			return dest as string;
		});

		const run = await ingestPostalCodes(db, {
			url: "https://example.com/postal.txt",
			dataDir: TEST_DIR,
		});

		expect(run.status).toBe("completed");
		expect(run.recordsProcessed).toBe(1);
		expect(downloadToFile).toHaveBeenCalledOnce();
	});

	it("should download and extract a zip URL", async () => {
		vi.mocked(downloadToFile).mockImplementation(async (_url, dest) => {
			writeFileSync(dest as string, "fake-zip");
			return dest as string;
		});

		vi.mocked(extractIfZip).mockImplementation(async (zip) => {
			const dest = zip.replace(/\.zip$/, ".txt");
			writeFileSync(
				dest,
				"DE\t10115\tBerlin\tBerlin\tBE\t\t\t\t\t52.532\t13.388\t4",
			);
			return dest;
		});

		const run = await ingestPostalCodes(db, {
			url: "https://download.geonames.org/export/zip/allCountries.zip",
			dataDir: TEST_DIR,
		});

		expect(run.status).toBe("completed");
		expect(run.recordsProcessed).toBe(1);
		expect(extractIfZip).toHaveBeenCalledOnce();
	});

	it("should force re-extract when txt exists for zip URL", async () => {
		const expectedZip = path.join(
			TEST_DIR,
			`postal-allCountries-${yearMonth}.zip`,
		);
		const expectedTxt = expectedZip.replace(/\.zip$/, ".txt");

		// Pre-create the txt file so forced extraction must replace it.
		writeFileSync(expectedTxt, "stale data");

		vi.mocked(downloadToFile).mockImplementation(async (_url, dest) => {
			writeFileSync(dest as string, "fake-zip");
			return dest as string;
		});

		vi.mocked(extractIfZip).mockImplementation(async (zip) => {
			const dest = zip.replace(/\.zip$/, ".txt");
			writeFileSync(
				dest,
				"US\t94043\tMountain View\tCalifornia\tCA\tSanta Clara\t085\t\t\t37.3861\t-122.0839\t1",
			);
			return dest;
		});

		const run = await ingestPostalCodes(db, {
			url: "https://download.geonames.org/export/zip/allCountries.zip",
			dataDir: TEST_DIR,
			force: true,
		});

		expect(run.status).toBe("completed");
		expect(run.recordsProcessed).toBe(1);
		expect(extractIfZip).toHaveBeenCalledWith(
			expectedZip,
			expect.stringMatching(/^[a-f0-9]{64}$/),
			true,
		);
	});

	it("should record non-Error throws as string in errors", async () => {
		vi.mocked(downloadToFile).mockImplementation(async () => {
			throw "network gone";
		});

		const run = await ingestPostalCodes(db, {
			url: "https://example.com/postal.zip",
			dataDir: TEST_DIR,
		});

		expect(run.status).toBe("failed");
		expect(run.errors[0]).toBe("network gone");
	});

	it("should use 'data' as default dataDir when not provided", async () => {
		vi.mocked(downloadToFile).mockRejectedValue(new Error("download failed"));

		const run = await ingestPostalCodes(db, {
			url: "https://example.com/postal.zip",
			// no dataDir — should default to "data"
		});

		expect(run.status).toBe("failed");
		const calledDest = vi.mocked(downloadToFile).mock.calls[0][1];
		expect(calledDest).toMatch(/^data[/\\]/);
	});

	it("should use 'allCountries.zip' as fallback filename when URL has empty path", async () => {
		vi.mocked(downloadToFile).mockRejectedValue(new Error("download failed"));

		const run = await ingestPostalCodes(db, {
			url: "https://example.com/", // .pop() returns "" → fallback filename used
			dataDir: TEST_DIR,
		});

		expect(run.status).toBe("failed");
		const calledDest = vi.mocked(downloadToFile).mock.calls[0][1];
		expect(calledDest).toContain("allCountries");
	});

	it("should use DEFAULT_URL when no url option is provided", async () => {
		vi.mocked(downloadToFile).mockRejectedValue(new Error("download failed"));

		const run = await ingestPostalCodes(db, {
			dataDir: TEST_DIR,
			// no url — triggers options?.url ?? DEFAULT_URL
		});

		expect(run.status).toBe("failed");
		const calledUrl = vi.mocked(downloadToFile).mock.calls[0][0];
		expect(calledUrl).toContain("allCountries.zip");
	});
});
