import { createHash } from "node:crypto";
import {
	createReadStream,
	existsSync,
	mkdirSync,
	mkdtempSync,
	renameSync,
	rmSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { pipeline } from "node:stream/promises";
import { createGunzip } from "node:zlib";
import { identifier } from "@geo-db/contracts";
import Database from "better-sqlite3";
import { parse } from "csv-parse";
import { promoteCandidate } from "../build/candidate.js";
import { close, open } from "../db.js";
import { parseDbipRow } from "../dbip/ingest.js";
import { createGeonameIdResolver } from "../derive/geonameId.js";
import { createPostalCodeResolver } from "../derive/postalCode.js";
import { errorMessage } from "../errors.js";
import { parseCoordinates } from "../geo/coordinates.js";
import { publicCountryCode, publicCountryName } from "../geo/country.js";
import { ingestGeoNames } from "../geonames/ingest.js";
import { ingestPostalCodes } from "../geonames/postal.js";
import { writeHashedStream } from "../hashed-stream.js";
import { globalSegmentsV4, globalSegmentsV6 } from "../ip/scope.js";
import { parseIptoasnLine } from "../iptoasn/ingest.js";
import { type SourceArchive, sourceArchiveSchema } from "../sources/archive.js";
import { snapshotFile } from "../sources/snapshot.js";
import type { IngestRun } from "../types.js";
import { sqliteSchemaVersion } from "./schema.js";

export interface PublicRange {
	family: 4 | 6;
	start: Buffer;
	end: Buffer;
}
export interface PublicLocation extends PublicRange {
	country: string | null;
	countryCode: string | null;
	region: string | null;
	city: string | null;
	lat: number | null;
	lng: number | null;
	/** An estimate: the nearest postal code in the same country. */
	postalCode: string | null;
	/** The IANA time zone of the matched GeoNames place. */
	timezone: string | null;
	geonameId: number | null;
	provenance: string;
}
export interface PublicAsn extends PublicRange {
	asn: number;
	organization: string | null;
	registrationCountryCode: string | null;
	sourceIds: string;
}
export interface PublicDatabaseBuild {
	path: string;
	sha256: string;
	bytes: number;
	sourceSetSha256: string;
	counts: Record<"locationsV4" | "locationsV6" | "asnsV4" | "asnsV6", number>;
	cleanupErrors: string[];
}

/** Failed candidates stay private so the orchestrator can retain useful evidence. */
export class PublicBuildFailure extends Error {
	constructor(
		message: string,
		readonly candidatePath: string,
	) {
		super(message);
		this.name = "PublicBuildFailure";
	}
}

/** Serialize public ranges as exact-width big-endian values for both SQLite and MMDB. */
function v4Buffer(value: number): Buffer {
	const buffer = Buffer.alloc(4);
	buffer.writeUInt32BE(value);
	return buffer;
}

function createPublicTables(db: Database.Database): void {
	const rangeColumns = `family INTEGER NOT NULL CHECK(family IN (4, 6)),
		start BLOB NOT NULL, end BLOB NOT NULL,
		CHECK(length(start) = CASE family WHEN 4 THEN 4 ELSE 16 END),
		CHECK(length(end) = length(start)), CHECK(start <= end), PRIMARY KEY(family, start)`;
	db.exec(`CREATE TABLE locations (
		country TEXT, countryCode TEXT, region TEXT, city TEXT,
		lat REAL CHECK(lat BETWEEN -90 AND 90), lng REAL CHECK(lng BETWEEN -180 AND 180),
		postalCode TEXT CHECK(postalCode IS NULL OR lat IS NOT NULL),
		timezone TEXT CHECK(timezone IS NULL OR geonameId IS NOT NULL),
		geonameId INTEGER CHECK(geonameId BETWEEN 1 AND 4294967295), provenance TEXT NOT NULL,
		${rangeColumns}, CHECK((lat IS NULL) = (lng IS NULL))
	) STRICT, WITHOUT ROWID;
	CREATE TABLE asns (
		asn INTEGER NOT NULL CHECK(asn BETWEEN 1 AND 4294967295),
		organization TEXT, registrationCountryCode TEXT, sourceIds TEXT NOT NULL,
		${rangeColumns}
	) STRICT, WITHOUT ROWID;`);
}

/** Build from verified frozen inputs; the legacy stage parsers and place matcher are reused. */
export async function buildPublicSQLite(options: {
	releaseId: string;
	archive: SourceArchive;
	files: Record<string, string>;
	outputPath: string;
}): Promise<PublicDatabaseBuild> {
	identifier.parse(options.releaseId);
	const archive = sourceArchiveSchema.parse(options.archive);
	const expected: Record<string, string> = {
		dbip: "dbip-gzip",
		geonames: "geonames-zip",
		geonames_postal: "geonames-zip",
		iptoasn_v4: "asn-gzip",
		iptoasn_v6: "asn-gzip",
	};
	if (
		archive.sources.length !== Object.keys(expected).length ||
		Object.entries(expected).some(
			([id, format]) =>
				!archive.sources.some(
					(entry) => entry.source.id === id && entry.format === format,
				),
		)
	)
		throw new Error(
			"Public build requires exactly DB-IP, GeoNames, GeoNames postal codes, and both ASN sources",
		);
	if (archive.sources.some((entry) => entry.source.publication !== "allowed"))
		throw new Error("Public build contains an uncleared source");
	if (existsSync(options.outputPath))
		throw new Error(`Release output already exists: ${options.outputPath}`);
	for (const entry of archive.sources) {
		if (!options.files[entry.source.id])
			throw new Error(`Missing frozen source: ${entry.source.id}`);
	}
	mkdirSync(dirname(options.outputPath), { recursive: true });
	const staging = mkdtempSync(
		join(dirname(options.outputPath), ".public-sqlite-"),
	);
	const path = join(staging, "candidate.sqlite");
	const geonamesDirectory = join(staging, "geonames");
	let activeDatabase: Database.Database | undefined;
	try {
		// Use private, verified copies so extraction caches or later input edits cannot change the build.
		const files: Record<string, string> = {};
		mkdirSync(geonamesDirectory);
		for (const entry of archive.sources) {
			const file =
				entry.format === "geonames-zip"
					? join(geonamesDirectory, `${entry.source.id}.zip`)
					: join(staging, `${entry.source.id}.gz`);
			const snapshot = await writeHashedStream(
				createReadStream(options.files[entry.source.id]),
				file,
			);
			if (
				snapshot.sha256 !== entry.source.sha256 ||
				snapshot.bytes !== entry.source.bytes
			)
				throw new Error(`Frozen source changed: ${entry.source.id}`);
			files[entry.source.id] = file;
		}
		const db = open(path);
		activeDatabase = db;
		assertCompleted(
			"GeoNames",
			await ingestGeoNames(db, { filePath: files.geonames, force: true }),
		);
		if (!db.prepare("SELECT 1 FROM geonames_places LIMIT 1").get())
			throw new Error("GeoNames contains no places");
		assertCompleted(
			"GeoNames postal code",
			await ingestPostalCodes(db, { filePath: files.geonames_postal }),
		);
		if (!db.prepare("SELECT 1 FROM geonames_postal_codes LIMIT 1").get())
			throw new Error("GeoNames contains no postal codes");
		// The extracted text is larger than the archive. The later steps read only the database.
		rmSync(geonamesDirectory, { recursive: true });
		createPublicTables(db);
		await buildLocations(db, files.dbip);
		await buildAsns(db, files.iptoasn_v4, 4);
		await buildAsns(db, files.iptoasn_v6, 6);
		validatePublicRanges(db);
		const counts = publicRangeCounts(db);
		if (Object.values(counts).some((count) => count === 0))
			throw new Error(
				"Public database is missing location or ASN coverage for an address family",
			);
		const sourceSetSha256 = createHash("sha256")
			.update(JSON.stringify(archive))
			.digest("hex");
		const metadata = db.prepare(
			"INSERT INTO release_metadata (key, value) VALUES (?, ?)",
		);
		for (const [key, value] of Object.entries({
			releaseId: options.releaseId,
			sqliteSchemaVersion,
			sourceArchiveCreatedAt: archive.createdAt,
			sourceSetSha256,
			sources: JSON.stringify(archive.sources.map((entry) => entry.source)),
			counts: JSON.stringify(counts),
		}))
			metadata.run(key, value);
		// Write a new file after dropping staging tables so freed pages cannot expose source rows.
		const tables = db
			.prepare(
				"SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
			)
			.all() as { name: string }[];
		for (const { name } of tables) {
			if (!["locations", "asns", "release_metadata"].includes(name))
				db.exec(`DROP TABLE "${name.replaceAll('"', '""')}"`);
		}
		db.pragma(`user_version = ${sqliteSchemaVersion}`);
		// A VACUUM in place also writes a temporary copy and a rollback journal.
		const compacted = join(staging, "compacted.sqlite");
		db.prepare("VACUUM INTO ?").run(compacted);
		close(db);
		renameSync(compacted, path);
		// Reopen the standalone file through SQLite itself before hashing or promotion.
		const sealed = new Database(path, { readonly: true, fileMustExist: true });
		try {
			assertSQLiteIntegrity(sealed);
		} finally {
			sealed.close();
		}
		const snapshot = await snapshotFile(path);
		promoteCandidate(path, options.outputPath, options.releaseId);
		const cleanupErrors: string[] = [];
		try {
			rmSync(staging, { recursive: true, force: true });
		} catch (error) {
			cleanupErrors.push(`Unable to remove ${staging}: ${errorMessage(error)}`);
		}
		return {
			path: options.outputPath,
			sha256: snapshot.sha256,
			bytes: snapshot.bytes,
			sourceSetSha256,
			counts,
			cleanupErrors,
		};
	} catch (error) {
		throw new PublicBuildFailure(errorMessage(error), path);
	} finally {
		if (activeDatabase?.open) close(activeDatabase);
	}
}

function assertCompleted(name: string, run: IngestRun): void {
	if (run.status !== "completed" || run.errors.length > 0)
		throw new Error(`${name} ingest failed: ${run.errors.join("; ")}`);
}

/** The sources that support each field. A field that is not in this list comes only from DB-IP. */
const derivedProvenance: Record<string, string[]> = {
	geonameId: ["dbip", "geonames"],
	timezone: ["dbip", "geonames"],
	postalCode: ["dbip", "geonames_postal"],
};

async function buildLocations(
	db: Database.Database,
	file: string,
): Promise<void> {
	const resolver = createGeonameIdResolver(db, undefined, true);
	const postalCodes = createPostalCodeResolver(db);
	const timezones = db
		.prepare("SELECT timezone FROM geonames_places WHERE geonameId = ?")
		.pluck();
	const csv = parse({
		columns: false,
		skip_empty_lines: true,
		max_record_size: 1_048_576,
	});
	const insert = db.prepare(
		"INSERT INTO locations (family, start, end, country, countryCode, region, city, lat, lng, postalCode, timezone, geonameId, provenance) VALUES (@family, @start, @end, @country, @countryCode, @region, @city, @lat, @lng, @postalCode, @timezone, @geonameId, @provenance)",
	);
	const batch: PublicLocation[] = [];
	let line = 0;
	await pipeline(createReadStream(file), createGunzip(), csv, async (rows) => {
		for await (const row of rows) {
			line++;
			const parsed = parseDbipRow(row, "public-build");
			if (!parsed) throw new Error(`Invalid DB-IP row ${line}`);
			const coordinates = parseCoordinates(row[6], row[7]);
			const doc = parsed.doc;
			const countryCode = publicCountryCode(doc.country as string);
			const region = (doc.region as string).trim() || null;
			const city = (doc.city as string).trim() || null;
			const lat = coordinates.status === "known" ? coordinates.lat : null;
			const lng = coordinates.status === "known" ? coordinates.lng : null;
			const geonameId =
				coordinates.status === "known"
					? resolver.resolve(
							doc.country as string,
							(doc.region as string).trim(),
							(doc.city as string).trim(),
							coordinates.lat,
							coordinates.lng,
						) || null
					: null;
			const location = {
				country: publicCountryName(doc.country as string),
				countryCode,
				region,
				city,
				lat,
				lng,
				postalCode:
					countryCode !== null && lat !== null && lng !== null
						? postalCodes.resolve(countryCode, lat, lng) || null
						: null,
				timezone:
					geonameId === null
						? null
						: (timezones.get(geonameId) as string) || null,
				geonameId,
			};
			const provenance = JSON.stringify(
				Object.fromEntries(
					Object.entries(location)
						.filter(([, value]) => value !== null)
						.map(([field]) => [field, derivedProvenance[field] ?? ["dbip"]]),
				),
			);
			const ranges =
				parsed.type === "v4"
					? globalSegmentsV4(doc.start as number, doc.end as number).map(
							(range) => ({
								family: 4 as const,
								start: v4Buffer(range.start),
								end: v4Buffer(range.end),
							}),
						)
					: globalSegmentsV6(doc.startBin as Buffer, doc.endBin as Buffer).map(
							(range) => ({
								family: 6 as const,
								start: range.startBin,
								end: range.endBin,
							}),
						);
			for (const range of ranges) {
				batch.push({ ...range, ...location, provenance });
				if (batch.length === 5000) flush(db, insert, batch);
			}
		}
		flush(db, insert, batch);
	});
}

async function buildAsns(
	db: Database.Database,
	file: string,
	family: 4 | 6,
): Promise<void> {
	const insert = db.prepare(
		"INSERT INTO asns (family, start, end, asn, organization, registrationCountryCode, sourceIds) VALUES (@family, @start, @end, @asn, @organization, @registrationCountryCode, @sourceIds)",
	);
	const batch: PublicAsn[] = [];
	for await (const line of readGzipLines(file)) {
		if (!line.trim() || line.startsWith("#")) continue;
		const parsed = parseIptoasnLine(line.replace(/\r$/, "").split("\t"));
		if (!parsed || (parsed.type === "v4" ? 4 : 6) !== family)
			throw new Error(`Invalid IPv${family} ASN row`);
		if (parsed.record.asn === 0) continue;
		const ranges =
			parsed.type === "v4"
				? globalSegmentsV4(parsed.start, parsed.end).map((range) => ({
						family: 4 as const,
						start: v4Buffer(range.start),
						end: v4Buffer(range.end),
					}))
				: globalSegmentsV6(parsed.startBin, parsed.endBin).map((range) => ({
						family: 6 as const,
						start: range.startBin,
						end: range.endBin,
					}));
		for (const range of ranges) {
			batch.push({
				...range,
				asn: parsed.record.asn,
				organization: parsed.record.asnOrg || null,
				registrationCountryCode: publicCountryCode(parsed.record.asnCountry),
				sourceIds: JSON.stringify([`iptoasn_v${family}`]),
			});
			if (batch.length === 5000) flush(db, insert, batch);
		}
	}
	flush(db, insert, batch);
}

/** Decode incrementally and propagate gzip/read failures to the stage consumer. */
export async function* readGzipLines(file: string): AsyncGenerator<string> {
	const source = createReadStream(file);
	const stream = createGunzip();
	// Keep this listener through cleanup: the source can fail while closing asynchronously.
	source.on("error", (error) => stream.destroy(error));
	source.pipe(stream);
	stream.setEncoding("utf8");
	let pending = "";
	try {
		for await (const chunk of stream) {
			const lines = `${pending}${chunk}`.split("\n");
			pending = lines.pop() as string;
			yield* lines;
		}
		if (pending) yield pending;
	} finally {
		stream.destroy();
		source.destroy();
	}
}

function flush(
	db: Database.Database,
	insert: Database.Statement,
	batch: (PublicLocation | PublicAsn)[],
): void {
	if (batch.length === 0) return;
	db.transaction(() => {
		for (const row of batch) insert.run(row);
	})();
	batch.length = 0;
}

export function assertSQLiteIntegrity(db: Database.Database): void {
	if (
		db.pragma("integrity_check", { simple: true }) !== "ok" ||
		(db.pragma("foreign_key_check") as unknown[]).length > 0
	)
		throw new Error("SQLite integrity check failed");
}

export function validatePublicRanges(db: Database.Database): void {
	for (const table of ["locations", "asns"]) {
		// Check the indexed prefix before scanning millions of rows or starting a worker.
		if (
			db
				.prepare(`SELECT 1 FROM ${table} WHERE family=6
				AND start < x'00000000000000000000000100000000' LIMIT 1`)
				.get()
		)
			throw new Error(
				`IPv6 range collides with the MMDB IPv4 subtree in ${table}`,
			);
		let previous: PublicRange | undefined;
		for (const row of db
			.prepare(`SELECT family, start, end FROM ${table} ORDER BY family, start`)
			.iterate() as Iterable<PublicRange>) {
			if (
				previous &&
				previous.family === row.family &&
				Buffer.compare(row.start, previous.end) <= 0
			)
				throw new Error(`Overlapping IPv${row.family} ranges in ${table}`);
			previous = row;
		}
	}
}

export function publicRangeCounts(
	db: Database.Database,
): PublicDatabaseBuild["counts"] {
	const count = (table: string, family: number) =>
		(
			db
				.prepare(`SELECT COUNT(*) AS count FROM ${table} WHERE family = ?`)
				.get(family) as { count: number }
		).count;
	return {
		locationsV4: count("locations", 4),
		locationsV6: count("locations", 6),
		asnsV4: count("asns", 4),
		asnsV6: count("asns", 6),
	};
}
