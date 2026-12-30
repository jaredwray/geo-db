import { statSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import {
	count,
	type releaseSourceSchema,
	text,
	timestamp,
} from "@geo-db/contracts";
import Database from "better-sqlite3";
import { z } from "zod";
import { interval } from "../../export/ranges.js";
import { publicCountryCode, publicCountryName } from "../../geo/country.js";
import { globalSegmentsV4, globalSegmentsV6 } from "../../ip/scope.js";
import { assertSQLiteIntegrity } from "../../release/sqlite.js";

const rangeSql = `family INTEGER NOT NULL CHECK(family IN (4, 6)),
start BLOB NOT NULL, end BLOB NOT NULL,
CHECK(length(start) = CASE family WHEN 4 THEN 4 ELSE 16 END),
CHECK(length(end) = length(start)), CHECK(start <= end), PRIMARY KEY(family, start)`;
// Exact schema 2 allowlist also excludes extra columns, views, triggers, and SQL literals.
const expectedSql = [
	`CREATE TABLE asns (asn INTEGER NOT NULL CHECK(asn BETWEEN 1 AND 4294967295), organization TEXT, registrationCountryCode TEXT, sourceIds TEXT NOT NULL, ${rangeSql}) STRICT, WITHOUT ROWID`,
	`CREATE TABLE locations (country TEXT, countryCode TEXT, region TEXT, city TEXT,
lat REAL CHECK(lat BETWEEN -90 AND 90), lng REAL CHECK(lng BETWEEN -180 AND 180),
postalCode TEXT CHECK(postalCode IS NULL), timezone TEXT CHECK(timezone IS NULL),
geonameId INTEGER CHECK(geonameId BETWEEN 1 AND 4294967295), provenance TEXT NOT NULL,
${rangeSql}, CHECK((lat IS NULL) = (lng IS NULL))) STRICT, WITHOUT ROWID`,
	"CREATE TABLE release_metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL)",
];
const normalizeSql = (sql: string) => sql.replace(/\s+/g, "").toLowerCase();
const country = z
	.string()
	.refine((value) => {
		return publicCountryCode(value) === value;
	}, "Expected supported country or territory code")
	.nullable();
const base = {
	family: z.union([z.literal(4), z.literal(6)]),
	start: z.instanceof(Buffer),
	end: z.instanceof(Buffer),
};
const locationSchema = z.strictObject({
	...base,
	country: text.nullable(),
	countryCode: country,
	region: text.nullable(),
	city: text.nullable(),
	lat: z.number().min(-90).max(90).nullable(),
	lng: z.number().min(-180).max(180).nullable(),
	postalCode: z.null(),
	timezone: z.null(),
	geonameId: count.positive().max(4294967295).nullable(),
	provenance: z.string(),
});
const asnSchema = z.strictObject({
	...base,
	asn: count.positive().max(4294967295),
	organization: text.nullable(),
	registrationCountryCode: country,
	sourceIds: z.string(),
});

export interface RangeStatistics {
	rows: number;
	addresses: string;
	unknown: Record<string, { rows: number; addresses: string }>;
}
export type DatabaseStatistics = Record<
	"locations4" | "locations6" | "asns4" | "asns6",
	RangeStatistics
>;
const fields = {
	locations: [
		"country",
		"countryCode",
		"region",
		"city",
		"lat",
		"lng",
		"postalCode",
		"timezone",
		"geonameId",
	],
	asns: ["organization", "registrationCountryCode"],
};

/** Validate every row before reporting statistics; readonly integrity_check alone is insufficient. */
export function inspectDatabase(
	path: string,
	expected: {
		releaseId: string;
		sourceSetSha256: string;
		sources: z.infer<typeof releaseSourceSchema>[];
	},
) {
	const db = new Database(path, { readonly: true, fileMustExist: true });
	try {
		const schema = db
			.prepare(
				"SELECT sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY name",
			)
			.all() as { sql: string }[];
		if (
			db.pragma("user_version", { simple: true }) !== 2 ||
			!isDeepStrictEqual(
				schema.map((row) => normalizeSql(row.sql)),
				expectedSql.map(normalizeSql),
			)
		)
			throw new Error("Unexpected public SQLite schema");
		if (
			db.pragma("journal_mode", { simple: true }) !== "delete" ||
			db.pragma("freelist_count", { simple: true }) !== 0 ||
			Number(db.pragma("page_size", { simple: true })) *
				Number(db.pragma("page_count", { simple: true })) !==
				statSync(path).size
		)
			throw new Error(
				"SQLite must be compact and standalone without trailing bytes",
			);
		assertSQLiteIntegrity(db);
		const metadata = Object.fromEntries(
			(
				db.prepare("SELECT key, value FROM release_metadata").all() as {
					key: string;
					value: string;
				}[]
			).map((row) => [row.key, row.value]),
		);
		if (
			!isDeepStrictEqual(Object.keys(metadata).sort(), [
				"counts",
				"releaseId",
				"sourceArchiveCreatedAt",
				"sourceSetSha256",
				"sources",
				"sqliteSchemaVersion",
			]) ||
			metadata.releaseId !== expected.releaseId ||
			metadata.sourceSetSha256 !== expected.sourceSetSha256 ||
			metadata.sqliteSchemaVersion !== "2" ||
			!isDeepStrictEqual(JSON.parse(metadata.sources), expected.sources)
		)
			throw new Error("Canonical release metadata mismatch");
		timestamp.parse(metadata.sourceArchiveCreatedAt);
		const stats = {} as DatabaseStatistics;
		for (const table of ["locations", "asns"] as const) {
			if (
				db
					.prepare(`SELECT 1 FROM ${table} WHERE family NOT IN (4, 6) LIMIT 1`)
					.get()
			)
				throw new Error("Invalid canonical address family");
			for (const family of [4, 6] as const) {
				const summary: RangeStatistics = {
					rows: 0,
					addresses: "0",
					unknown: Object.fromEntries(
						fields[table].map((field) => [field, { rows: 0, addresses: "0" }]),
					),
				};
				let end = -1n;
				for (const raw of db
					.prepare(`SELECT * FROM ${table} WHERE family=? ORDER BY start`)
					.iterate(family)) {
					const row =
						table === "locations"
							? locationSchema.parse(raw)
							: asnSchema.parse(raw);
					const range = interval(row);
					if (range.start <= end) throw new Error("Canonical ranges overlap");
					end = range.end;
					const segments =
						family === 4
							? globalSegmentsV4(
									row.start.readUInt32BE(),
									row.end.readUInt32BE(),
								).map((value) => [BigInt(value.start), BigInt(value.end)])
							: globalSegmentsV6(row.start, row.end).map((value) => [
									BigInt(`0x${value.startBin.toString("hex")}`),
									BigInt(`0x${value.endBin.toString("hex")}`),
								]);
					if (!isDeepStrictEqual(segments, [[range.start, range.end]]))
						throw new Error("Non-global canonical address range");
					if ("provenance" in row) {
						if (
							(row.lat === null) !== (row.lng === null) ||
							row.country !==
								(row.countryCode === null
									? null
									: publicCountryName(row.countryCode))
						)
							throw new Error("Invalid canonical coordinates or country name");
						const expectedProvenance = Object.fromEntries(
							fields.locations
								.filter((field) => row[field as keyof typeof row] !== null)
								.map((field) => [
									field,
									field === "geonameId" ? ["dbip", "geonames"] : ["dbip"],
								]),
						);
						if (
							!isDeepStrictEqual(JSON.parse(row.provenance), expectedProvenance)
						)
							throw new Error("Uncleared or missing location provenance");
					} else if (
						!isDeepStrictEqual(JSON.parse(row.sourceIds), [
							`iptoasn_v${family}`,
						])
					)
						throw new Error("Uncleared ASN provenance");
					const addresses = range.end - range.start + 1n;
					summary.rows++;
					summary.addresses = (
						BigInt(summary.addresses) + addresses
					).toString();
					for (const field of fields[table]) {
						if ((row as Record<string, unknown>)[field] === null) {
							summary.unknown[field].rows++;
							summary.unknown[field].addresses = (
								BigInt(summary.unknown[field].addresses) + addresses
							).toString();
						}
					}
				}
				if (summary.rows === 0)
					throw new Error("Missing required address-family coverage");
				stats[`${table}${family}`] = summary;
			}
		}
		if (
			!isDeepStrictEqual(JSON.parse(metadata.counts), {
				locationsV4: stats.locations4.rows,
				locationsV6: stats.locations6.rows,
				asnsV4: stats.asns4.rows,
				asnsV6: stats.asns6.rows,
			})
		)
			throw new Error("Canonical counts mismatch");
		return {
			db,
			statistics: stats,
			sourceArchiveCreatedAt: metadata.sourceArchiveCreatedAt,
		};
	} catch (error) {
		db.close();
		throw error;
	}
}
