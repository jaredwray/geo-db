import { createHash } from "node:crypto";
import {
	copyFileSync,
	existsSync,
	linkSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { gzipSync } from "node:zlib";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../src/download.js", () => ({
	downloadToFile: vi.fn(),
}));

vi.mock("node:fs", async (importOriginal) => {
	const actual = await importOriginal<typeof import("node:fs")>();
	return {
		...actual,
		linkSync: vi.fn(actual.linkSync),
		rmSync: vi.fn(actual.rmSync),
	};
});

import {
	buildCandidate,
	promoteCandidate,
	runCandidateCommand,
} from "../../src/build/candidate.js";
import { downloadToFile } from "../../src/download.js";
import { toUint32 } from "../../src/ip/ipv4.js";

const actualFs = await vi.importActual<typeof import("node:fs")>("node:fs");
const FIXTURES_DIR = resolve(import.meta.dirname, "../fixtures");
const mockDownload = vi.mocked(downloadToFile);
const V4_ASN =
	"1.0.0.0\t1.0.0.255\t13335\tAU\tCLOUDFLARENET\n8.8.8.0\t8.8.8.255\t15169\tUS\tGOOGLE\n";
const V6_ASN =
	"2001:4860::\t2001:4860:ffff:ffff:ffff:ffff:ffff:ffff\t15169\tUS\tGOOGLE\n";
const STAGE_SOURCES = ["geonames", "geonames_postal", "canonical_build"];

let dir: string;

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "candidate-"));
	vi.spyOn(console, "log").mockImplementation(() => {});
	vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
	vi.restoreAllMocks();
	mockDownload.mockReset();
	vi.mocked(rmSync).mockImplementation(actualFs.rmSync);
	rmSync(dir, { recursive: true, force: true });
});

/** Make only the candidate's own staging cleanup fail. */
function failStagingCleanup(thrown: unknown): void {
	vi.mocked(rmSync).mockImplementation((path, options) => {
		if (String(path).includes(`${sep}.geoip-`)) throw thrown;
		return actualFs.rmSync(path, options);
	});
}

/** Copy fixtures out of the repository so derived working files stay in the temp dir. */
function localSources() {
	const sourceDir = join(dir, "sources");
	mkdirSync(sourceDir, { recursive: true });
	const geonames = join(sourceDir, "geonames-sample.txt");
	copyFileSync(join(FIXTURES_DIR, "geonames-sample.txt"), geonames);
	const postal = join(sourceDir, "postal-sample.zip");
	copyFileSync(join(FIXTURES_DIR, "postal-sample.zip"), postal);
	const dbip = join(sourceDir, "dbip-sample.csv");
	copyFileSync(join(FIXTURES_DIR, "dbip-sample.csv"), dbip);
	const v4 = join(sourceDir, "ip2asn-v4.tsv");
	const v6 = join(sourceDir, "ip2asn-v6.tsv");
	writeFileSync(v4, V4_ASN);
	writeFileSync(v6, V6_ASN);
	return {
		geonames: { filePath: geonames },
		postal: { filePath: postal },
		dbip: { filePath: dbip },
		iptoasn: { filePaths: [v4, v6] },
	};
}

function sha256(path: string): string {
	return createHash("sha256").update(readFileSync(path)).digest("hex");
}

/** The snapshot record a candidate should hold for a local source file. */
function localSnapshot(id: string, path: string) {
	return {
		id,
		url: pathToFileURL(path).href,
		retrievedAt: statSync(path).mtime.toISOString(),
		bytes: statSync(path).size,
		sha256: sha256(path),
	};
}

/** The columns that must be identical when identical inputs are rebuilt. */
const CANONICAL_COLUMNS =
	"country, region, city, cityAliases, postalCode, lat, lng, timezone, geonameId, asn, asnOrg, asnCountry, networkType, locationConfidence";

function canonicalContent(dbPath: string): unknown[][] {
	return [
		query(
			dbPath,
			`SELECT start, "end", ${CANONICAL_COLUMNS} FROM geoip_v4_ranges ORDER BY start`,
		),
		query(
			dbPath,
			`SELECT hex(startBin) AS start, hex(endBin) AS "end", ${CANONICAL_COLUMNS} FROM geoip_v6_ranges ORDER BY startBin`,
		),
		query(dbPath, "SELECT * FROM geonames_places ORDER BY geonameId"),
		query(
			dbPath,
			"SELECT * FROM geonames_admin1 ORDER BY countryCode, nameKey, admin1Code",
		),
		query(
			dbPath,
			"SELECT countryCode, postalCode, placeName, admin1Code, lat, lng FROM geonames_postal_codes ORDER BY countryCode, postalCode",
		),
		query(dbPath, "SELECT id, bytes, sha256 FROM source_snapshots ORDER BY id"),
	];
}

function query(dbPath: string, sql: string): unknown[] {
	const db = new Database(dbPath, { readonly: true });
	try {
		return db.prepare(sql).all();
	} finally {
		db.close();
	}
}

function stagingEntries(directory: string): string[] {
	return readdirSync(directory).filter((name) => name.startsWith("."));
}

function releaseFiles(directory: string): string[] {
	return readdirSync(directory)
		.filter((name) => name.endsWith(".db") || name.endsWith(".sources.json"))
		.sort();
}

describe("buildCandidate", () => {
	it("builds every stage into a fresh candidate and promotes it under the release ID", async () => {
		const sources = localSources();
		const build = await buildCandidate({
			releaseId: "2026-09-12",
			dataDir: dir,
			...sources,
		});
		expect(build.errors).toEqual([]);
		expect(build.status).toBe("completed");
		expect(build.outputPath).toBe(join(dir, "geoip-2026-09-12.db"));
		expect(build.manifestPath).toBe(join(dir, "geoip-2026-09-12.sources.json"));
		expect(build.completedAt.getTime()).toBeGreaterThanOrEqual(
			build.startedAt.getTime(),
		);
		expect(releaseFiles(dir)).toEqual([
			"geoip-2026-09-12.db",
			"geoip-2026-09-12.sources.json",
		]);
		expect(stagingEntries(dir)).toEqual([]);
		const expectedSources = [
			localSnapshot("geonames", sources.geonames.filePath),
			localSnapshot("geonames_postal", sources.postal.filePath),
			localSnapshot("iptoasn_1", sources.iptoasn.filePaths[0]),
			localSnapshot("iptoasn_2", sources.iptoasn.filePaths[1]),
			localSnapshot("dbip", sources.dbip.filePath),
		];
		expect(build.sources).toEqual(expectedSources);
		expect(
			query(build.outputPath, "SELECT * FROM source_snapshots ORDER BY rowid"),
		).toEqual(expectedSources);
		expect(JSON.parse(readFileSync(build.manifestPath, "utf8"))).toEqual({
			releaseId: "2026-09-12",
			sources: expectedSources,
		});
		expect(
			build.stages.map((run) => [run.source, run.status, run.recordsProcessed]),
		).toEqual([
			["geonames", "completed", 28],
			["geonames_postal", "completed", 2],
			["canonical_build", "completed", 11],
		]);
		// Three fixture rows sit in documentation (TEST-NET) space and are never located.
		expect(build.stages[2].recordsSkipped).toBe(3);
		expect(
			query(
				build.outputPath,
				"SELECT recordsProcessed, recordsSkipped FROM ingest_runs WHERE source = 'canonical_build'",
			),
		).toEqual([{ recordsProcessed: 11, recordsSkipped: 3 }]);
		expect(
			query(
				build.outputPath,
				"SELECT key, value FROM release_metadata ORDER BY key",
			),
		).toEqual([
			{ key: "createdAt", value: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/) },
			{ key: "releaseId", value: "2026-09-12" },
		]);
		expect(
			query(
				build.outputPath,
				"SELECT source, status FROM ingest_runs ORDER BY rowid",
			),
		).toEqual(STAGE_SOURCES.map((source) => ({ source, status: "completed" })));
		expect(
			query(build.outputPath, "SELECT COUNT(*) AS count FROM geoip_v4_ranges"),
		).toEqual([{ count: 5 }]);
		expect(
			query(build.outputPath, "SELECT COUNT(*) AS count FROM geoip_v6_ranges"),
		).toEqual([{ count: 6 }]);
		// Real enrichment ran against the candidate's own GeoNames rows and ASN input:
		// "California" resolves to admin1 CA through geonames_admin1, and Mountain View
		// is the one same-name place there within reach of the row's coordinates.
		expect(
			query(
				build.outputPath,
				`SELECT asn, timezone, geonameId, postalCode FROM geoip_v4_ranges WHERE start = ${toUint32("8.8.8.0")}`,
			),
		).toEqual([
			{
				asn: 15169,
				timezone: "America/Los_Angeles",
				geonameId: 5375480,
				postalCode: "94043",
			},
		]);
		expect(mockDownload).not.toHaveBeenCalled();
	}, 30_000);

	it("defaults the release ID to the UTC start date inside the data directory", async () => {
		const build = await buildCandidate({ dataDir: dir, ...localSources() });
		expect(build.status).toBe("completed");
		const today = build.startedAt.toISOString().slice(0, 10);
		expect(build.releaseId).toBe(today);
		expect(build.outputPath).toBe(join(dir, `geoip-${today}.db`));
		expect(existsSync(build.outputPath)).toBe(true);
	}, 30_000);

	it("promotes to an explicit output path with forced refresh and small batches", async () => {
		const outputPath = join(dir, "releases", "custom.db");
		const build = await buildCandidate({
			releaseId: "custom",
			outputPath,
			force: true,
			batchSize: 2,
			chunkSize: 2,
			...localSources(),
		});
		expect(build.errors).toEqual([]);
		expect(build.status).toBe("completed");
		expect(build.outputPath).toBe(outputPath);
		expect(build.manifestPath).toBe(
			join(dir, "releases", "custom.sources.json"),
		);
		expect(releaseFiles(join(dir, "releases"))).toEqual([
			"custom.db",
			"custom.sources.json",
		]);
		expect(stagingEntries(join(dir, "releases"))).toEqual([]);
		expect(
			query(outputPath, "SELECT COUNT(*) AS count FROM geoip_v4_ranges"),
		).toEqual([{ count: 5 }]);
		expect(mockDownload).not.toHaveBeenCalled();
	}, 30_000);

	it("keeps repeat runs in separate releases without duplicating ranges", async () => {
		const sources = localSources();
		const first = await buildCandidate({
			releaseId: "2026-09-12",
			dataDir: dir,
			...sources,
		});
		const digest = sha256(first.outputPath);
		const second = await buildCandidate({
			releaseId: "2026-09-12.2",
			dataDir: dir,
			...sources,
		});
		expect(second.status).toBe("completed");
		expect(second.outputPath).toBe(join(dir, "geoip-2026-09-12.2.db"));
		expect(
			query(second.outputPath, "SELECT COUNT(*) AS count FROM geoip_v4_ranges"),
		).toEqual([{ count: 5 }]);
		expect(
			query(second.outputPath, "SELECT COUNT(*) AS count FROM ingest_runs"),
		).toEqual([{ count: 3 }]);
		expect(sha256(first.outputPath)).toBe(digest);
		expect(releaseFiles(dir)).toEqual([
			"geoip-2026-09-12.2.db",
			"geoip-2026-09-12.2.sources.json",
			"geoip-2026-09-12.db",
			"geoip-2026-09-12.sources.json",
		]);
	}, 30_000);

	it("rebuilds identical inputs into equivalent canonical content", async () => {
		const sources = localSources();
		const first = await buildCandidate({
			releaseId: "2026-09-12",
			dataDir: dir,
			...sources,
		});
		const second = await buildCandidate({
			releaseId: "2026-09-12.2",
			dataDir: dir,
			...sources,
		});
		expect(first.status).toBe("completed");
		expect(second.status).toBe("completed");
		expect(second.sources).toEqual(first.sources);
		expect(canonicalContent(second.outputPath)).toEqual(
			canonicalContent(first.outputPath),
		);
		// Only run identities, timestamps, and the release ID are allowed to differ.
		expect(
			query(second.outputPath, "SELECT id, runId FROM geoip_v4_ranges"),
		).not.toEqual(
			query(first.outputPath, "SELECT id, runId FROM geoip_v4_ranges"),
		);
		expect(sha256(second.outputPath)).not.toBe(sha256(first.outputPath));
	}, 60_000);

	it("verifies every source against a pin before any stage runs", async () => {
		const sources = localSources();
		const pinned = await buildCandidate({
			releaseId: "pinned",
			dataDir: dir,
			...sources,
		});
		expect(pinned.status).toBe("completed");
		// The sidecar of an earlier build is accepted as a pin unchanged.
		const rebuilt = await buildCandidate({
			releaseId: "rebuilt",
			dataDir: dir,
			pinPath: pinned.manifestPath,
			...sources,
		});
		expect(rebuilt.errors).toEqual([]);
		expect(rebuilt.status).toBe("completed");
		expect(rebuilt.sources).toEqual(pinned.sources);
		expect(console.log).toHaveBeenCalledWith(
			`Sources match the pin ${pinned.manifestPath}`,
		);
		expect(console.log).toHaveBeenCalledWith(
			`Source dbip: ${pinned.sources[4].bytes} bytes, sha256 ${pinned.sources[4].sha256}, from ${pinned.sources[4].url}`,
		);

		writeFileSync(
			sources.dbip.filePath,
			"198.41.0.0,198.41.0.255,NA,US,,Example,0,0\n",
		);
		const stale = await buildCandidate({
			releaseId: "stale",
			dataDir: dir,
			pinPath: pinned.manifestPath,
			...sources,
			iptoasn: { filePaths: [sources.iptoasn.filePaths[0]] },
		});
		expect(stale).toMatchObject({
			status: "failed",
			stages: [],
			errors: [
				`Sources do not match the pin: dbip sha256 is ${sha256(sources.dbip.filePath)}, pinned ${pinned.sources[4].sha256}; dbip has ${statSync(sources.dbip.filePath).size} bytes, pinned ${pinned.sources[4].bytes}; iptoasn_2 is pinned but was not used. Re-run with --force if a cached download is stale.`,
			],
		});
		expect(stale.sources).toHaveLength(4);
		expect(existsSync(stale.outputPath)).toBe(false);
		expect(existsSync(stale.manifestPath)).toBe(false);
		expect(stagingEntries(dir)).toEqual([]);
	}, 60_000);

	it.each([
		[
			"missing",
			(path: string) => rmSync(path, { force: true }),
			/^Unable to read source pin .*ENOENT/,
		],
		[
			"malformed",
			(path: string) => writeFileSync(path, "{"),
			/^Unable to read source pin .*JSON/,
		],
		[
			"invalid",
			(path: string) => writeFileSync(path, JSON.stringify({ sources: [] })),
			/^Invalid source pin .*sources/s,
		],
	])(
		"rejects a %s pin before touching the filesystem",
		async (_kind, prepare, message) => {
			const pinPath = join(dir, "pin.json");
			prepare(pinPath);
			const dataDir = join(dir, "untouched");
			const build = await buildCandidate({
				releaseId: "r",
				dataDir,
				pinPath,
				...localSources(),
			});
			expect(build).toMatchObject({
				status: "failed",
				sources: [],
				stages: [],
				errors: [expect.stringMatching(message)],
			});
			expect(existsSync(dataDir)).toBe(false);
		},
	);

	it("reports a sidecar that cannot be created beside the promoted release", async () => {
		const manifestPath = join(dir, "geoip-r.sources.json");
		writeFileSync(manifestPath, "stale");
		const build = await buildCandidate({
			releaseId: "r",
			dataDir: dir,
			...localSources(),
		});
		expect(build.status).toBe("completed");
		expect(build.errors).toEqual([
			expect.stringMatching(
				/^EEXIST: file already exists, open '.*geoip-r\.sources\.json'/,
			),
		]);
		expect(readFileSync(manifestPath, "utf8")).toBe("stale");
		expect(existsSync(build.outputPath)).toBe(true);
	}, 30_000);

	it("refuses to reuse a release ID and leaves the existing release untouched", async () => {
		const sources = localSources();
		const first = await buildCandidate({
			releaseId: "2026-09-12",
			dataDir: dir,
			...sources,
		});
		const digest = sha256(first.outputPath);
		const repeat = await buildCandidate({
			releaseId: "2026-09-12",
			dataDir: dir,
			...sources,
		});
		expect(repeat).toMatchObject({
			status: "failed",
			stages: [],
			errors: [`Release 2026-09-12 already exists: ${first.outputPath}`],
		});
		expect(sha256(first.outputPath)).toBe(digest);
		expect(stagingEntries(dir)).toEqual([]);
	}, 30_000);

	it.each(["", "../escape", "release id", "-leading", "a".repeat(129)])(
		"rejects release ID %j before touching the filesystem",
		async (releaseId) => {
			const dataDir = join(dir, "untouched");
			const build = await buildCandidate({
				releaseId,
				dataDir,
				...localSources(),
			});
			expect(build).toMatchObject({
				status: "failed",
				stages: [],
				errors: [`Invalid release ID: ${releaseId}`],
			});
			expect(existsSync(dataDir)).toBe(false);
		},
	);

	it("fails without promotion when GeoNames ingest fails", async () => {
		const build = await buildCandidate({
			releaseId: "r",
			dataDir: dir,
			...localSources(),
			geonames: { filePath: join(dir, "missing.txt") },
		});
		expect(build.status).toBe("failed");
		expect(build.errors).toEqual([
			expect.stringMatching(/^Unable to read .*missing\.txt: ENOENT/),
		]);
		expect(build.sources).toEqual([]);
		expect(build.stages).toEqual([]);
		expect(releaseFiles(dir)).toEqual([]);
		expect(stagingEntries(dir)).toEqual([]);
	});

	it("fails without promotion when postal ingest fails", async () => {
		const build = await buildCandidate({
			releaseId: "r",
			dataDir: dir,
			...localSources(),
			postal: { filePath: join(dir, "missing.txt") },
		});
		expect(build.status).toBe("failed");
		expect(build.errors).toEqual([
			expect.stringMatching(/^Unable to read .*missing\.txt: ENOENT/),
		]);
		expect(build.sources).toEqual([]);
		expect(build.stages).toEqual([]);
		expect(releaseFiles(dir)).toEqual([]);
		expect(stagingEntries(dir)).toEqual([]);
	});

	it("fails without promotion when ASN data is malformed", async () => {
		const malformed = join(dir, "bad.tsv");
		writeFileSync(malformed, "198.41.0.0\tbad\t0\tZZ\tNot routed\n");
		const build = await buildCandidate({
			releaseId: "r",
			dataDir: dir,
			...localSources(),
			iptoasn: { filePaths: [malformed] },
		});
		expect(build.status).toBe("failed");
		expect(build.errors).toEqual([`Invalid IPtoASN row at ${malformed}:1`]);
		expect(build.stages.map((run) => run.status)).toEqual([
			"completed",
			"completed",
		]);
		expect(releaseFiles(dir)).toEqual([]);
		expect(stagingEntries(dir)).toEqual([]);
	});

	it("fails without promotion when the DB-IP source is missing", async () => {
		const missing = join(dir, "missing.csv");
		const build = await buildCandidate({
			releaseId: "r",
			dataDir: dir,
			...localSources(),
			dbip: { filePath: missing },
		});
		expect(build.status).toBe("failed");
		expect(build.errors).toEqual([`File not found: ${missing}`]);
		expect(build.stages).toEqual([]);
		expect(releaseFiles(dir)).toEqual([]);
		expect(stagingEntries(dir)).toEqual([]);
	});

	it("leaves the output directory untouched when a source cannot be acquired", async () => {
		const outputDir = join(dir, "releases");
		const build = await buildCandidate({
			releaseId: "r",
			outputPath: join(outputDir, "geoip-r.db"),
			...localSources(),
			dbip: { filePath: join(dir, "missing.csv") },
		});
		expect(build.status).toBe("failed");
		expect(existsSync(outputDir)).toBe(false);
	});

	it("fails without promotion when the DB-IP archive is corrupt", async () => {
		const corrupt = join(dir, "corrupt.csv.gz");
		writeFileSync(corrupt, "not gzip data");
		const build = await buildCandidate({
			releaseId: "r",
			dataDir: dir,
			...localSources(),
			dbip: { filePath: corrupt },
		});
		expect(build.status).toBe("failed");
		expect(build.errors).toEqual([
			"Canonical build failed: incorrect header check",
		]);
		expect(build.stages.at(-1)).toMatchObject({
			source: "canonical_build",
			status: "failed",
			recordsProcessed: 0,
		});
		expect(releaseFiles(dir)).toEqual([]);
		expect(stagingEntries(dir)).toEqual([]);
	});

	it("fails without promotion when the DB-IP input cannot be read", async () => {
		const directory = join(dir, "input.csv");
		mkdirSync(directory);
		const build = await buildCandidate({
			releaseId: "r",
			dataDir: dir,
			...localSources(),
			dbip: { filePath: directory },
		});
		expect(build.status).toBe("failed");
		expect(build.errors).toEqual([
			`Unable to read ${directory}: EISDIR: illegal operation on a directory, read`,
		]);
		expect(build.stages).toEqual([]);
		expect(releaseFiles(dir)).toEqual([]);
		expect(stagingEntries(dir)).toEqual([]);
	});

	it("keeps the previous release when the canonical build fails", async () => {
		const sources = localSources();
		const previous = await buildCandidate({
			releaseId: "2026-09-11",
			dataDir: dir,
			...sources,
		});
		const digest = sha256(previous.outputPath);
		const overlapping = join(dir, "overlap.csv");
		writeFileSync(
			overlapping,
			"198.41.0.0,198.41.0.20,NA,US,,Example,0,0\n198.41.0.10,198.41.0.30,NA,US,,Example,0,0\n",
		);
		const build = await buildCandidate({
			releaseId: "2026-09-12",
			dataDir: dir,
			...sources,
			dbip: { filePath: overlapping },
		});
		expect(build.status).toBe("failed");
		expect(build.errors).toEqual([
			"Canonical build failed: Overlapping IPv4 ranges: rows 1 and 2",
		]);
		expect(build.stages.at(-1)).toMatchObject({
			source: "canonical_build",
			status: "failed",
			recordsProcessed: 2,
		});
		expect(sha256(previous.outputPath)).toBe(digest);
		expect(releaseFiles(dir)).toEqual([
			"geoip-2026-09-11.db",
			"geoip-2026-09-11.sources.json",
		]);
		expect(stagingEntries(dir)).toEqual([]);
	}, 30_000);

	it("rejects a candidate without IP ranges", async () => {
		const empty = join(dir, "empty.csv");
		writeFileSync(empty, "");
		const build = await buildCandidate({
			releaseId: "empty",
			dataDir: dir,
			...localSources(),
			dbip: { filePath: empty },
		});
		expect(build.status).toBe("failed");
		expect(build.errors).toEqual(["Candidate contains no IP ranges"]);
		expect(build.stages.at(-1)).toMatchObject({
			source: "canonical_build",
			status: "completed",
			recordsProcessed: 0,
		});
		expect(releaseFiles(dir)).toEqual([]);
		expect(stagingEntries(dir)).toEqual([]);
	});

	it.each([
		[
			"an Error",
			new Error("EBUSY: resource busy or locked"),
			"EBUSY: resource busy or locked",
		],
		["a string", "EBUSY", "EBUSY"],
	])(
		"reports a staging cleanup failure thrown as %s beside the promoted release",
		async (_kind, thrown, message) => {
			failStagingCleanup(thrown);
			const build = await buildCandidate({
				releaseId: "r",
				dataDir: dir,
				...localSources(),
			});
			expect(build.status).toBe("completed");
			expect(build.errors).toEqual([
				expect.stringMatching(
					new RegExp(
						`^Unable to remove staging directory .*\\.geoip-r\\.db-[^:]+: ${message}$`,
					),
				),
			]);
			expect(releaseFiles(dir)).toEqual(["geoip-r.db", "geoip-r.sources.json"]);
			expect(stagingEntries(dir)).toHaveLength(1);
		},
		30_000,
	);

	it("keeps the primary failure first when staging cleanup also fails", async () => {
		failStagingCleanup(new Error("EBUSY: resource busy or locked"));
		const empty = join(dir, "empty.csv");
		writeFileSync(empty, "");
		const build = await buildCandidate({
			releaseId: "r",
			dataDir: dir,
			...localSources(),
			dbip: { filePath: empty },
		});
		expect(build.status).toBe("failed");
		expect(build.errors).toEqual([
			"Candidate contains no IP ranges",
			expect.stringMatching(/^Unable to remove staging directory /),
		]);
		expect(releaseFiles(dir)).toEqual([]);
	});

	it("reports every source that failed to be acquired", async () => {
		const sources = localSources();
		const postal = join(dir, "missing.zip");
		const dbip = join(dir, "missing.csv");
		const build = await buildCandidate({
			releaseId: "r",
			dataDir: dir,
			...sources,
			postal: { filePath: postal },
			dbip: { filePath: dbip },
		});
		expect(build).toMatchObject({
			status: "failed",
			sources: [],
			stages: [],
			errors: [
				`Unable to read ${postal}: ENOENT: no such file or directory, open '${postal}'; File not found: ${dbip}`,
			],
		});
		expect(releaseFiles(dir)).toEqual([]);
		expect(stagingEntries(dir)).toEqual([]);
	});

	it("records non-Error failures raised while loading a source", async () => {
		mockDownload.mockRejectedValueOnce("network gone");
		const build = await buildCandidate({
			releaseId: "r",
			dataDir: dir,
			...localSources(),
			dbip: {},
		});
		expect(build).toMatchObject({ status: "failed", errors: ["network gone"] });
		expect(build.sources).toEqual([]);
		expect(build.stages).toEqual([]);
		expect(releaseFiles(dir)).toEqual([]);
		expect(stagingEntries(dir)).toEqual([]);
	});

	it("downloads every source into the data directory when no local files are given", async () => {
		mockDownload.mockImplementation(async (url, destPath) => {
			if (url.includes("/export/dump/")) {
				copyFileSync(join(FIXTURES_DIR, "geonames-sample.zip"), destPath);
			} else if (url.includes("/export/zip/")) {
				copyFileSync(join(FIXTURES_DIR, "postal-sample.zip"), destPath);
			} else if (url.includes("ip2asn-v4")) {
				writeFileSync(destPath, gzipSync(V4_ASN));
			} else if (url.includes("ip2asn-v6")) {
				writeFileSync(destPath, gzipSync(V6_ASN));
			} else {
				writeFileSync(
					destPath,
					gzipSync(readFileSync(join(FIXTURES_DIR, "dbip-sample.csv"))),
				);
			}
			return destPath;
		});
		const build = await buildCandidate({
			releaseId: "downloaded",
			dataDir: dir,
		});
		expect(build.errors).toEqual([]);
		expect(build.status).toBe("completed");
		const started = build.startedAt;
		const month = `${started.getFullYear()}-${String(started.getMonth() + 1).padStart(2, "0")}`;
		// Sources are fetched concurrently, so only the set of downloads is fixed.
		expect(
			mockDownload.mock.calls
				.map(([url, destPath, options]) => [url, destPath, options?.force])
				.sort(),
		).toEqual([
			[
				`https://download.db-ip.com/free/dbip-city-lite-${month}.csv.gz`,
				join(dir, `dbip-city-lite-${month}.csv.gz`),
				false,
			],
			[
				"https://download.geonames.org/export/dump/allCountries.zip",
				join(dir, `allCountries-${month}.zip`),
				false,
			],
			[
				"https://download.geonames.org/export/zip/allCountries.zip",
				join(dir, `postal-allCountries-${month}.zip`),
				false,
			],
			[
				"https://iptoasn.com/data/ip2asn-v4.tsv.gz",
				join(dir, `iptoasn_v4-ip2asn-v4.tsv-${month}.gz`),
				false,
			],
			[
				"https://iptoasn.com/data/ip2asn-v6.tsv.gz",
				join(dir, `iptoasn_v6-ip2asn-v6.tsv-${month}.gz`),
				false,
			],
		]);
		expect(build.stages.map((run) => run.recordsProcessed)).toEqual([2, 2, 11]);
		expect(releaseFiles(dir)).toEqual([
			"geoip-downloaded.db",
			"geoip-downloaded.sources.json",
		]);
		// Downloads are recorded by URL, and archives by their compressed bytes.
		expect(build.sources.map((source) => [source.id, source.url])).toEqual([
			[
				"geonames",
				"https://download.geonames.org/export/dump/allCountries.zip",
			],
			[
				"geonames_postal",
				"https://download.geonames.org/export/zip/allCountries.zip",
			],
			["iptoasn_v4", "https://iptoasn.com/data/ip2asn-v4.tsv.gz"],
			["iptoasn_v6", "https://iptoasn.com/data/ip2asn-v6.tsv.gz"],
			[
				"dbip",
				`https://download.db-ip.com/free/dbip-city-lite-${month}.csv.gz`,
			],
		]);
		expect(build.sources[0]).toMatchObject({
			bytes: statSync(join(dir, `allCountries-${month}.zip`)).size,
			sha256: sha256(join(dir, `allCountries-${month}.zip`)),
		});
		expect(build.sources[2]).toMatchObject({
			bytes: gzipSync(V4_ASN).length,
			sha256: createHash("sha256").update(gzipSync(V4_ASN)).digest("hex"),
		});
	}, 30_000);
});

describe("promoteCandidate", () => {
	it("reports an existing release instead of replacing it", () => {
		const candidate = join(dir, "candidate.db");
		writeFileSync(candidate, "candidate");
		const output = join(dir, "geoip-r.db");
		writeFileSync(output, "previous");
		expect(() => promoteCandidate(candidate, output, "r")).toThrow(
			`Release r already exists: ${output}`,
		);
		expect(readFileSync(output, "utf8")).toBe("previous");
	});

	it("surfaces other promotion failures unchanged", () => {
		const output = join(dir, "geoip-r.db");
		expect(() =>
			promoteCandidate(join(dir, "missing.db"), output, "r"),
		).toThrow(/ENOENT/);
		expect(existsSync(output)).toBe(false);
	});

	it("rethrows non-Error promotion failures without inspecting them", () => {
		vi.mocked(linkSync).mockImplementationOnce(() => {
			throw "link unavailable";
		});
		let thrown: unknown;
		try {
			promoteCandidate(join(dir, "candidate.db"), join(dir, "geoip-r.db"), "r");
		} catch (error) {
			thrown = error;
		}
		expect(thrown).toBe("link unavailable");
	});
});

describe("runCandidateCommand", () => {
	it("returns 0 and reports the promoted path", async () => {
		expect(
			await runCandidateCommand({
				releaseId: "cmd",
				dataDir: dir,
				...localSources(),
			}),
		).toBe(0);
		expect(console.log).toHaveBeenCalledWith(
			`Candidate cmd promoted to ${join(dir, "geoip-cmd.db")}`,
		);
		expect(console.log).toHaveBeenCalledWith(
			`Source manifest: ${join(dir, "geoip-cmd.sources.json")}`,
		);
		expect(console.error).not.toHaveBeenCalled();
	}, 30_000);

	it("returns 1 and reports the errors", async () => {
		expect(
			await runCandidateCommand({ releaseId: "bad id", dataDir: dir }),
		).toBe(1);
		expect(console.log).not.toHaveBeenCalledWith(
			expect.stringContaining("promoted"),
		);
		expect(console.error).toHaveBeenCalledWith("Candidate bad id failed:", [
			"Invalid release ID: bad id",
		]);
	});

	it("returns 1 when a promoted candidate still reports an error", async () => {
		failStagingCleanup(new Error("EBUSY: resource busy or locked"));
		expect(
			await runCandidateCommand({
				releaseId: "cmd",
				dataDir: dir,
				...localSources(),
			}),
		).toBe(1);
		expect(console.log).toHaveBeenCalledWith(
			`Candidate cmd promoted to ${join(dir, "geoip-cmd.db")}`,
		);
		expect(console.error).toHaveBeenCalledWith("Candidate cmd completed:", [
			expect.stringMatching(/^Unable to remove staging directory /),
		]);
	}, 30_000);
});
