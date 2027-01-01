import { createHash } from "node:crypto";
import {
	createReadStream,
	createWriteStream,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { basename, dirname, extname, join } from "node:path";
import { createInterface } from "node:readline";
import { type Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type Database from "better-sqlite3";
import { Parse } from "unzipper";
import { writeFileAtomically } from "../atomic-file.js";
import { downloadToFile } from "../download.js";
import { parseCoordinates } from "../geo/coordinates.js";
import { parseCountryCode } from "../geo/country.js";
import { normalizePlaceName } from "../geo/name.js";
import { isTimezoneName } from "../geo/timezone.js";
import { type FileSnapshot, snapshotFile } from "../sources/snapshot.js";
import { urlFileName } from "../sources/url.js";
import type {
	GeoNameAdmin1,
	GeoNameAlternateName,
	GeoNamePlace,
	IngestRun,
} from "../types.js";

export interface IngestGeoNamesOptions {
	url?: string;
	filePath?: string;
	featureClasses?: string[];
	batchSize?: number;
	dataDir?: string;
	force?: boolean;
	chunkSize?: number;
}

const DEFAULT_URL =
	"https://download.geonames.org/export/dump/allCountries.zip";
/** The GeoNames feature class of a city, a village, and each other populated place. */
const POPULATED_PLACE_CLASS = "P";
const DEFAULT_FEATURE_CLASSES = [POPULATED_PLACE_CLASS];

/** A GeoNames run always carries its skipped count: a new run starts at 0 and a stored run reads the NOT NULL column. */
type GeoNamesRun = IngestRun & { recordsSkipped: number };
const DEFAULT_BATCH_SIZE = 5000;
const DEFAULT_CHUNK_SIZE = 100_000;

export async function ingestGeoNames(
	db: Database.Database,
	options?: IngestGeoNamesOptions,
): Promise<IngestRun> {
	const featureClasses = options?.featureClasses ?? DEFAULT_FEATURE_CLASSES;
	const batchSize = options?.batchSize ?? DEFAULT_BATCH_SIZE;
	const chunkSize = options?.chunkSize ?? DEFAULT_CHUNK_SIZE;
	const force = options?.force ?? false;

	let run: GeoNamesRun;
	let isResume = false;

	if (!force) {
		const existing = db
			.prepare("SELECT * FROM ingest_runs WHERE source = ? AND status = ?")
			.get("geonames", "running") as Record<string, unknown> | undefined;
		if (existing) {
			run = deserializeRun(existing);
			isResume = true;
			console.log(`Resuming existing ingest run: ${run.id}`);
		} else {
			run = createNewRun();
			insertRun(db, run);
		}
	} else {
		run = createNewRun();
		insertRun(db, run);
	}

	const completedChunks = new Set<string>(run.completedChunks);
	let generatedChunks: string[] = [];

	try {
		const { inputPath: txtPath } = await resolveGeoNamesInput(options, force);
		const chunksDir = deriveChunksDir(txtPath);

		const yearMonth = run.startedAt.toISOString().slice(0, 7);
		const chunkPaths = await splitAndFilterFile(
			txtPath,
			chunksDir,
			featureClasses,
			chunkSize,
			yearMonth,
		);
		generatedChunks = chunkPaths;
		const currentChunks = new Set(chunkPaths.map((chunk) => basename(chunk)));
		if (
			[...completedChunks].some((chunk) => !currentChunks.has(chunk)) ||
			(isResume && run.recordsProcessed > 0 && completedChunks.size === 0)
		) {
			throw new Error(
				"GeoNames resume checkpoints do not match the source and split settings; restart with force",
			);
		}

		console.log(`Found ${chunkPaths.length} chunk files to process`);

		let totalProcessed = isResume ? run.recordsProcessed : 0;
		let totalSkipped = run.recordsSkipped;

		for (let i = 0; i < chunkPaths.length; i++) {
			const chunkPath = chunkPaths[i];
			const chunkName = basename(chunkPath);

			if (completedChunks.has(chunkName)) {
				console.log(
					`  Skipping chunk ${i + 1}/${chunkPaths.length}: ${chunkName} (already done)`,
				);
				continue;
			}

			console.log(
				`  Processing chunk ${i + 1}/${chunkPaths.length}: ${chunkName}...`,
			);
			const chunksArray = [...completedChunks, chunkName];
			const result = db.transaction(() => {
				const processed = processChunk(
					db,
					chunkPath,
					batchSize,
					featureClasses,
				);
				db.prepare(
					"UPDATE ingest_runs SET completedChunks = ?, recordsProcessed = ?, recordsSkipped = ? WHERE id = ?",
				).run(
					JSON.stringify(chunksArray),
					totalProcessed + processed.processed,
					totalSkipped + processed.skipped,
					run.id,
				);
				return processed;
			})();
			totalProcessed += result.processed;
			totalSkipped += result.skipped;
			completedChunks.add(chunkName);
			run.recordsProcessed = totalProcessed;
			run.recordsSkipped = totalSkipped;
			run.completedChunks = chunksArray;

			console.log(
				`  Chunk ${i + 1} done: ${result.processed.toLocaleString()} records (${result.totalLines.toLocaleString()} lines)`,
			);
		}

		if (totalSkipped > 0) {
			console.log(
				`  Skipped ${totalSkipped} first-order divisions without a country or admin1 code`,
			);
		}

		run.status = "completed";
		run.recordsProcessed = totalProcessed;
		run.completedAt = new Date();
	} catch (error) {
		run.status = "failed";
		run.errors.push(error instanceof Error ? error.message : String(error));
	} finally {
		if (generatedChunks.length > 0) {
			rmSync(dirname(generatedChunks[0]), { recursive: true, force: true });
		}
	}

	db.prepare(
		"UPDATE ingest_runs SET status = ?, completedAt = ?, recordsProcessed = ?, recordsSkipped = ?, errors = ? WHERE id = ?",
	).run(
		run.status,
		(run.completedAt ?? new Date()).toISOString(),
		run.recordsProcessed,
		run.recordsSkipped,
		JSON.stringify(run.errors),
		run.id,
	);

	return run;
}

function createNewRun(): GeoNamesRun {
	return {
		id: `geonames_${Date.now()}`,
		source: "geonames",
		startedAt: new Date(),
		status: "running",
		recordsProcessed: 0,
		recordsSkipped: 0,
		errors: [],
		completedChunks: [],
	};
}

function insertRun(db: Database.Database, run: IngestRun): void {
	db.prepare(
		"INSERT INTO ingest_runs (id, source, startedAt, status, recordsProcessed, errors, completedChunks) VALUES (?, ?, ?, ?, ?, ?, ?)",
	).run(
		run.id,
		run.source,
		run.startedAt.toISOString(),
		run.status,
		run.recordsProcessed,
		JSON.stringify(run.errors),
		JSON.stringify(run.completedChunks),
	);
}

function deserializeRun(row: Record<string, unknown>): GeoNamesRun {
	return {
		id: row.id as string,
		source: row.source as string,
		startedAt: new Date(row.startedAt as string),
		completedAt: row.completedAt
			? new Date(row.completedAt as string)
			: undefined,
		status: row.status as IngestRun["status"],
		recordsProcessed: row.recordsProcessed as number,
		recordsSkipped: row.recordsSkipped as number,
		errors: JSON.parse(row.errors as string),
		completedChunks: JSON.parse(row.completedChunks as string),
	};
}

/** Where a source file was obtained and which file the ingest stage reads. */
export interface ResolvedInput {
	/** The snapshot as obtained: the download, or the local file as given. */
	snapshotPath: string;
	/** The file the stage reads; equals the snapshot unless an archive was extracted. */
	inputPath: string;
	/** The download URL, or undefined for a local file. */
	url?: string;
	/** Digest and size of the snapshot; extracted text is named after it. */
	snapshot: FileSnapshot;
}

/** Download the GeoNames dump when no local file is given and extract archives beside it. */
export async function resolveGeoNamesInput(
	options?: IngestGeoNamesOptions,
	force?: boolean,
): Promise<ResolvedInput> {
	if (options?.filePath) {
		const snapshot = await snapshotFile(options.filePath);
		return {
			snapshotPath: options.filePath,
			inputPath: await extractIfZip(options.filePath, snapshot.sha256, force),
			snapshot,
		};
	}

	const url = options?.url ?? DEFAULT_URL;
	const rawName = urlFileName(url, "allCountries.zip");
	const ext = extname(rawName);
	const base = basename(rawName, ext);
	const now = new Date();
	const yearMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
	const fileName = `${base}-${yearMonth}${ext}`;
	const dataDir = options?.dataDir ?? "data";
	const destPath = join(dataDir, fileName);

	await downloadToFile(url, destPath, { force });
	const snapshot = await snapshotFile(destPath);

	return {
		snapshotPath: destPath,
		inputPath: await extractIfZip(destPath, snapshot.sha256, force),
		url,
		snapshot,
	};
}

/**
 * Archives are extracted to a sibling `.txt` named after the archive digest, so text
 * extracted from an earlier archive at the same path is never reused; anything else
 * is read directly.
 */
export async function extractIfZip(
	filePath: string,
	sha256: string,
	force?: boolean,
): Promise<string> {
	if (!filePath.endsWith(".zip")) {
		return filePath;
	}
	const txtPath = filePath.replace(/\.zip$/, `-${sha256.slice(0, 16)}.txt`);
	await extractZipToFile(filePath, "allCountries.txt", txtPath, force);
	return txtPath;
}

function deriveChunksDir(txtPath: string): string {
	const dir = dirname(txtPath);
	const base = basename(txtPath, extname(txtPath));
	return join(dir, `${base}-chunks`);
}

export async function extractZipToFile(
	zipPath: string,
	entryName: string,
	destPath: string,
	force = false,
): Promise<string> {
	if (!force && existsSync(destPath)) {
		console.log(`Using cached extracted file: ${destPath}`);
		return destPath;
	}

	console.log(`Extracting ${entryName} from ${zipPath}...`);
	await writeFileAtomically(destPath, async (temporaryPath) => {
		const stream = await extractZipEntry(createReadStream(zipPath), entryName);
		await pipeline(stream, createWriteStream(temporaryPath));
	});
	console.log(`Extracted to ${destPath}`);
	return destPath;
}

export async function splitAndFilterFile(
	sourcePath: string,
	chunksDir: string,
	featureClasses: string[],
	chunkSize: number,
	yearMonth: string,
): Promise<string[]> {
	if (!Number.isSafeInteger(chunkSize) || chunkSize <= 0) {
		throw new Error("GeoNames chunkSize must be a positive safe integer");
	}
	if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(yearMonth)) {
		throw new Error("Invalid GeoNames chunk month");
	}
	mkdirSync(chunksDir, { recursive: true });
	const workingDir = mkdtempSync(join(chunksDir, ".working-"));
	const input = createReadStream(sourcePath);
	const hash = createHash("sha256").update(
		JSON.stringify({
			version: 3,
			chunkSize,
			featureClasses: [...new Set(featureClasses)].sort(),
		}),
	);
	const hashingStream = new Transform({
		transform(chunk, _encoding, callback) {
			hash.update(chunk);
			callback(null, chunk);
		},
	});
	const rl = createInterface({
		input: hashingStream,
		crlfDelay: Number.POSITIVE_INFINITY,
	});
	// pipe() does not forward source errors to the parser.
	input.on("error", (error) => hashingStream.destroy(error));
	input.pipe(hashingStream);
	const chunkPaths: string[] = [];
	let lines: string[] = [];
	const flush = () => {
		const chunkPath = join(workingDir, `${chunkPaths.length + 1}.txt`);
		writeFileSync(chunkPath, `${lines.join("\n")}\n`);
		chunkPaths.push(chunkPath);
		lines = [];
	};
	try {
		for await (const line of rl) {
			if (line.startsWith("#") || line.trim() === "") continue;
			const fields = line.split("\t");
			if (fields.length < 9) continue;
			// First-order divisions are always kept: they map DB-IP region names to codes.
			if (!featureClasses.includes(fields[6]) && !isAdmin1Feature(fields))
				continue;
			lines.push(line);
			if (lines.length >= chunkSize) flush();
		}
		if (lines.length > 0) flush();
		const identity = hash.digest("hex");
		const completed = chunkPaths.map((chunkPath, index) => {
			const name = `allCountries-${yearMonth}-${identity}-${String(index + 1).padStart(5, "0")}.txt`;
			const destPath = join(workingDir, name);
			renameSync(chunkPath, destPath);
			return destPath;
		});
		if (completed.length === 0)
			rmSync(workingDir, { recursive: true, force: true });
		return completed;
	} catch (error) {
		rmSync(workingDir, { recursive: true, force: true });
		throw error;
	} finally {
		rl.close();
		input.destroy();
		hashingStream.destroy();
	}
}

/**
 * Load one chunk: places of the wanted feature classes go to `geonames_places`, and
 * every first-order division goes to `geonames_admin1` under each of its names. A
 * line stored in neither table (a division without a country or code) is skipped.
 * The alternate names of a populated place go to `geonames_place_alternates`.
 */
export function processChunk(
	db: Database.Database,
	chunkPath: string,
	batchSize: number,
	featureClasses: string[] = DEFAULT_FEATURE_CLASSES,
): { processed: number; totalLines: number; skipped: number } {
	const content = readFileSync(chunkPath, "utf-8");
	const lines = content.split("\n");

	const insertStmt = db.prepare(
		"INSERT OR REPLACE INTO geonames_places (geonameId, countryCode, admin1Code, name, lat, lng, population, nameKey, asciiNameKey, timezone) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
	);
	const insertAdmin1Stmt = db.prepare(
		"INSERT OR IGNORE INTO geonames_admin1 (countryCode, nameKey, admin1Code, geonameId, preferred) VALUES (?, ?, ?, ?, ?)",
	);
	const deleteAlternatesStmt = db.prepare(
		"DELETE FROM geonames_place_alternates WHERE geonameId = ?",
	);
	const insertAlternateStmt = db.prepare(
		"INSERT INTO geonames_place_alternates (geonameId, nameKey) VALUES (?, ?)",
	);

	let batch: GeoNamePlace[] = [];
	let processed = 0;
	let skipped = 0;
	let totalLines = 0;

	const writeBatchTx = db.transaction((places: GeoNamePlace[]) => {
		for (const place of places) {
			insertStmt.run(
				place.geonameId,
				place.countryCode,
				place.admin1Code,
				place.name,
				place.lat,
				place.lng,
				place.population,
				place.nameKey,
				place.asciiNameKey,
				place.timezone,
			);
			// A second import of a place replaces its alternate names, as it replaces the place.
			deleteAlternatesStmt.run(place.geonameId);
			for (const key of place.alternateKeys) {
				insertAlternateStmt.run(place.geonameId, key);
			}
		}
	});

	const writeAdmin1 = (division: GeoNameAdmin1) => {
		for (const key of division.nameKeys) {
			insertAdmin1Stmt.run(
				division.countryCode,
				key,
				division.admin1Code,
				division.geonameId,
				1,
			);
		}
		for (const key of division.alternateKeys) {
			insertAdmin1Stmt.run(
				division.countryCode,
				key,
				division.admin1Code,
				division.geonameId,
				0,
			);
		}
	};

	for (const line of lines) {
		if (line === "") {
			continue;
		}

		totalLines++;

		if (line.startsWith("#") || line.trim() === "") {
			continue;
		}

		const fields = line.split("\t");
		if (fields.length < 9) {
			continue;
		}

		let stored = false;
		if (isAdmin1Feature(fields)) {
			const division = parseAdmin1Line(fields);
			if (division) {
				writeAdmin1(division);
				stored = true;
			}
		}
		if (featureClasses.includes(fields[6])) {
			batch.push(parseGeoNameLine(fields));
			stored = true;
		}
		if (stored) {
			processed++;
		} else {
			skipped++;
		}

		if (batch.length >= batchSize) {
			writeBatchTx(batch);
			batch = [];
		}
	}

	if (batch.length > 0) {
		writeBatchTx(batch);
	}

	return { processed, totalLines, skipped };
}

async function extractZipEntry(
	stream: Readable,
	entryName: string,
): Promise<Readable> {
	return new Promise((resolve, reject) => {
		let entryStream: Readable | undefined;

		const zip = stream.pipe(Parse());

		stream.on("error", (err) => {
			zip.destroy(err);
		});

		zip.on("entry", (entry) => {
			if (entry.path === entryName || entry.path.endsWith(`/${entryName}`)) {
				entryStream = entry as unknown as Readable;
				resolve(entryStream);
			} else {
				entry.autodrain();
			}
		});

		zip.on("close", () => {
			if (!entryStream) {
				reject(new Error(`Entry '${entryName}' not found in zip archive`));
			}
		});

		zip.on("error", (err) => {
			if (entryStream) {
				entryStream.destroy(err);
			} else {
				reject(err);
			}
		});
	});
}

/** Every GeoNames place carries coordinates; a row without valid ones, or with a malformed country, is corrupt. */
export function parseGeoNameLine(fields: string[]): GeoNamePlace {
	const country = parseCountryCode(fields[8]);
	if (country.status === "invalid") {
		throw new Error(
			`Invalid country code for GeoNames record ${fields[0]}: "${fields[8]}"`,
		);
	}
	const countryCode = country.status === "known" ? country.code : "";
	const admin1Code = fields[10] || "";
	const name = fields[1] || "";
	const asciiName = fields[2] || name;
	const coordinates = parseCoordinates(fields[4], fields[5]);
	if (coordinates.status !== "known") {
		throw new Error(
			`Invalid coordinates for GeoNames record ${fields[0]}: "${fields[4]}", "${fields[5]}"`,
		);
	}
	// An empty value means that GeoNames does not give a time zone.
	const timezone = (fields[17] ?? "").trim();
	if (timezone && !isTimezoneName(timezone)) {
		throw new Error(
			`Invalid time zone for GeoNames record ${fields[0]}: "${timezone}"`,
		);
	}

	const nameKey = normalizePlaceName(name);
	const asciiNameKey = normalizePlaceName(asciiName);

	return {
		geonameId: Number.parseInt(fields[0], 10) || 0,
		countryCode,
		admin1Code,
		name,
		lat: coordinates.lat,
		lng: coordinates.lng,
		population: Number.parseInt(fields[14], 10) || 0,
		nameKey,
		asciiNameKey,
		// The matcher finds a place only in its country, and it uses these keys only for a populated place.
		alternateKeys:
			countryCode !== "" && fields[6] === POPULATED_PLACE_CLASS
				? alternateNameKeys(fields[3], new Set([nameKey, asciiNameKey]))
				: [],
		timezone,
	};
}

/** The distinct keys of a comma-separated alternate name field, without the blank key and the primary keys. */
function alternateNameKeys(field: string, primary: Set<string>): string[] {
	return [
		...new Set(
			field
				.split(",")
				.map(normalizePlaceName)
				.filter((key) => key !== "" && !primary.has(key)),
		),
	];
}

/** Whether a GeoNames line describes a first-order administrative division. */
export function isAdmin1Feature(fields: string[]): boolean {
	return fields[6] === "A" && fields[7] === "ADM1";
}

/**
 * The names a first-order division answers to, or undefined when the line has no
 * country or admin1 code and so cannot map any region name. A malformed country
 * code is corrupt, as for places.
 */
export function parseAdmin1Line(fields: string[]): GeoNameAdmin1 | undefined {
	const country = parseCountryCode(fields[8]);
	if (country.status === "invalid") {
		throw new Error(
			`Invalid country code for GeoNames record ${fields[0]}: "${fields[8]}"`,
		);
	}
	const admin1Code = fields[10] || "";
	if (country.status !== "known" || admin1Code === "") {
		return undefined;
	}

	const name = fields[1] || "";
	const nameKeys = [
		...new Set(
			[name, fields[2] || name].map(normalizePlaceName).filter(Boolean),
		),
	];
	const alternateKeys = alternateNameKeys(fields[3], new Set(nameKeys));

	return {
		geonameId: Number.parseInt(fields[0], 10) || 0,
		countryCode: country.code,
		admin1Code,
		nameKeys,
		alternateKeys,
	};
}

// --- Alternate names ingest ---

export interface IngestAlternateNamesOptions {
	filePath: string;
	batchSize?: number;
}

export function parseAlternateNameLine(
	fields: string[],
): GeoNameAlternateName | undefined {
	if (fields.length < 4) {
		return undefined;
	}

	const alternateName = fields[3] || "";
	if (alternateName.trim() === "") {
		return undefined;
	}

	const isHistoric = fields[7] === "1";
	if (isHistoric) {
		return undefined;
	}

	const isoLanguage = fields[2] || "";

	// Skip non-name identifiers (links, postcodes, IATA codes, etc.)
	if (
		isoLanguage === "link" ||
		isoLanguage === "post" ||
		isoLanguage === "iata" ||
		isoLanguage === "icao" ||
		isoLanguage === "faac" ||
		isoLanguage === "fr_1793" ||
		isoLanguage === "wkdt"
	) {
		return undefined;
	}

	return {
		alternateNameId: Number.parseInt(fields[0], 10) || 0,
		geonameId: Number.parseInt(fields[1], 10) || 0,
		isoLanguage,
		alternateName,
		isPreferredName: fields[4] === "1",
		isShortName: fields[5] === "1",
		isColloquial: fields[6] === "1",
		isHistoric: false,
	};
}

export function processAlternateNamesChunk(
	db: Database.Database,
	chunkPath: string,
	batchSize: number,
): { processed: number; totalLines: number } {
	const content = readFileSync(chunkPath, "utf-8");
	const lines = content.split("\n");

	const insertStmt = db.prepare(
		"INSERT OR REPLACE INTO geonames_alternate_names (alternateNameId, geonameId, isoLanguage, alternateName, isPreferredName, isShortName, isColloquial, isHistoric) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
	);

	let batch: GeoNameAlternateName[] = [];
	let processed = 0;
	let totalLines = 0;

	const writeBatchTx = db.transaction((names: GeoNameAlternateName[]) => {
		for (const name of names) {
			insertStmt.run(
				name.alternateNameId,
				name.geonameId,
				name.isoLanguage,
				name.alternateName,
				name.isPreferredName ? 1 : 0,
				name.isShortName ? 1 : 0,
				name.isColloquial ? 1 : 0,
				0, // isHistoric is always false here; parseAlternateNameLine filters historic entries
			);
		}
	});

	for (const line of lines) {
		if (line === "") {
			continue;
		}

		totalLines++;

		if (line.startsWith("#") || line.trim() === "") {
			continue;
		}

		const fields = line.split("\t");
		const parsed = parseAlternateNameLine(fields);
		if (!parsed) {
			continue;
		}

		batch.push(parsed);

		if (batch.length >= batchSize) {
			writeBatchTx(batch);
			processed += batch.length;
			batch = [];
		}
	}

	if (batch.length > 0) {
		writeBatchTx(batch);
		processed += batch.length;
	}

	return { processed, totalLines };
}
