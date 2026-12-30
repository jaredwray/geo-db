import { existsSync, linkSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { close, open } from "../db.js";
import { getDbipCsvStream } from "../dbip/ingest.js";
import { errorMessage } from "../errors.js";
import { ingestGeoNames } from "../geonames/ingest.js";
import { ingestPostalCodes } from "../geonames/postal.js";
import { loadAsnResolver } from "../iptoasn/load.js";
import {
	acquireSources,
	readSourcePin,
	recordSourceSnapshots,
	type SourceFileOptions,
	type SourceIntake,
	type SourcePin,
	type SourceSnapshot,
	sourceManifestPath,
	verifySourcePin,
	writeSourceManifest,
} from "../sources/intake.js";
import type { IngestRun } from "../types.js";
import { buildCanonical } from "./canonical.js";

/** Mirrors the shared contracts identifier so a candidate can name its release prefix. */
const RELEASE_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;

export function isValidReleaseId(releaseId: string): boolean {
	return RELEASE_ID_PATTERN.test(releaseId);
}

export type { SourceFileOptions };

export interface CandidateOptions {
	/** Identifies the entire run; defaults to the UTC date when the run starts. */
	releaseId?: string;
	/** Source cache directory and the default location of promoted releases. */
	dataDir?: string;
	/** Promoted database path; defaults to `<dataDir>/geoip-<releaseId>.db`. */
	outputPath?: string;
	/** Re-download cached sources instead of reusing them. */
	force?: boolean;
	/** JSON listing the exact bytes every source must have; any difference fails the run before a stage runs. */
	pinPath?: string;
	batchSize?: number;
	chunkSize?: number;
	geonames?: SourceFileOptions;
	postal?: SourceFileOptions;
	dbip?: SourceFileOptions;
	iptoasn?: { urlV4?: string; urlV6?: string; filePaths?: string[] };
}

export interface CandidateBuild {
	releaseId: string;
	/** Promoted location; it exists on disk only when the status is completed. */
	outputPath: string;
	/** Sidecar listing the source snapshots; written beside a promoted release. */
	manifestPath: string;
	status: "completed" | "failed";
	startedAt: Date;
	completedAt: Date;
	/** Every source the candidate was built from, in acquisition order; empty until intake completes. */
	sources: SourceSnapshot[];
	/** Persisted stage outcomes in execution order; a failed stage is the last entry. */
	stages: IngestRun[];
	errors: string[];
}

/**
 * Build every stage into one fresh SQLite candidate and promote it only after all
 * of them complete. Existing releases are never opened, appended to, or replaced.
 */
export async function buildCandidate(
	options: CandidateOptions,
): Promise<CandidateBuild> {
	const startedAt = new Date();
	const dataDir = options.dataDir ?? "data";
	const releaseId = options.releaseId ?? startedAt.toISOString().slice(0, 10);
	const outputPath =
		options.outputPath ?? join(dataDir, `geoip-${releaseId}.db`);
	const build: CandidateBuild = {
		releaseId,
		outputPath,
		manifestPath: sourceManifestPath(outputPath),
		status: "failed",
		startedAt,
		completedAt: startedAt,
		sources: [],
		stages: [],
		errors: [],
	};
	let stagingDir: string | undefined;
	try {
		if (!isValidReleaseId(releaseId)) {
			throw new Error(`Invalid release ID: ${releaseId}`);
		}
		if (existsSync(outputPath)) {
			throw new Error(`Release ${releaseId} already exists: ${outputPath}`);
		}
		const pin = options.pinPath ? readSourcePin(options.pinPath) : undefined;
		const sources = await intakeSources(build, options, dataDir, pin);
		// Stage beside the destination so promotion never crosses filesystems, and
		// only once every source is in hand so an intake failure touches nothing there.
		mkdirSync(dirname(outputPath), { recursive: true });
		stagingDir = mkdtempSync(
			join(dirname(outputPath), `.${basename(outputPath)}-`),
		);
		const candidatePath = join(stagingDir, "candidate.db");
		await populateCandidate(candidatePath, build, options, sources);
		promoteCandidate(candidatePath, outputPath, releaseId);
		build.status = "completed";
		writeSourceManifest(build.manifestPath, releaseId, build.sources);
	} catch (error) {
		build.errors.push(errorMessage(error));
	} finally {
		if (stagingDir) {
			removeStagingDir(build, stagingDir);
		}
	}
	build.completedAt = new Date();
	return build;
}

/** Obtain and digest every source, and refuse to run any stage on bytes that differ from the pin. */
async function intakeSources(
	build: CandidateBuild,
	options: CandidateOptions,
	dataDir: string,
	pin: SourcePin | undefined,
): Promise<SourceIntake> {
	const sources = await acquireSources({
		dataDir,
		force: options.force ?? false,
		geonames: options.geonames,
		postal: options.postal,
		dbip: options.dbip,
		iptoasn: options.iptoasn,
	});
	build.sources = sources.snapshots;
	for (const snapshot of sources.snapshots) {
		console.log(
			`Source ${snapshot.id}: ${snapshot.bytes} bytes, sha256 ${snapshot.sha256}, from ${snapshot.url}`,
		);
	}
	if (pin) {
		verifySourcePin(pin, sources.snapshots);
		console.log(`Sources match the pin ${options.pinPath}`);
	}
	return sources;
}

/** Report a cleanup failure beside the primary outcome instead of replacing it. */
function removeStagingDir(build: CandidateBuild, stagingDir: string): void {
	try {
		rmSync(stagingDir, { recursive: true, force: true });
	} catch (error) {
		build.errors.push(
			`Unable to remove staging directory ${stagingDir}: ${errorMessage(error)}`,
		);
	}
}

/** Run every stage against the acquired inputs; nothing here downloads or extracts. */
async function populateCandidate(
	candidatePath: string,
	build: CandidateBuild,
	options: CandidateOptions,
	sources: SourceIntake,
): Promise<void> {
	const db = open(candidatePath);
	try {
		const setMetadata = db.prepare(
			"INSERT INTO release_metadata (key, value) VALUES (?, ?)",
		);
		setMetadata.run("releaseId", build.releaseId);
		recordSourceSnapshots(db, sources.snapshots);
		await runStage(build, "GeoNames ingest", () =>
			ingestGeoNames(db, {
				filePath: sources.geonamesPath,
				batchSize: options.batchSize,
				chunkSize: options.chunkSize,
			}),
		);
		await runStage(build, "Postal code ingest", () =>
			ingestPostalCodes(db, {
				filePath: sources.postalPath,
				batchSize: options.batchSize,
			}),
		);
		console.log("Loading ASN data into memory...");
		const asnResolver = await loadAsnResolver({
			filePaths: sources.iptoasnPaths,
		});
		console.log("Streaming DB-IP CSV...");
		const csvStream = await getDbipCsvStream({ filePath: sources.dbipPath });
		const canonical = await runStage(build, "Canonical build", () =>
			buildCanonical(db, {
				asnResolver,
				csvStream,
				batchSize: options.batchSize,
			}),
		);
		if (canonical.recordsProcessed === 0) {
			throw new Error("Candidate contains no IP ranges");
		}
		setMetadata.run("createdAt", new Date().toISOString());
	} finally {
		close(db);
	}
}

/** Stop at the first stage whose persisted outcome is not a clean completion. */
async function runStage(
	build: CandidateBuild,
	label: string,
	execute: () => Promise<IngestRun>,
): Promise<IngestRun> {
	const run = await execute();
	build.stages.push(run);
	console.log(
		`${label} ${run.status}: ${run.recordsProcessed} records processed`,
	);
	if (run.status !== "completed" || run.errors.length > 0) {
		throw new Error(`${label} failed: ${run.errors.join("; ")}`);
	}
	return run;
}

/** Link into place so an existing release can never be replaced by a later run. */
export function promoteCandidate(
	candidatePath: string,
	outputPath: string,
	releaseId: string,
): void {
	try {
		linkSync(candidatePath, outputPath);
	} catch (error) {
		if ((error as NodeJS.ErrnoException | undefined)?.code === "EEXIST") {
			throw new Error(`Release ${releaseId} already exists: ${outputPath}`);
		}
		throw error;
	}
}

/** Print the outcome and translate it into an exit status for command chains. */
export async function runCandidateCommand(
	options: CandidateOptions,
): Promise<number> {
	const build = await buildCandidate(options);
	if (build.status === "completed") {
		console.log(`Candidate ${build.releaseId} promoted to ${build.outputPath}`);
		console.log(`Source manifest: ${build.manifestPath}`);
	}
	if (build.errors.length > 0) {
		console.error(
			`Candidate ${build.releaseId} ${build.status}:`,
			build.errors,
		);
	}
	// Only a promoted candidate without reported errors succeeds.
	return build.status === "completed" && build.errors.length === 0 ? 0 : 1;
}
