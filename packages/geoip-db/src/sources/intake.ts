import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import type Database from "better-sqlite3";
import { z } from "zod";
import { resolveDbipInput } from "../dbip/ingest.js";
import { errorMessage } from "../errors.js";
import { resolveGeoNamesInput } from "../geonames/ingest.js";
import { resolvePostalInput } from "../geonames/postal.js";
import { resolveIptoasnInputs } from "../iptoasn/load.js";
import { type FileSnapshot, snapshotFile } from "./snapshot.js";
import { redactUrl } from "./url.js";

/** What a candidate records about one input file; column names follow the release contracts. */
export interface SourceSnapshot {
	/** `geonames`, `geonames_postal`, `iptoasn_v4`/`iptoasn_v6` (or `iptoasn_<n>` for local files), `dbip`. */
	id: string;
	/** The download URL without credentials or query, or a `file:` URL for a local file. */
	url: string;
	/** When the local snapshot file was last written: the download time for cached downloads. */
	retrievedAt: string;
	bytes: number;
	sha256: string;
}

export interface SourceFileOptions {
	url?: string;
	filePath?: string;
}

export interface SourceOptions {
	dataDir: string;
	force: boolean;
	geonames?: SourceFileOptions;
	postal?: SourceFileOptions;
	dbip?: SourceFileOptions;
	iptoasn?: { urlV4?: string; urlV6?: string; filePaths?: string[] };
}

/** Every stage input for one candidate, with the snapshot each was derived from. */
export interface SourceIntake {
	geonamesPath: string;
	postalPath: string;
	iptoasnPaths: string[];
	dbipPath: string;
	snapshots: SourceSnapshot[];
}

const sourceIdSchema = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/);

/** A pin lists the exact bytes each source must have; a sidecar from an earlier build is one. */
export const sourcePinSchema = z.object({
	sources: z
		.array(
			z.object({
				id: sourceIdSchema,
				sha256: z.string().regex(/^[a-f0-9]{64}$/),
				bytes: z.number().int().nonnegative(),
			}),
		)
		.min(1)
		.refine(
			(sources) =>
				new Set(sources.map((source) => source.id)).size === sources.length,
			"Source identifiers must be unique",
		),
});

export type SourcePin = z.infer<typeof sourcePinSchema>;

/** Obtain every source (downloading when no local file is given) and digest each snapshot. */
export async function acquireSources(
	options: SourceOptions,
): Promise<SourceIntake> {
	const { dataDir, force } = options;
	// The sources are independent, so they are fetched and extracted concurrently.
	const [geonames, postal, iptoasn, dbip] = await settleAll([
		resolveGeoNamesInput({ ...options.geonames, dataDir }, force),
		resolvePostalInput({ ...options.postal, dataDir }, force),
		resolveIptoasnInputs({ ...options.iptoasn, dataDir, force }),
		resolveDbipInput({ ...options.dbip, dataDir, force }),
	]);
	const snapshots: SourceSnapshot[] = [
		toSnapshot("geonames", geonames),
		toSnapshot("geonames_postal", postal),
	];
	for (const input of iptoasn) {
		snapshots.push(
			toSnapshot(input.id, {
				...input,
				snapshot: await snapshotFile(input.snapshotPath),
			}),
		);
	}
	snapshots.push(
		toSnapshot("dbip", {
			...dbip,
			snapshot: await snapshotFile(dbip.snapshotPath),
		}),
	);
	return {
		geonamesPath: geonames.inputPath,
		postalPath: postal.inputPath,
		iptoasnPaths: iptoasn.map((input) => input.inputPath),
		dbipPath: dbip.snapshotPath,
		snapshots,
	};
}

/**
 * Wait for every acquisition to settle before failing, so a rejected source never
 * leaves another download running after the run has already reported failure.
 */
async function settleAll<T extends readonly unknown[] | []>(
	values: T,
): Promise<{ -readonly [P in keyof T]: Awaited<T[P]> }> {
	const settled = await Promise.allSettled(values as readonly unknown[]);
	const failures = settled.filter(
		(result): result is PromiseRejectedResult => result.status === "rejected",
	);
	if (failures.length === 1) {
		throw failures[0].reason;
	}
	if (failures.length > 1) {
		throw new Error(
			failures.map((failure) => errorMessage(failure.reason)).join("; "),
		);
	}
	return settled.map(
		(result) => (result as PromiseFulfilledResult<unknown>).value,
	) as unknown as { -readonly [P in keyof T]: Awaited<T[P]> };
}

/** Record a download by its redacted URL and a local file by its `file:` URL. */
function toSnapshot(
	id: string,
	input: { snapshotPath: string; url?: string; snapshot: FileSnapshot },
): SourceSnapshot {
	return {
		id,
		url: input.url
			? redactUrl(input.url)
			: pathToFileURL(input.snapshotPath).href,
		...input.snapshot,
	};
}

/** Parse a pin file, rejecting anything that could not verify every source exactly. */
export function readSourcePin(pinPath: string): SourcePin {
	let parsed: unknown;
	try {
		parsed = JSON.parse(readFileSync(pinPath, "utf8"));
	} catch (error) {
		throw new Error(
			`Unable to read source pin ${pinPath}: ${errorMessage(error)}`,
		);
	}
	const result = sourcePinSchema.safeParse(parsed);
	if (!result.success) {
		throw new Error(
			`Invalid source pin ${pinPath}: ${z.prettifyError(result.error)}`,
		);
	}
	return result.data;
}

/** Every acquired source must be pinned with the same bytes, and every pinned source must be used. */
export function verifySourcePin(
	pin: SourcePin,
	snapshots: SourceSnapshot[],
): void {
	const pinned = new Map(pin.sources.map((source) => [source.id, source]));
	const problems: string[] = [];
	for (const snapshot of snapshots) {
		const expected = pinned.get(snapshot.id);
		if (!expected) {
			problems.push(`${snapshot.id} is not pinned`);
			continue;
		}
		pinned.delete(snapshot.id);
		if (expected.sha256 !== snapshot.sha256) {
			problems.push(
				`${snapshot.id} sha256 is ${snapshot.sha256}, pinned ${expected.sha256}`,
			);
		}
		if (expected.bytes !== snapshot.bytes) {
			problems.push(
				`${snapshot.id} has ${snapshot.bytes} bytes, pinned ${expected.bytes}`,
			);
		}
	}
	for (const id of pinned.keys()) {
		problems.push(`${id} is pinned but was not used`);
	}
	if (problems.length > 0) {
		throw new Error(
			`Sources do not match the pin: ${problems.join("; ")}. Re-run with --force if a cached download is stale.`,
		);
	}
}

/** Persist the snapshots in the candidate so the database describes its own inputs. */
export function recordSourceSnapshots(
	db: Database.Database,
	snapshots: SourceSnapshot[],
): void {
	const insert = db.prepare(
		"INSERT INTO source_snapshots (id, url, retrievedAt, bytes, sha256) VALUES (?, ?, ?, ?, ?)",
	);
	for (const snapshot of snapshots) {
		insert.run(
			snapshot.id,
			snapshot.url,
			snapshot.retrievedAt,
			snapshot.bytes,
			snapshot.sha256,
		);
	}
}

/** The sidecar beside a promoted release; it is accepted as a pin by later builds. */
export function sourceManifestPath(outputPath: string): string {
	return `${outputPath.replace(/\.db$/, "")}.sources.json`;
}

/** Create the sidecar without ever replacing one that already exists. */
export function writeSourceManifest(
	manifestPath: string,
	releaseId: string,
	snapshots: SourceSnapshot[],
): void {
	writeFileSync(
		manifestPath,
		`${JSON.stringify({ releaseId, sources: snapshots }, null, "\t")}\n`,
		{ flag: "wx" },
	);
}
