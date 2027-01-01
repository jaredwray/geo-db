import { existsSync, mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { close, getDbPath, initSchema, open } from "../src/db.js";

const TEST_DATA_DIR = path.resolve(import.meta.dirname, ".test-data-db");

describe("open and close", () => {
	beforeEach(() => {
		mkdirSync(TEST_DATA_DIR, { recursive: true });
	});

	afterEach(() => {
		rmSync(TEST_DATA_DIR, { recursive: true, force: true });
	});

	it("should open an in-memory database", () => {
		const db = open(":memory:");
		expect(db).toBeDefined();
		expect(db.open).toBe(true);
		close(db);
		expect(db.open).toBe(false);
	});

	it("should open a file-based database", () => {
		const dbPath = path.join(TEST_DATA_DIR, "test.db");
		const db = open(dbPath);
		expect(existsSync(dbPath)).toBe(true);
		close(db);
	});

	it("adds recordsSkipped to an ingest_runs table created before the column existed", () => {
		const dbPath = path.join(TEST_DATA_DIR, "legacy.db");
		const legacy = new Database(dbPath);
		legacy.exec(
			"CREATE TABLE ingest_runs (id TEXT PRIMARY KEY, source TEXT NOT NULL, startedAt TEXT NOT NULL, completedAt TEXT, status TEXT NOT NULL DEFAULT 'running', recordsProcessed INTEGER NOT NULL DEFAULT 0, errors TEXT NOT NULL DEFAULT '[]', completedChunks TEXT NOT NULL DEFAULT '[]')",
		);
		legacy
			.prepare(
				"INSERT INTO ingest_runs (id, source, startedAt, status) VALUES ('old', 'geonames', '2026-01-01T00:00:00.000Z', 'completed')",
			)
			.run();
		legacy.close();

		for (let attempt = 0; attempt < 2; attempt++) {
			const db = open(dbPath);
			const columns = db.prepare("PRAGMA table_info(ingest_runs)").all() as {
				name: string;
			}[];
			expect(columns.map((column) => column.name)).toContain("recordsSkipped");
			expect(
				db
					.prepare("SELECT recordsSkipped FROM ingest_runs WHERE id = 'old'")
					.get(),
			).toEqual({ recordsSkipped: 0 });
			close(db);
		}
	});

	it("adds timezone to a geonames_places table created before the column existed", () => {
		const dbPath = path.join(TEST_DATA_DIR, "legacy-places.db");
		const legacy = open(dbPath);
		legacy.exec(
			"ALTER TABLE geonames_places DROP COLUMN timezone; INSERT INTO geonames_places VALUES (1, 'US', 'CA', 'Old', 1, 2, 3, 'old', 'old')",
		);
		close(legacy);
		const db = open(dbPath);
		expect(db.prepare("SELECT timezone FROM geonames_places").all()).toEqual([
			{ timezone: "" },
		]);
		close(db);
	});

	it("moves the rows of the first geonames_place_alternates table to the current table", () => {
		const dbPath = path.join(TEST_DATA_DIR, "first-alternates.db");
		const first = open(dbPath);
		// The first form had the country in each row and in the key.
		first.exec(
			`DROP TABLE geonames_place_alternates;
			 CREATE TABLE geonames_place_alternates (countryCode TEXT NOT NULL, nameKey TEXT NOT NULL, geonameId INTEGER NOT NULL, PRIMARY KEY (countryCode, nameKey, geonameId)) WITHOUT ROWID;
			 INSERT INTO geonames_place_alternates VALUES ('US', 'new york', 5128581), ('CA', 'new york', 5128581), ('US', 'nyc', 5128581)`,
		);
		close(first);

		for (let attempt = 0; attempt < 2; attempt++) {
			const db = open(dbPath);
			expect(
				db
					.prepare(
						"SELECT * FROM geonames_place_alternates WHERE geonameId = 5128581 ORDER BY nameKey",
					)
					.all(),
			).toEqual([
				{ geonameId: 5128581, nameKey: "new york" },
				{ geonameId: 5128581, nameKey: "nyc" },
			]);
			// The import writes a row without a country.
			db.prepare(
				"INSERT OR REPLACE INTO geonames_place_alternates (geonameId, nameKey) VALUES (7, 'big apple')",
			).run();
			// The index that the matcher uses is on the current table, and the first table is gone.
			expect(
				db
					.prepare(
						"SELECT name, tbl_name FROM sqlite_master WHERE name IN ('idx_geonames_alternate_name', 'geonames_place_alternates_v1')",
					)
					.all(),
			).toEqual([
				{
					name: "idx_geonames_alternate_name",
					tbl_name: "geonames_place_alternates",
				},
			]);
			close(db);
		}
	});

	it("should create parent directories for file-based db", () => {
		const dbPath = path.join(TEST_DATA_DIR, "nested", "deep", "test.db");
		const db = open(dbPath);
		expect(existsSync(dbPath)).toBe(true);
		close(db);
	});

	it("should create all tables on open", () => {
		const db = open(":memory:");
		const tables = db
			.prepare(
				"SELECT name FROM sqlite_master WHERE type='table' ORDER BY name",
			)
			.all() as { name: string }[];
		const tableNames = tables.map((t) => t.name);

		expect(tableNames).toContain("geonames_places");
		expect(tableNames).toContain("geonames_admin1");
		expect(tableNames).toContain("ingest_runs");
		expect(tableNames).toContain("geoip_v4_ranges");
		expect(tableNames).toContain("geoip_v6_ranges");
		expect(tableNames).toContain("geonames_alternate_names");
		expect(tableNames).toContain("release_metadata");
		expect(tableNames).toContain("source_snapshots");
		const runCols = db.prepare("PRAGMA table_info(ingest_runs)").all() as {
			name: string;
		}[];
		expect(runCols.map((c) => c.name)).toContain("recordsSkipped");
		expect(tableNames).not.toContain("dbip_v4_staging");
		expect(tableNames).not.toContain("dbip_v6_staging");
		expect(tableNames).not.toContain("iptoasn_v4_ranges");
		expect(tableNames).not.toContain("iptoasn_v6_ranges");

		const v4Cols = db.prepare("PRAGMA table_info(geoip_v4_ranges)").all() as {
			name: string;
		}[];
		const v4ColNames = v4Cols.map((c) => c.name);
		expect(v4ColNames).toContain("country");
		expect(v4ColNames).toContain("cityAliases");
		expect(v4ColNames).toContain("timezone");
		expect(v4ColNames).toContain("runId");
		expect(v4ColNames).not.toContain("location");
		expect(v4ColNames).not.toContain("confidence");
		expect(v4ColNames).not.toContain("provenance");

		const placeCols = db
			.prepare("PRAGMA table_info(geonames_places)")
			.all() as {
			name: string;
		}[];
		expect(placeCols.map((c) => c.name)).toEqual([
			"geonameId",
			"countryCode",
			"admin1Code",
			"name",
			"lat",
			"lng",
			"population",
			"nameKey",
			"asciiNameKey",
			"timezone",
		]);
		const admin1Cols = db
			.prepare("PRAGMA table_info(geonames_admin1)")
			.all() as {
			name: string;
		}[];
		expect(admin1Cols.map((c) => c.name)).toEqual([
			"countryCode",
			"nameKey",
			"admin1Code",
			"geonameId",
			"preferred",
		]);

		const altCols = db
			.prepare("PRAGMA table_info(geonames_alternate_names)")
			.all() as { name: string }[];
		const altColNames = altCols.map((c) => c.name);
		expect(altColNames).toContain("alternateNameId");
		expect(altColNames).toContain("geonameId");
		expect(altColNames).toContain("isoLanguage");
		expect(altColNames).toContain("alternateName");
		expect(altColNames).toContain("isPreferredName");
		expect(altColNames).toContain("isShortName");
		expect(altColNames).toContain("isColloquial");
		expect(altColNames).toContain("isHistoric");
		close(db);
	});

	it("should be idempotent when initSchema is called twice", () => {
		const db = open(":memory:");
		initSchema(db);
		const tables = db
			.prepare(
				"SELECT name FROM sqlite_master WHERE type='table' ORDER BY name",
			)
			.all() as { name: string }[];
		expect(tables.length).toBeGreaterThanOrEqual(6);
		close(db);
	});

	it("should use default dbPath when none provided", () => {
		const defaultPath = getDbPath();
		const db = open();
		expect(db.open).toBe(true);
		close(db);
		if (existsSync(defaultPath)) {
			rmSync(defaultPath);
		}
	});
});

describe("getDbPath", () => {
	it("should generate path with current date", () => {
		const result = getDbPath();
		const today = new Date().toISOString().slice(0, 10);
		expect(result).toBe(`data/geoip-${today}.db`);
	});

	it("should use custom dataDir", () => {
		const result = getDbPath("custom-dir");
		const today = new Date().toISOString().slice(0, 10);
		expect(result).toBe(`custom-dir/geoip-${today}.db`);
	});

	it("should use custom date", () => {
		const date = new Date("2026-03-15T00:00:00Z");
		const result = getDbPath("data", date);
		expect(result).toBe("data/geoip-2026-03-15.db");
	});
});
