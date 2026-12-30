import { createHash } from "node:crypto";
import {
	copyFileSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { gzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../src/download.js", () => ({
	downloadToFile: vi.fn(),
}));

import { open } from "../../src/db.js";
import { downloadToFile } from "../../src/download.js";
import {
	acquireSources,
	readSourcePin,
	recordSourceSnapshots,
	type SourceSnapshot,
	sourceManifestPath,
	verifySourcePin,
	writeSourceManifest,
} from "../../src/sources/intake.js";

const FIXTURES_DIR = resolve(import.meta.dirname, "../fixtures");
const mockDownload = vi.mocked(downloadToFile);
const DIGEST = "a".repeat(64);

let dir: string;

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "intake-"));
	vi.spyOn(console, "log").mockImplementation(() => {});
});

afterEach(() => {
	vi.restoreAllMocks();
	mockDownload.mockReset();
	rmSync(dir, { recursive: true, force: true });
});

function sha256(content: Buffer | string): string {
	return createHash("sha256").update(content).digest("hex");
}

function snapshot(id: string, overrides: Partial<SourceSnapshot> = {}) {
	return {
		id,
		url: `https://example.com/${id}`,
		retrievedAt: "2026-09-14T00:00:00.000Z",
		bytes: 3,
		sha256: DIGEST,
		...overrides,
	};
}

describe("acquireSources", () => {
	it("uses local files as given and extracts archives beside them", async () => {
		const geonames = join(dir, "geonames.zip");
		copyFileSync(join(FIXTURES_DIR, "geonames-sample.zip"), geonames);
		const postal = join(dir, "postal.txt");
		writeFileSync(
			postal,
			"US\t94043\tMountain View\tCA\tCA\t\t\t\t\t37.4\t-122.1\t1\n",
		);
		const dbip = join(dir, "dbip.csv");
		writeFileSync(
			dbip,
			"1.0.0.0,1.0.0.255,OC,AU,Queensland,Brisbane,-27.5,153.0\n",
		);
		const v4 = join(dir, "v4.tsv");
		writeFileSync(v4, "1.0.0.0\t1.0.0.255\t13335\tAU\tCLOUDFLARENET\n");
		const intake = await acquireSources({
			dataDir: join(dir, "unused"),
			force: false,
			geonames: { filePath: geonames },
			postal: { filePath: postal },
			dbip: { filePath: dbip },
			iptoasn: { filePaths: [v4] },
		});
		const geonamesDigest = sha256(readFileSync(geonames));
		expect(intake).toMatchObject({
			geonamesPath: join(dir, `geonames-${geonamesDigest.slice(0, 16)}.txt`),
			postalPath: postal,
			iptoasnPaths: [v4],
			dbipPath: dbip,
		});
		expect(statSync(intake.geonamesPath).size).toBeGreaterThan(0);
		expect(intake.snapshots.map((source) => [source.id, source.url])).toEqual([
			["geonames", pathToFileURL(geonames).href],
			["geonames_postal", pathToFileURL(postal).href],
			["iptoasn_1", pathToFileURL(v4).href],
			["dbip", pathToFileURL(dbip).href],
		]);
		// The archive is the snapshot, not the extracted text.
		expect(intake.snapshots[0]).toMatchObject({
			retrievedAt: statSync(geonames).mtime.toISOString(),
			bytes: statSync(geonames).size,
			sha256: geonamesDigest,
		});
		expect(intake.snapshots[3]).toMatchObject({
			bytes: statSync(dbip).size,
			sha256: sha256(readFileSync(dbip)),
		});
		expect(mockDownload).not.toHaveBeenCalled();
	});

	it("downloads into the data directory and snapshots the archives it fetched", async () => {
		const v4 = gzipSync("1.0.0.0\t1.0.0.255\t13335\tAU\tCLOUDFLARENET\n");
		const v6 = gzipSync("");
		const dbip = gzipSync(
			"1.0.0.0,1.0.0.255,OC,AU,Queensland,Brisbane,-27.5,153.0\n",
		);
		mockDownload.mockImplementation(async (url, destPath) => {
			if (url.endsWith("/geonames.zip")) {
				copyFileSync(join(FIXTURES_DIR, "geonames-sample.zip"), destPath);
			} else if (url.endsWith("/postal.zip")) {
				copyFileSync(join(FIXTURES_DIR, "postal-sample.zip"), destPath);
			} else if (url.endsWith("/v4.tsv.gz")) {
				writeFileSync(destPath, v4);
			} else if (url.endsWith("/v6.tsv.gz")) {
				writeFileSync(destPath, v6);
			} else {
				writeFileSync(destPath, dbip);
			}
			return destPath;
		});
		const dataDir = join(dir, "data");
		mkdirSync(dataDir);
		const intake = await acquireSources({
			dataDir,
			force: true,
			geonames: { url: "https://example.com/geonames.zip" },
			postal: { url: "https://example.com/postal.zip" },
			dbip: {
				url: "https://user:secret@example.com/dbip.csv.gz?X-Amz-Signature=abc",
			},
			iptoasn: {
				urlV4: "https://example.com/v4.tsv.gz",
				urlV6: "https://example.com/v6.tsv.gz",
			},
		});
		const now = new Date();
		const month = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
		const geonamesDigest = sha256(
			readFileSync(join(FIXTURES_DIR, "geonames-sample.zip")),
		);
		const postalDigest = sha256(
			readFileSync(join(FIXTURES_DIR, "postal-sample.zip")),
		);
		expect(intake).toMatchObject({
			geonamesPath: join(
				dataDir,
				`geonames-${month}-${geonamesDigest.slice(0, 16)}.txt`,
			),
			postalPath: join(
				dataDir,
				`postal-postal-${month}-${postalDigest.slice(0, 16)}.txt`,
			),
			iptoasnPaths: [
				join(dataDir, `iptoasn_v4-v4.tsv-${month}`),
				join(dataDir, `iptoasn_v6-v6.tsv-${month}`),
			],
			dbipPath: join(dataDir, "dbip.csv.gz"),
		});
		// The credential-bearing URL is used to fetch but never recorded.
		expect(mockDownload).toHaveBeenCalledWith(
			"https://user:secret@example.com/dbip.csv.gz?X-Amz-Signature=abc",
			join(dataDir, "dbip.csv.gz"),
			{ force: true },
		);
		expect(readFileSync(intake.iptoasnPaths[0], "utf8")).toContain(
			"CLOUDFLARENET",
		);
		expect(intake.snapshots).toEqual([
			expect.objectContaining({
				id: "geonames",
				url: "https://example.com/geonames.zip",
				sha256: geonamesDigest,
			}),
			expect.objectContaining({
				id: "geonames_postal",
				url: "https://example.com/postal.zip",
				sha256: postalDigest,
			}),
			expect.objectContaining({
				id: "iptoasn_v4",
				url: "https://example.com/v4.tsv.gz",
				bytes: v4.length,
				sha256: sha256(v4),
			}),
			expect.objectContaining({
				id: "iptoasn_v6",
				url: "https://example.com/v6.tsv.gz",
				bytes: v6.length,
				sha256: sha256(v6),
			}),
			expect.objectContaining({
				id: "dbip",
				url: "https://example.com/dbip.csv.gz",
				bytes: dbip.length,
				sha256: sha256(dbip),
			}),
		]);
		expect(mockDownload.mock.calls.map((call) => call[2])).toEqual(
			Array(5).fill({ force: true }),
		);
	});
});

describe("acquireSources failures", () => {
	function sources() {
		const geonames = join(dir, "geonames.txt");
		writeFileSync(geonames, "");
		const postal = join(dir, "postal.txt");
		writeFileSync(postal, "");
		const dbip = join(dir, "dbip.csv");
		writeFileSync(dbip, "");
		return {
			dataDir: dir,
			force: false,
			geonames: { filePath: geonames },
			postal: { filePath: postal },
			dbip: { filePath: dbip },
			iptoasn: { filePaths: [] },
		};
	}

	it("rethrows a single acquisition failure unchanged", async () => {
		mockDownload.mockRejectedValue("network gone");
		let thrown: unknown;
		try {
			await acquireSources({ ...sources(), dbip: {} });
		} catch (error) {
			thrown = error;
		}
		expect(thrown).toBe("network gone");
	});

	it("waits for every acquisition and reports each failure", async () => {
		const postal = join(dir, "missing.zip");
		let downloadFinished = false;
		mockDownload.mockImplementation(async () => {
			await new Promise((resolve) => setTimeout(resolve, 50));
			downloadFinished = true;
			throw new Error("HTTP 503");
		});
		await expect(
			acquireSources({ ...sources(), postal: { filePath: postal }, dbip: {} }),
		).rejects.toThrow(
			`Unable to read ${postal}: ENOENT: no such file or directory, open '${postal}'; HTTP 503`,
		);
		// The fast local failure did not preempt the slower download.
		expect(downloadFinished).toBe(true);
	});
});

describe("readSourcePin", () => {
	it("accepts a sidecar and ignores the fields verification does not use", () => {
		const pinPath = join(dir, "pin.json");
		writeFileSync(
			pinPath,
			JSON.stringify({
				releaseId: "2026-09-14",
				sources: [snapshot("dbip"), snapshot("geonames", { bytes: 0 })],
			}),
		);
		expect(readSourcePin(pinPath)).toEqual({
			sources: [
				{ id: "dbip", bytes: 3, sha256: DIGEST },
				{ id: "geonames", bytes: 0, sha256: DIGEST },
			],
		});
	});

	it.each([
		["a missing file", undefined, /^Unable to read source pin .*ENOENT/],
		["malformed JSON", "{", /^Unable to read source pin .*JSON/],
		["no sources", JSON.stringify({}), /^Invalid source pin .*→ at sources$/s],
		[
			"an empty list",
			JSON.stringify({ sources: [] }),
			/^Invalid source pin .*→ at sources$/s,
		],
		[
			"an uppercase digest",
			JSON.stringify({
				sources: [snapshot("dbip", { sha256: "A".repeat(64) })],
			}),
			/^Invalid source pin .*→ at sources\[0\]\.sha256$/s,
		],
		[
			"a fractional size",
			JSON.stringify({ sources: [snapshot("dbip", { bytes: 1.5 })] }),
			/^Invalid source pin .*→ at sources\[0\]\.bytes$/s,
		],
		[
			"an unsafe identifier",
			JSON.stringify({ sources: [snapshot("../dbip")] }),
			/^Invalid source pin .*→ at sources\[0\]\.id$/s,
		],
		[
			"duplicate identifiers",
			JSON.stringify({ sources: [snapshot("dbip"), snapshot("dbip")] }),
			/^Invalid source pin .*Source identifiers must be unique/,
		],
	])("rejects %s", (_kind, content, message) => {
		const pinPath = join(dir, "pin.json");
		if (content !== undefined) writeFileSync(pinPath, content);
		expect(() => readSourcePin(pinPath)).toThrow(message);
	});
});

describe("verifySourcePin", () => {
	const snapshots = [
		snapshot("geonames", { sha256: "b".repeat(64), bytes: 10 }),
		snapshot("dbip"),
	];

	it("accepts snapshots that match the pin exactly", () => {
		expect(() =>
			verifySourcePin(
				{
					sources: [
						{ id: "dbip", sha256: DIGEST, bytes: 3 },
						{ id: "geonames", sha256: "b".repeat(64), bytes: 10 },
					],
				},
				snapshots,
			),
		).not.toThrow();
	});

	it("reports every difference at once", () => {
		expect(() =>
			verifySourcePin(
				{
					sources: [
						{ id: "geonames", sha256: "c".repeat(64), bytes: 11 },
						{ id: "iptoasn_v4", sha256: DIGEST, bytes: 3 },
					],
				},
				snapshots,
			),
		).toThrow(
			`Sources do not match the pin: geonames sha256 is ${"b".repeat(64)}, pinned ${"c".repeat(64)}; geonames has 10 bytes, pinned 11; dbip is not pinned; iptoasn_v4 is pinned but was not used. Re-run with --force if a cached download is stale.`,
		);
	});
});

describe("recordSourceSnapshots", () => {
	it("stores every snapshot in the candidate", () => {
		const db = open(":memory:");
		try {
			recordSourceSnapshots(db, [snapshot("geonames"), snapshot("dbip")]);
			expect(
				db.prepare("SELECT * FROM source_snapshots ORDER BY rowid").all(),
			).toEqual([snapshot("geonames"), snapshot("dbip")]);
		} finally {
			db.close();
		}
	});
});

describe("source manifest", () => {
	it("is named after the release beside the database", () => {
		expect(sourceManifestPath("/data/geoip-2026-09-14.db")).toBe(
			"/data/geoip-2026-09-14.sources.json",
		);
		expect(sourceManifestPath("releases/custom")).toBe(
			"releases/custom.sources.json",
		);
	});

	it("is written once and never replaced", () => {
		const manifestPath = join(dir, "geoip-r.sources.json");
		writeSourceManifest(manifestPath, "r", [snapshot("dbip")]);
		expect(readFileSync(manifestPath, "utf8")).toBe(
			`${JSON.stringify({ releaseId: "r", sources: [snapshot("dbip")] }, null, "\t")}\n`,
		);
		expect(() =>
			writeSourceManifest(manifestPath, "r", [snapshot("geonames")]),
		).toThrow(/EEXIST/);
		expect(readSourcePin(manifestPath).sources).toEqual([
			{ id: "dbip", bytes: 3, sha256: DIGEST },
		]);
	});
});
