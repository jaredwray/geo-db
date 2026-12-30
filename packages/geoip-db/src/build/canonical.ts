import type Database from "better-sqlite3";
import { parse } from "csv-parse";
import { parseDbipRow } from "../dbip/ingest.js";
import type { AsnResolver } from "../derive/asn.js";
import {
	type CityAliasResolver,
	createCityAliasResolver,
} from "../derive/cityAliases.js";
import { createGeonameIdResolver } from "../derive/geonameId.js";
import {
	createPostalCodeResolver,
	type PostalCodeResolver,
} from "../derive/postalCode.js";
import { lookupTimezone } from "../derive/timezone.js";
import { globalSegmentsV4, globalSegmentsV6 } from "../ip/scope.js";
import type { IngestRun } from "../types.js";
import {
	validateCanonicalCoordinates,
	validateCanonicalCountries,
	validateCanonicalRanges,
} from "./ranges.js";

export interface BuildOptions {
	batchSize?: number;
	enrichTimezone?: boolean;
	enrichGeonameId?: boolean;
	enrichCityAliases?: boolean;
	enrichPostalCode?: boolean;
	enrichAsn?: boolean;
	/** Pre-built ASN resolver (loaded from iptoasn files into memory) */
	asnResolver?: AsnResolver;
	/** Readable stream of the dbip CSV data */
	csvStream?: NodeJS.ReadableStream;
}

const DEFAULT_BATCH_SIZE = 5000;

export async function buildCanonical(
	db: Database.Database,
	options?: BuildOptions,
): Promise<IngestRun> {
	const batchSize = options?.batchSize ?? DEFAULT_BATCH_SIZE;
	const enrichTz = options?.enrichTimezone ?? true;
	const enrichGeoname = options?.enrichGeonameId ?? true;
	const enrichPostal = options?.enrichPostalCode ?? true;

	const runId = `build_${Date.now()}`;
	const run: IngestRun = {
		id: runId,
		source: "canonical_build",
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

	const resolver = enrichGeoname ? createGeonameIdResolver(db) : undefined;
	const enrichAliases = options?.enrichCityAliases ?? true;
	const hasAlternateNames = enrichAliases
		? (
				db
					.prepare(
						"SELECT COUNT(*) as count FROM geonames_alternate_names LIMIT 1",
					)
					.get() as { count: number }
			).count > 0
		: false;
	const aliasResolver = hasAlternateNames
		? createCityAliasResolver(db)
		: undefined;
	const postalResolver = enrichPostal
		? createPostalCodeResolver(db)
		: undefined;
	const enrichAsn = options?.enrichAsn ?? true;
	const asnResolver = enrichAsn
		? (options?.asnResolver ?? undefined)
		: undefined;
	const tzCache = new Map<string, string>();
	let v4Count = 0;
	let v6Count = 0;
	let skipped = 0;

	try {
		if (!options?.csvStream) {
			throw new Error("csvStream is required for buildCanonical");
		}

		const parser = parse({
			columns: false,
			skipEmptyLines: true,
			relaxColumnCount: true,
		});
		// pipe() does not forward source errors; unreadable input must fail the run.
		options.csvStream.on("error", (error: Error) => parser.destroy(error));
		options.csvStream.pipe(parser);

		const insertV4Stmt = db.prepare(
			'INSERT INTO geoip_v4_ranges (start, "end", country, region, city, cityAliases, postalCode, lat, lng, timezone, geonameId, asn, asnOrg, asnCountry, networkType, locationConfidence, runId, updatedAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
		);
		const insertV6Stmt = db.prepare(
			"INSERT INTO geoip_v6_ranges (startBin, endBin, country, region, city, cityAliases, postalCode, lat, lng, timezone, geonameId, asn, asnOrg, asnCountry, networkType, locationConfidence, runId, updatedAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
		);

		const insertV4Batch = db.transaction((docs: Record<string, unknown>[]) => {
			for (const doc of docs) {
				const cityAliasesJson =
					typeof doc.cityAliases === "string"
						? doc.cityAliases
						: JSON.stringify(doc.cityAliases ?? []);
				insertV4Stmt.run(
					doc.start,
					doc.end,
					doc.country,
					doc.region,
					doc.city,
					cityAliasesJson,
					doc.postalCode,
					doc.lat,
					doc.lng,
					doc.timezone,
					doc.geonameId,
					doc.asn ?? 0,
					doc.asnOrg ?? "",
					doc.asnCountry ?? "",
					doc.networkType ?? "",
					doc.locationConfidence as string,
					doc.runId,
					doc.updatedAt,
				);
			}
		});

		const insertV6Batch = db.transaction((docs: Record<string, unknown>[]) => {
			for (const doc of docs) {
				const cityAliasesJson =
					typeof doc.cityAliases === "string"
						? doc.cityAliases
						: JSON.stringify(doc.cityAliases ?? []);
				insertV6Stmt.run(
					doc.startBin,
					doc.endBin,
					doc.country,
					doc.region,
					doc.city,
					cityAliasesJson,
					doc.postalCode,
					doc.lat,
					doc.lng,
					doc.timezone,
					doc.geonameId,
					doc.asn ?? 0,
					doc.asnOrg ?? "",
					doc.asnCountry ?? "",
					doc.networkType ?? "",
					doc.locationConfidence as string,
					doc.runId,
					doc.updatedAt,
				);
			}
		});

		let v4Batch: Record<string, unknown>[] = [];
		let v6Batch: Record<string, unknown>[] = [];
		let recordNumber = 0;
		let trimmed = 0;

		for await (const row of parser) {
			recordNumber++;
			const record = parseDbipRow(row as string[], runId);
			if (!record) {
				throw new Error(`Invalid DB-IP row at CSV record ${recordNumber}`);
			}

			// Special-purpose address space has no location: drop it from the row,
			// which may leave nothing, the row unchanged, or several global pieces.
			const segments = globalSegments(record);
			if (segments.length === 0) {
				skipped++;
				continue;
			}
			if (segments.length > 1 || !coversWholeRow(record, segments[0])) {
				trimmed++;
			}

			for (const segment of segments) {
				const enriched = enrichRecord(
					{ ...record.doc, ...segment },
					enrichTz,
					resolver,
					aliasResolver,
					postalResolver,
					asnResolver,
					tzCache,
				);

				if (record.type === "v4") {
					v4Batch.push(enriched);
					if (v4Batch.length >= batchSize) {
						insertV4Batch(v4Batch);
						v4Count += v4Batch.length;
						v4Batch = [];
						console.log(`  geoip_v4_ranges: ${v4Count} records processed`);
					}
				} else {
					v6Batch.push(enriched);
					if (v6Batch.length >= batchSize) {
						insertV6Batch(v6Batch);
						v6Count += v6Batch.length;
						v6Batch = [];
						console.log(`  geoip_v6_ranges: ${v6Count} records processed`);
					}
				}
			}
		}
		console.log(
			`Special-purpose address space: ${skipped} DB-IP rows skipped, ${trimmed} trimmed`,
		);

		// Flush remaining
		if (v4Batch.length > 0) {
			insertV4Batch(v4Batch);
			v4Count += v4Batch.length;
		}

		if (v6Batch.length > 0) {
			insertV6Batch(v6Batch);
			v6Count += v6Batch.length;
		}

		validateCanonicalRanges(db);
		validateCanonicalCoordinates(db);
		validateCanonicalCountries(db);
		console.log(`Build complete: ${v4Count} v4, ${v6Count} v6 records`);

		run.status = "completed";
		run.completedAt = new Date();
	} catch (error) {
		run.status = "failed";
		run.errors.push(error instanceof Error ? error.message : String(error));
	}
	// Counters advance only after a batch commits, including on failed builds.
	run.recordsProcessed = v4Count + v6Count;
	run.recordsSkipped = skipped;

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

type ParsedRow = NonNullable<ReturnType<typeof parseDbipRow>>;

/** The globally reachable parts of a DB-IP row, as endpoints the tables store. */
function globalSegments(record: ParsedRow): Record<string, unknown>[] {
	return record.type === "v4"
		? globalSegmentsV4(record.doc.start as number, record.doc.end as number)
		: globalSegmentsV6(
				record.doc.startBin as Buffer,
				record.doc.endBin as Buffer,
			);
}

function coversWholeRow(
	record: ParsedRow,
	segment: Record<string, unknown>,
): boolean {
	return record.type === "v4"
		? segment.start === record.doc.start && segment.end === record.doc.end
		: (segment.startBin as Buffer).equals(record.doc.startBin as Buffer) &&
				(segment.endBin as Buffer).equals(record.doc.endBin as Buffer);
}

export function enrichRecord(
	doc: Record<string, unknown>,
	enrichTz: boolean,
	resolver: ReturnType<typeof createGeonameIdResolver> | undefined,
	aliasResolver: CityAliasResolver | undefined,
	postalResolver: PostalCodeResolver | undefined,
	asnResolver: AsnResolver | undefined,
	tzCache: Map<string, string>,
): Record<string, unknown> {
	const lat = doc.lat as number;
	const lng = doc.lng as number;

	if (enrichTz && !doc.timezone && (lat !== 0 || lng !== 0)) {
		const cacheKey = `${Math.round(lat * 100)}:${Math.round(lng * 100)}`;
		let tz = tzCache.get(cacheKey);
		if (tz === undefined) {
			tz = lookupTimezone(lat, lng);
			tzCache.set(cacheKey, tz);
		}

		doc.timezone = tz;
	}

	if (resolver && !doc.geonameId) {
		const country = doc.country as string;
		const region = doc.region as string;
		const city = doc.city as string;
		doc.geonameId = resolver.resolve(country, region, city, lat, lng);
	}

	if (aliasResolver && doc.geonameId) {
		const city = doc.city as string;
		doc.cityAliases = aliasResolver.resolve(doc.geonameId as number, city);
	}

	if (postalResolver && !doc.postalCode) {
		const country = doc.country as string;
		doc.postalCode = postalResolver.resolve(country, lat, lng);
	}

	if (asnResolver && !doc.asn) {
		const isV4 = doc.start !== undefined;
		const result = isV4
			? asnResolver.resolveV4(doc.start as number, doc.end as number)
			: asnResolver.resolveV6(doc.startBin as Buffer, doc.endBin as Buffer);
		doc.asn = result.asn;
		doc.asnOrg = result.asnOrg;
		doc.asnCountry = result.asnCountry;
		doc.networkType = result.networkType;
	}

	// Network metadata is not evidence of physical location or its accuracy.
	// Keep the legacy column empty until a calibrated confidence policy exists.
	doc.locationConfidence = "";

	return doc;
}
