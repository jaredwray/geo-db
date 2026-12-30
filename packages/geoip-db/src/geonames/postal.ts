import { createReadStream } from "node:fs";
import { basename, extname, join } from "node:path";
import { createInterface } from "node:readline";
import type Database from "better-sqlite3";
import { downloadToFile } from "../download.js";
import { errorMessage } from "../errors.js";
import { parseCoordinates } from "../geo/coordinates.js";
import { parseCountryCode } from "../geo/country.js";
import { snapshotFile } from "../sources/snapshot.js";
import { urlFileName } from "../sources/url.js";
import type { IngestRun } from "../types.js";
import { extractIfZip, type ResolvedInput } from "./ingest.js";

export interface PostalCodeRecord {
	countryCode: string;
	postalCode: string;
	placeName: string;
	admin1Code: string;
	lat: number;
	lng: number;
}

export interface IngestPostalOptions {
	url?: string;
	filePath?: string;
	dataDir?: string;
	force?: boolean;
	batchSize?: number;
}

const DEFAULT_URL = "https://download.geonames.org/export/zip/allCountries.zip";
const DEFAULT_BATCH_SIZE = 5000;

export function parsePostalCodeLine(
	fields: string[],
): PostalCodeRecord | undefined {
	if (fields.length < 12) {
		return undefined;
	}

	const postalCode = fields[1] || "";
	const placeName = fields[2] || "";
	const admin1Code = fields[4] || "";
	// A row without a postal code is unusable whatever else it carries, so it is skipped unchecked.
	if (!postalCode) {
		return undefined;
	}
	const country = parseCountryCode(fields[0]);
	if (country.status === "invalid") {
		throw new Error(
			`Invalid country code for postal code ${postalCode}: "${fields[0]}"`,
		);
	}
	// Estimates are looked up by country, so a row without one can never be used.
	if (country.status === "blank") {
		return undefined;
	}
	const countryCode = country.code;
	const coordinates = parseCoordinates(fields[9], fields[10]);
	if (coordinates.status === "invalid") {
		throw new Error(
			`Invalid coordinates for postal code ${countryCode} ${postalCode}: "${fields[9]}", "${fields[10]}"`,
		);
	}

	// A row without coordinates cannot support a nearest-neighbour estimate.
	if (
		coordinates.status === "blank" ||
		(coordinates.lat === 0 && coordinates.lng === 0)
	) {
		return undefined;
	}

	const { lat, lng } = coordinates;
	return { countryCode, postalCode, placeName, admin1Code, lat, lng };
}

export async function ingestPostalCodes(
	db: Database.Database,
	options?: IngestPostalOptions,
): Promise<IngestRun> {
	const batchSize = options?.batchSize ?? DEFAULT_BATCH_SIZE;
	const force = options?.force ?? false;

	const run: IngestRun = {
		id: `postal_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
		source: "geonames_postal",
		startedAt: new Date(),
		status: "running",
		recordsProcessed: 0,
		errors: [],
	};

	db.prepare(
		"INSERT INTO ingest_runs (id, source, startedAt, status, recordsProcessed, errors, completedChunks) VALUES (?, ?, ?, ?, ?, ?, ?)",
	).run(
		run.id,
		run.source,
		run.startedAt.toISOString(),
		run.status,
		run.recordsProcessed,
		JSON.stringify(run.errors),
		"[]",
	);

	try {
		const { inputPath: txtPath } = await resolvePostalInput(options, force);

		const processed = force
			? await replacePostalFile(db, txtPath, batchSize)
			: await processPostalFile(db, txtPath, batchSize);

		run.status = "completed";
		run.recordsProcessed = processed;
		run.completedAt = new Date();
	} catch (error) {
		run.status = "failed";
		run.errors.push(error instanceof Error ? error.message : String(error));
	}

	db.prepare(
		"UPDATE ingest_runs SET status = ?, completedAt = ?, recordsProcessed = ?, errors = ? WHERE id = ?",
	).run(
		run.status,
		(run.completedAt ?? new Date()).toISOString(),
		run.recordsProcessed,
		JSON.stringify(run.errors),
		run.id,
	);

	return run;
}

/** Download the postal dump when no local file is given and extract archives beside it. */
export async function resolvePostalInput(
	options?: IngestPostalOptions,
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
	// The name is the URL's last path segment, so the cache path stays inside dataDir.
	const rawName = urlFileName(url, "allCountries.zip");
	const ext = extname(rawName);
	const base = basename(rawName, ext);
	const now = new Date();
	const yearMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
	const fileName = `postal-${base}-${yearMonth}${ext}`;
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

export async function processPostalFile(
	db: Database.Database,
	filePath: string,
	batchSize: number,
): Promise<number> {
	const insertStmt = db.prepare(
		"INSERT INTO geonames_postal_codes (countryCode, postalCode, placeName, admin1Code, lat, lng) VALUES (?, ?, ?, ?, ?, ?)",
	);
	return processPostalRows(db, filePath, batchSize, insertStmt);
}

async function replacePostalFile(
	db: Database.Database,
	filePath: string,
	batchSize: number,
): Promise<number> {
	// Keep the live table and its indexes intact while the input is processed.
	db.exec(
		"CREATE TEMP TABLE geonames_postal_refresh AS SELECT countryCode, postalCode, placeName, admin1Code, lat, lng FROM main.geonames_postal_codes WHERE 0",
	);
	try {
		const insertStmt = db.prepare(
			"INSERT INTO temp.geonames_postal_refresh (countryCode, postalCode, placeName, admin1Code, lat, lng) VALUES (?, ?, ?, ?, ?, ?)",
		);
		const processed = await processPostalRows(
			db,
			filePath,
			batchSize,
			insertStmt,
		);
		if (processed === 0)
			throw new Error("Postal refresh contains no usable records");
		db.transaction(() => {
			db.exec("DELETE FROM main.geonames_postal_codes");
			db.exec(
				"INSERT INTO main.geonames_postal_codes (countryCode, postalCode, placeName, admin1Code, lat, lng) SELECT countryCode, postalCode, placeName, admin1Code, lat, lng FROM temp.geonames_postal_refresh",
			);
		})();
		return processed;
	} finally {
		db.exec("DROP TABLE temp.geonames_postal_refresh");
	}
}

async function processPostalRows(
	db: Database.Database,
	filePath: string,
	batchSize: number,
	insertStmt: Database.Statement,
): Promise<number> {
	const insertBatch = db.transaction((records: PostalCodeRecord[]) => {
		for (const r of records) {
			insertStmt.run(
				r.countryCode,
				r.postalCode,
				r.placeName,
				r.admin1Code,
				r.lat,
				r.lng,
			);
		}
	});

	if (filePath.includes("..")) {
		throw new Error("Invalid file path");
	}

	const rl = createInterface({
		input: createReadStream(filePath, { encoding: "utf8" }),
		crlfDelay: Number.POSITIVE_INFINITY,
	});

	let batch: PostalCodeRecord[] = [];
	let processed = 0;
	let lineNumber = 0;

	for await (const line of rl) {
		lineNumber++;
		if (!line || line.startsWith("#")) {
			continue;
		}

		let record: PostalCodeRecord | undefined;
		try {
			record = parsePostalCodeLine(line.split("\t"));
		} catch (error) {
			throw new Error(`${filePath}:${lineNumber}: ${errorMessage(error)}`);
		}
		if (!record) {
			continue;
		}

		batch.push(record);
		if (batch.length >= batchSize) {
			insertBatch(batch);
			processed += batch.length;
			batch = [];
			if (processed % 50000 === 0) {
				console.log(`  Postal codes: ${processed} records processed`);
			}
		}
	}

	if (batch.length > 0) {
		insertBatch(batch);
		processed += batch.length;
	}

	console.log(`Postal codes complete: ${processed} records`);
	return processed;
}
