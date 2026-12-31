import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { gzipSync } from "node:zlib";
import Database from "better-sqlite3";
import {
	buildPublicSQLite,
	publicRangeCounts,
} from "../../src/release/sqlite.js";
import {
	defaultReleaseSources,
	sourceArchiveSchema,
} from "../../src/sources/archive.js";
import { snapshotFile } from "../../src/sources/snapshot.js";

export const buildEpoch = 1790000000;
export const releaseId = "test-export";
export const hash = (data: Buffer) =>
	createHash("sha256").update(data).digest("hex");

export async function fixture(directory: string) {
	const bytes: Record<string, Buffer> = {
		geonames: readFileSync(
			resolve(import.meta.dirname, "../fixtures/geonames-sample.zip"),
		),
		geonames_postal: readFileSync(
			resolve(import.meta.dirname, "../fixtures/postal-release-sample.zip"),
		),
		dbip: gzipSync(
			[
				"1.0.0.1,1.0.0.6,NA,US,California,Los Angeles,34.05223,-118.24368",
				"1.0.0.7,1.0.0.10,NA,US,California,Los Angeles,34.05223,-118.24368",
				"2.0.0.0,2.0.0.3,NA,ZZ,,,,",
				"9.0.0.0,9.0.0.255,AF,GH,,Zero Place,0,0",
				"192.0.0.9,192.0.0.10,NA,US,,,,",
				"::,::1:0:1,NA,US,,,,",
				"2001::1,2001::3,EU,GB,England,London,51.50853,-0.12574",
				"2001:4860::1,2001:4860::3,EU,GB,England,London,51.50853,-0.12574",
				"2002:0808:0808::1,2002:0808:0808::3,NA,US,,,,",
			].join("\n"),
		),
		iptoasn_v4: gzipSync(
			[
				"1.0.0.0\t1.0.0.3\t123\tUS\tFirst",
				"1.0.0.4\t1.0.0.20\t456\tAU\tSecond",
				"8.8.8.0\t8.8.8.255\t15169\tUS\tGOOGLE",
				"9.0.0.0\t9.0.0.255\t4294967295\tUnknown\t",
			].join("\n"),
		),
		iptoasn_v6: gzipSync(
			[
				"::\t::1:0:1\t555\tUS\tBoundary",
				"2001::1\t2001::3\t111\tGB\tIPv6",
				"2001:4860::1\t2001:4860::3\t222\tGB\tIPv6",
				"2001:4860::ffff:ffff:ffff:fffe\t2001:4860:0:1::1\t333\tGB\tAcross 64 bits",
				"2002:0808:0808::1\t2002:0808:0808::3\t444\tUS\t6to4",
			].join("\n"),
		),
	};
	const sources = defaultReleaseSources(new Date("2026-09-01")).map(
		({ format, ...source }) => {
			writeFileSync(join(directory, source.id), bytes[source.id]);
			const sha256 = hash(bytes[source.id]);
			return {
				format,
				key: `sources/${source.id}/${sha256}/original`,
				source: {
					...source,
					sha256,
					bytes: bytes[source.id].length,
					retrievedAt: "2026-09-01T00:00:00Z",
					checkedAt: "2026-09-01T00:00:00Z",
					lastModified: null,
					httpEtag: null,
				},
			};
		},
	);
	const archive = sourceArchiveSchema.parse({
		schemaVersion: "1",
		releaseId,
		definitionSha256: "a".repeat(64),
		createdAt: "2026-09-01T00:00:00Z",
		sources,
	});
	return buildPublicSQLite({
		releaseId,
		archive,
		files: Object.fromEntries(
			Object.keys(bytes).map((id) => [id, join(directory, id)]),
		),
		outputPath: join(directory, "input.sqlite"),
	});
}

/** Change a sealed database to the schema of the releases before the postal code and time zone. */
export async function toSchema2(path: string) {
	const db = new Database(path);
	db.exec(`CREATE TEMP TABLE saved AS SELECT * FROM locations;
		DROP TABLE locations;
		CREATE TABLE locations (
			country TEXT, countryCode TEXT, region TEXT, city TEXT,
			lat REAL CHECK(lat BETWEEN -90 AND 90), lng REAL CHECK(lng BETWEEN -180 AND 180),
			postalCode TEXT CHECK(postalCode IS NULL), timezone TEXT CHECK(timezone IS NULL),
			geonameId INTEGER CHECK(geonameId BETWEEN 1 AND 4294967295), provenance TEXT NOT NULL,
			family INTEGER NOT NULL CHECK(family IN (4, 6)),
			start BLOB NOT NULL, end BLOB NOT NULL,
			CHECK(length(start) = CASE family WHEN 4 THEN 4 ELSE 16 END),
			CHECK(length(end) = length(start)), CHECK(start <= end), PRIMARY KEY(family, start),
			CHECK((lat IS NULL) = (lng IS NULL))
		) STRICT, WITHOUT ROWID;
		INSERT INTO locations SELECT country, countryCode, region, city, lat, lng, NULL, NULL, geonameId,
			json_remove(provenance, '$.postalCode', '$.timezone'), family, start, end FROM saved;
		UPDATE release_metadata SET value='2' WHERE key='sqliteSchemaVersion';
		PRAGMA user_version=2;
		VACUUM;`);
	db.close();
	return { path, ...(await snapshotFile(path)) };
}

export async function mutate(path: string, sql: string, updateCounts = false) {
	const db = new Database(path);
	db.exec(sql);
	if (updateCounts)
		db.prepare("UPDATE release_metadata SET value=? WHERE key='counts'").run(
			JSON.stringify(publicRangeCounts(db)),
		);
	db.close();
	return { path, ...(await snapshotFile(path)) };
}
