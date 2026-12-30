import { createHash } from "node:crypto";
import {
	copyFileSync,
	mkdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { close, open } from "../../src/db.js";
import {
	ingestPostalCodes,
	parsePostalCodeLine,
	processPostalFile,
} from "../../src/geonames/postal.js";

const TEST_DIR = path.resolve(import.meta.dirname, "../.test-data-postal");

/** Text is extracted beside an archive under a name derived from the archive digest. */
function extractedPath(zipPath: string): string {
	const digest = createHash("sha256")
		.update(readFileSync(zipPath))
		.digest("hex");
	return zipPath.replace(/\.zip$/, `-${digest.slice(0, 16)}.txt`);
}

describe("parsePostalCodeLine", () => {
	it("should parse a valid line", () => {
		const fields = [
			"US",
			"94043",
			"Mountain View",
			"California",
			"CA",
			"Santa Clara",
			"085",
			"",
			"",
			"37.3861",
			"-122.0839",
			"1",
		];
		const result = parsePostalCodeLine(fields);
		expect(result).toBeDefined();
		expect(result?.countryCode).toBe("US");
		expect(result?.postalCode).toBe("94043");
		expect(result?.placeName).toBe("Mountain View");
		expect(result?.admin1Code).toBe("CA");
		expect(result?.lat).toBeCloseTo(37.3861);
		expect(result?.lng).toBeCloseTo(-122.0839);
	});

	it("should return undefined for lines with fewer than 12 fields", () => {
		const fields = ["US", "94043", "Mountain View"];
		expect(parsePostalCodeLine(fields)).toBeUndefined();
	});

	it("should return undefined when postalCode is empty", () => {
		const fields = [
			"US",
			"",
			"Mountain View",
			"California",
			"CA",
			"",
			"",
			"",
			"",
			"37.3861",
			"-122.0839",
			"1",
		];
		expect(parsePostalCodeLine(fields)).toBeUndefined();
	});

	it("should return undefined when the coordinates are blank", () => {
		const fields = [
			"US",
			"94043",
			"Mountain View",
			"California",
			"CA",
			"",
			"",
			"",
			"",
			"",
			"",
			"1",
		];
		expect(parsePostalCodeLine(fields)).toBeUndefined();
	});

	it.each([
		["abc", "-122.0839"],
		["37.3861", ""],
		["91", "-122.0839"],
		["37.3861", "181"],
	])("throws for malformed coordinates %j, %j", (lat, lng) => {
		const fields = [
			"US",
			"94043",
			"Mountain View",
			"California",
			"CA",
			"",
			"",
			"",
			"",
			lat,
			lng,
			"1",
		];
		expect(() => parsePostalCodeLine(fields)).toThrow(
			`Invalid coordinates for postal code US 94043: "${lat}", "${lng}"`,
		);
	});

	it("skips a row without a postal code before looking at its coordinates", () => {
		const fields = [
			"US",
			"",
			"Mountain View",
			"California",
			"CA",
			"",
			"",
			"",
			"",
			"abc",
			"-122.0839",
			"1",
		];
		expect(parsePostalCodeLine(fields)).toBeUndefined();
	});

	it("should return undefined when both lat and lng are zero", () => {
		const fields = [
			"US",
			"00000",
			"Unknown",
			"",
			"",
			"",
			"",
			"",
			"",
			"0",
			"0",
			"1",
		];
		expect(parsePostalCodeLine(fields)).toBeUndefined();
	});

	it("should use empty string for a missing placeName", () => {
		const fields = [
			"US",
			"94043",
			"",
			"California",
			"CA",
			"",
			"",
			"",
			"",
			"37.3861",
			"-122.0839",
			"1",
		];
		const result = parsePostalCodeLine(fields);
		expect(result).toBeDefined();
		expect(result?.countryCode).toBe("US");
		expect(result?.placeName).toBe("");
	});

	it.each(["", "ZZ"])(
		"skips a row whose country is %j because estimates are looked up by country",
		(country) => {
			const fields = [
				country,
				"94043",
				"Mountain View",
				"California",
				"CA",
				"",
				"",
				"",
				"",
				"37.3861",
				"-122.0839",
				"1",
			];
			expect(parsePostalCodeLine(fields)).toBeUndefined();
		},
	);

	it.each(["us", "USA"])("throws for country code %j", (country) => {
		const fields = [
			country,
			"94043",
			"Mountain View",
			"California",
			"CA",
			"",
			"",
			"",
			"",
			"37.3861",
			"-122.0839",
			"1",
		];
		expect(() => parsePostalCodeLine(fields)).toThrow(
			`Invalid country code for postal code 94043: "${country}"`,
		);
	});

	it("should handle missing optional fields gracefully", () => {
		const fields = [
			"DE",
			"10115",
			"Berlin",
			"",
			"",
			"",
			"",
			"",
			"",
			"52.532",
			"13.388",
			"4",
		];
		const result = parsePostalCodeLine(fields);
		expect(result).toBeDefined();
		expect(result?.countryCode).toBe("DE");
		expect(result?.postalCode).toBe("10115");
		expect(result?.admin1Code).toBe("");
	});

	it("should allow lat=0 if lng is non-zero", () => {
		const fields = [
			"GH",
			"00233",
			"Accra",
			"",
			"",
			"",
			"",
			"",
			"",
			"0",
			"-0.2",
			"1",
		];
		const result = parsePostalCodeLine(fields);
		expect(result).toBeDefined();
		expect(result?.lat).toBe(0);
		expect(result?.lng).toBeCloseTo(-0.2);
	});
});

describe("processPostalFile", () => {
	let db: ReturnType<typeof open>;

	beforeEach(() => {
		mkdirSync(TEST_DIR, { recursive: true });
		db = open(":memory:");
	});

	afterEach(() => {
		if (db?.open) close(db);
		rmSync(TEST_DIR, { recursive: true, force: true });
	});

	it("should reject path traversal in filePath", async () => {
		await expect(processPostalFile(db, "../etc/passwd", 100)).rejects.toThrow(
			"Invalid file path",
		);
	});

	it("should process a TSV file and insert records", async () => {
		const content = [
			"US\t94043\tMountain View\tCalifornia\tCA\tSanta Clara\t085\t\t\t37.3861\t-122.0839\t1",
			"US\t94041\tMountain View\tCalifornia\tCA\tSanta Clara\t085\t\t\t37.3942\t-122.0908\t1",
			"DE\t10115\tBerlin\tBerlin\tBE\t\t\t\t\t52.532\t13.388\t4",
		].join("\n");
		const filePath = path.join(TEST_DIR, "postal.txt");
		writeFileSync(filePath, content);

		const count = await processPostalFile(db, filePath, 100);
		expect(count).toBe(3);

		const rows = db
			.prepare("SELECT * FROM geonames_postal_codes")
			.all() as Record<string, unknown>[];
		expect(rows).toHaveLength(3);
		expect(rows[0].countryCode).toBe("US");
		expect(rows[0].postalCode).toBe("94043");
	});

	it("should skip comment lines and empty lines", async () => {
		const content = [
			"# This is a comment",
			"",
			"US\t94043\tMountain View\tCalifornia\tCA\tSanta Clara\t085\t\t\t37.3861\t-122.0839\t1",
		].join("\n");
		const filePath = path.join(TEST_DIR, "postal-comments.txt");
		writeFileSync(filePath, content);

		const count = await processPostalFile(db, filePath, 100);
		expect(count).toBe(1);
	});

	it("should skip lines with invalid data", async () => {
		const content = [
			"US\t94043\tMountain View\tCalifornia\tCA\tSanta Clara\t085\t\t\t37.3861\t-122.0839\t1",
			"US\t\tNoPostalCode\t\t\t\t\t\t\t37.0\t-122.0\t1",
			"short line",
		].join("\n");
		const filePath = path.join(TEST_DIR, "postal-invalid.txt");
		writeFileSync(filePath, content);

		const count = await processPostalFile(db, filePath, 100);
		expect(count).toBe(1);
	});

	it("should log progress at 50000 records", async () => {
		const lines = [];
		for (let i = 0; i < 50001; i++) {
			lines.push(
				`US\t${String(10000 + i)}\tCity${i}\tState\tST\t\t\t\t\t${37 + (i % 100) * 0.01}\t${-122 + (i % 100) * 0.01}\t1`,
			);
		}

		const filePath = path.join(TEST_DIR, "postal-large.txt");
		writeFileSync(filePath, lines.join("\n"));

		const count = await processPostalFile(db, filePath, 5000);
		expect(count).toBe(50001);
	});

	it("should handle batching correctly", async () => {
		const lines = [];
		for (let i = 0; i < 15; i++) {
			lines.push(
				`US\t${String(90000 + i)}\tCity${i}\tState\tST\t\t\t\t\t${37 + i * 0.01}\t${-122 + i * 0.01}\t1`,
			);
		}

		const filePath = path.join(TEST_DIR, "postal-batch.txt");
		writeFileSync(filePath, lines.join("\n"));

		const count = await processPostalFile(db, filePath, 5);
		expect(count).toBe(15);

		const rows = db
			.prepare("SELECT COUNT(*) as cnt FROM geonames_postal_codes")
			.get() as Record<string, number>;
		expect(rows.cnt).toBe(15);
	});
});

describe("ingestPostalCodes", () => {
	let db: ReturnType<typeof open>;

	it.each(["empty", "read", "staging", "promotion"])(
		"preserves live rows after %s failure and permits a clean retry",
		async (failure) => {
			db.prepare(
				"INSERT INTO geonames_postal_codes (countryCode, postalCode, placeName, lat, lng) VALUES ('US', 'old', 'Old place', 37, -122)",
			).run();
			const original = db.prepare("SELECT * FROM geonames_postal_codes").all();
			const filePath = path.join(TEST_DIR, "replacement.txt");
			const content = ["new1", "new2"]
				.map((code) => `US\t${code}\tNew place\tState\tST\t\t\t\t\t38\t-121\t1`)
				.join("\n");
			if (failure !== "read")
				writeFileSync(filePath, failure === "empty" ? "" : content);
			if (failure === "staging") {
				const exec = db.exec.bind(db);
				vi.spyOn(db, "exec").mockImplementation((sql) => {
					const result = exec(sql);
					if (sql.startsWith("CREATE TEMP TABLE geonames_postal_refresh")) {
						exec(
							"CREATE TEMP TRIGGER fail_staging BEFORE INSERT ON geonames_postal_refresh WHEN NEW.postalCode = 'new2' BEGIN SELECT RAISE(ABORT, 'staging failure'); END",
						);
					}
					return result;
				});
			}
			if (failure === "promotion") {
				db.exec(
					"CREATE TRIGGER fail_promotion BEFORE INSERT ON geonames_postal_codes WHEN NEW.postalCode = 'new2' BEGIN SELECT RAISE(ABORT, 'promotion failure'); END",
				);
			}
			const run = await ingestPostalCodes(db, {
				filePath,
				force: true,
				batchSize: 1,
			});
			expect(run.status).toBe("failed");
			expect(run.errors).toHaveLength(1);
			expect(db.prepare("SELECT * FROM geonames_postal_codes").all()).toEqual(
				original,
			);
			expect(
				db
					.prepare(
						"SELECT name FROM sqlite_temp_master WHERE name = 'geonames_postal_refresh'",
					)
					.all(),
			).toEqual([]);
			vi.restoreAllMocks();
			if (failure === "promotion") db.exec("DROP TRIGGER fail_promotion");
			writeFileSync(filePath, content);
			const retry = await ingestPostalCodes(db, {
				filePath,
				force: true,
				batchSize: 1,
			});
			expect(retry.status).toBe("completed");
			expect(retry.recordsProcessed).toBe(2);
			expect(
				db
					.prepare(
						"SELECT postalCode FROM geonames_postal_codes ORDER BY postalCode",
					)
					.all(),
			).toEqual([{ postalCode: "new1" }, { postalCode: "new2" }]);
			expect(
				db
					.prepare(
						"SELECT name FROM sqlite_master WHERE name = 'idx_postal_country_lat_lng'",
					)
					.get(),
			).toBeDefined();
		},
	);

	it("preserves extracted data and existing postal rows when forced extraction fails", async () => {
		const zipPath = path.join(TEST_DIR, "broken.zip");
		writeFileSync(zipPath, "not a ZIP archive");
		const txtPath = extractedPath(zipPath);
		const content =
			"US\t94043\tMountain View\tCalifornia\tCA\tSanta Clara\t085\t\t\t37.3861\t-122.0839\t1";
		writeFileSync(txtPath, content);
		await processPostalFile(db, txtPath, 10);
		const run = await ingestPostalCodes(db, { filePath: zipPath, force: true });
		expect(run.status).toBe("failed");
		expect(readFileSync(txtPath, "utf8")).toBe(content);
		expect(
			db.prepare("SELECT postalCode FROM geonames_postal_codes").all(),
		).toEqual([{ postalCode: "94043" }]);
	});

	beforeEach(() => {
		mkdirSync(TEST_DIR, { recursive: true });
		db = open(":memory:");
	});

	afterEach(() => {
		if (db?.open) close(db);
		rmSync(TEST_DIR, { recursive: true, force: true });
		vi.restoreAllMocks();
	});

	it("should ingest from a file path", async () => {
		const content = [
			"US\t94043\tMountain View\tCalifornia\tCA\tSanta Clara\t085\t\t\t37.3861\t-122.0839\t1",
			"DE\t10115\tBerlin\tBerlin\tBE\t\t\t\t\t52.532\t13.388\t4",
		].join("\n");
		const filePath = path.join(TEST_DIR, "postal.txt");
		writeFileSync(filePath, content);

		const run = await ingestPostalCodes(db, { filePath });

		expect(run.status).toBe("completed");
		expect(run.recordsProcessed).toBe(2);
		expect(run.errors).toEqual([]);
	});

	it("should record run in ingest_runs table", async () => {
		const content =
			"US\t94043\tMountain View\tCalifornia\tCA\tSanta Clara\t085\t\t\t37.3861\t-122.0839\t1";
		const filePath = path.join(TEST_DIR, "postal-run.txt");
		writeFileSync(filePath, content);

		const run = await ingestPostalCodes(db, { filePath });

		const dbRun = db
			.prepare("SELECT * FROM ingest_runs WHERE id = ?")
			.get(run.id) as Record<string, unknown>;
		expect(dbRun).toBeDefined();
		expect(dbRun.source).toBe("geonames_postal");
		expect(dbRun.status).toBe("completed");
	});

	it("should handle errors and record failed status", async () => {
		const run = await ingestPostalCodes(db, {
			filePath: "/nonexistent/file.txt",
		});

		expect(run.status).toBe("failed");
		expect(run.errors.length).toBeGreaterThan(0);
	});

	it("fails with the line number when a row has malformed coordinates", async () => {
		const filePath = path.join(TEST_DIR, "bad-coordinates.txt");
		writeFileSync(
			filePath,
			[
				"US\t94043\tMountain View\tCalifornia\tCA\tSanta Clara\t085\t\t\t37.3861\t-122.0839\t1",
				"# comment",
				"DE\t10115\tBerlin\tBerlin\tBE\t\t\t\t\tabc\t13.388\t4",
			].join("\n"),
		);
		await expect(processPostalFile(db, filePath, 10)).rejects.toThrow(
			`${filePath}:3: Invalid coordinates for postal code DE 10115: "abc", "13.388"`,
		);

		const run = await ingestPostalCodes(db, { filePath });
		expect(run.status).toBe("failed");
		expect(run.errors).toEqual([
			`${filePath}:3: Invalid coordinates for postal code DE 10115: "abc", "13.388"`,
		]);
	});

	it("should ingest from a zip file path", async () => {
		const zipPath = path.join(TEST_DIR, "postal-sample.zip");
		copyFileSync(
			path.resolve(import.meta.dirname, "../fixtures/postal-sample.zip"),
			zipPath,
		);

		const run = await ingestPostalCodes(db, { filePath: zipPath });

		expect(run.status).toBe("completed");
		expect(run.recordsProcessed).toBe(2);
		expect(readFileSync(extractedPath(zipPath), "utf8")).toContain("\t");
	});

	it("should force re-extract when txt already exists from zip", async () => {
		const zipPath = path.join(TEST_DIR, "postal-sample.zip");
		copyFileSync(
			path.resolve(import.meta.dirname, "../fixtures/postal-sample.zip"),
			zipPath,
		);
		// Pre-create the txt file so forced extraction must replace it.
		const txtPath = extractedPath(zipPath);
		writeFileSync(txtPath, "stale data");

		const run = await ingestPostalCodes(db, {
			filePath: zipPath,
			force: true,
		});
		expect(run.status).toBe("completed");
		expect(run.recordsProcessed).toBe(2);
		expect(readFileSync(txtPath, "utf8")).not.toBe("stale data");
	});

	it("should clear existing data when force is true", async () => {
		const content =
			"US\t94043\tMountain View\tCalifornia\tCA\tSanta Clara\t085\t\t\t37.3861\t-122.0839\t1";
		const filePath = path.join(TEST_DIR, "postal-force.txt");
		writeFileSync(filePath, content);

		await ingestPostalCodes(db, { filePath });
		const firstCount = (
			db
				.prepare("SELECT COUNT(*) as cnt FROM geonames_postal_codes")
				.get() as Record<string, number>
		).cnt;
		expect(firstCount).toBe(1);

		await ingestPostalCodes(db, { filePath, force: true });
		const secondCount = (
			db
				.prepare("SELECT COUNT(*) as cnt FROM geonames_postal_codes")
				.get() as Record<string, number>
		).cnt;
		expect(secondCount).toBe(1);
	});
});
