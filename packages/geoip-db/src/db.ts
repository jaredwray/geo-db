import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import Database from "better-sqlite3";

export function open(dbPath?: string): Database.Database {
	const resolvedPath = dbPath ?? getDbPath();
	mkdirSync(dirname(resolvedPath), { recursive: true });
	const db = new Database(resolvedPath);
	db.pragma("journal_mode = WAL");
	db.pragma("synchronous = NORMAL");
	initSchema(db);
	return db;
}

export function close(db: Database.Database): void {
	db.close();
}

export function getDbPath(dataDir = "data", date?: Date): string {
	const d = date ?? new Date();
	const dateStr = d.toISOString().slice(0, 10);
	return join(dataDir, `geoip-${dateStr}.db`);
}

export function initSchema(db: Database.Database): void {
	// The first form of this table had a country column and a different key.
	// The import cannot write to that form, thus its rows move to the current form.
	const firstAlternates = "geonames_place_alternates_v1";
	const moveAlternates = hasColumn(
		db,
		"geonames_place_alternates",
		"countryCode",
	);
	db.transaction(() => {
		if (moveAlternates)
			db.exec(
				`ALTER TABLE geonames_place_alternates RENAME TO ${firstAlternates}`,
			);
		createTables(db);
		if (moveAlternates)
			db.exec(
				`INSERT OR IGNORE INTO geonames_place_alternates SELECT geonameId, nameKey FROM ${firstAlternates};
				 DROP TABLE ${firstAlternates}`,
			);
	})();
	// Databases created before the column existed gain it on open, so appending
	// stages keep working on them.
	for (const [table, name, definition] of [
		["ingest_runs", "recordsSkipped", "INTEGER NOT NULL DEFAULT 0"],
		["geonames_places", "timezone", "TEXT NOT NULL DEFAULT ''"],
	]) {
		if (!hasColumn(db, table, name))
			db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${definition}`);
	}
}

/** Whether the table has the column. A table that does not exist has no columns. */
function hasColumn(
	db: Database.Database,
	table: string,
	name: string,
): boolean {
	const columns = db.prepare(`PRAGMA table_info(${table})`).all() as {
		name: string;
	}[];
	return columns.some((column) => column.name === name);
}

function createTables(db: Database.Database): void {
	db.exec(`
		CREATE TABLE IF NOT EXISTS geonames_places (
			geonameId INTEGER PRIMARY KEY,
			countryCode TEXT NOT NULL,
			admin1Code TEXT NOT NULL,
			name TEXT NOT NULL,
			lat REAL NOT NULL,
			lng REAL NOT NULL,
			population INTEGER NOT NULL,
			nameKey TEXT NOT NULL,
			asciiNameKey TEXT NOT NULL,
			timezone TEXT NOT NULL DEFAULT ''
		);
		CREATE INDEX IF NOT EXISTS idx_geonames_name ON geonames_places(countryCode, nameKey);
		CREATE INDEX IF NOT EXISTS idx_geonames_ascii_name ON geonames_places(countryCode, asciiNameKey);

		CREATE TABLE IF NOT EXISTS geonames_admin1 (
			countryCode TEXT NOT NULL,
			nameKey TEXT NOT NULL,
			admin1Code TEXT NOT NULL,
			geonameId INTEGER NOT NULL,
			preferred INTEGER NOT NULL,
			PRIMARY KEY (countryCode, nameKey, admin1Code)
		);

		CREATE TABLE IF NOT EXISTS geonames_place_alternates (
			geonameId INTEGER NOT NULL,
			nameKey TEXT NOT NULL,
			PRIMARY KEY (geonameId, nameKey)
		) WITHOUT ROWID;
		CREATE INDEX IF NOT EXISTS idx_geonames_alternate_name ON geonames_place_alternates(nameKey);

		CREATE TABLE IF NOT EXISTS geonames_alternate_names (
			alternateNameId INTEGER PRIMARY KEY,
			geonameId INTEGER NOT NULL,
			isoLanguage TEXT NOT NULL DEFAULT '',
			alternateName TEXT NOT NULL,
			isPreferredName INTEGER NOT NULL DEFAULT 0,
			isShortName INTEGER NOT NULL DEFAULT 0,
			isColloquial INTEGER NOT NULL DEFAULT 0,
			isHistoric INTEGER NOT NULL DEFAULT 0
		);
		CREATE INDEX IF NOT EXISTS idx_altnames_geonameid ON geonames_alternate_names(geonameId);

		CREATE TABLE IF NOT EXISTS ingest_runs (
			id TEXT PRIMARY KEY,
			source TEXT NOT NULL,
			startedAt TEXT NOT NULL,
			completedAt TEXT,
			status TEXT NOT NULL DEFAULT 'running',
			recordsProcessed INTEGER NOT NULL DEFAULT 0,
			recordsSkipped INTEGER NOT NULL DEFAULT 0,
			errors TEXT NOT NULL DEFAULT '[]',
			completedChunks TEXT NOT NULL DEFAULT '[]'
		);

		CREATE TABLE IF NOT EXISTS release_metadata (
			key TEXT PRIMARY KEY,
			value TEXT NOT NULL
		);

		CREATE TABLE IF NOT EXISTS source_snapshots (
			id TEXT PRIMARY KEY,
			url TEXT NOT NULL,
			retrievedAt TEXT NOT NULL,
			bytes INTEGER NOT NULL,
			sha256 TEXT NOT NULL
		);

		CREATE TABLE IF NOT EXISTS geoip_v4_ranges (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			start INTEGER NOT NULL,
			"end" INTEGER NOT NULL,
			country TEXT NOT NULL DEFAULT '',
			region TEXT NOT NULL DEFAULT '',
			city TEXT NOT NULL DEFAULT '',
			cityAliases TEXT NOT NULL DEFAULT '[]',
			postalCode TEXT NOT NULL DEFAULT '',
			lat REAL NOT NULL DEFAULT 0,
			lng REAL NOT NULL DEFAULT 0,
			timezone TEXT NOT NULL DEFAULT '',
			geonameId INTEGER NOT NULL DEFAULT 0,
			asn INTEGER NOT NULL DEFAULT 0,
			asnOrg TEXT NOT NULL DEFAULT '',
			asnCountry TEXT NOT NULL DEFAULT '',
			networkType TEXT NOT NULL DEFAULT '',
			locationConfidence TEXT NOT NULL DEFAULT '',
			runId TEXT NOT NULL,
			updatedAt INTEGER NOT NULL
		);
		CREATE INDEX IF NOT EXISTS idx_v4_start_end ON geoip_v4_ranges(start, "end");

		CREATE TABLE IF NOT EXISTS geoip_v6_ranges (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			startBin BLOB NOT NULL,
			endBin BLOB NOT NULL,
			country TEXT NOT NULL DEFAULT '',
			region TEXT NOT NULL DEFAULT '',
			city TEXT NOT NULL DEFAULT '',
			cityAliases TEXT NOT NULL DEFAULT '[]',
			postalCode TEXT NOT NULL DEFAULT '',
			lat REAL NOT NULL DEFAULT 0,
			lng REAL NOT NULL DEFAULT 0,
			timezone TEXT NOT NULL DEFAULT '',
			geonameId INTEGER NOT NULL DEFAULT 0,
			asn INTEGER NOT NULL DEFAULT 0,
			asnOrg TEXT NOT NULL DEFAULT '',
			asnCountry TEXT NOT NULL DEFAULT '',
			networkType TEXT NOT NULL DEFAULT '',
			locationConfidence TEXT NOT NULL DEFAULT '',
			runId TEXT NOT NULL,
			updatedAt INTEGER NOT NULL
		);
		CREATE INDEX IF NOT EXISTS idx_v6_start_end ON geoip_v6_ranges(startBin, endBin);

		CREATE TABLE IF NOT EXISTS geonames_postal_codes (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			countryCode TEXT NOT NULL,
			postalCode TEXT NOT NULL,
			placeName TEXT NOT NULL,
			admin1Code TEXT NOT NULL DEFAULT '',
			lat REAL NOT NULL,
			lng REAL NOT NULL
		);
		CREATE INDEX IF NOT EXISTS idx_postal_country_lat_lng ON geonames_postal_codes(countryCode, lat, lng);

	`);
}
