import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { gzipSync } from "node:zlib";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runIngestCommand } from "../src/ingest-command.js";
import type { IngestRun } from "../src/types.js";

describe("ingest command outcome", () => {
	beforeEach(() => {
		vi.spyOn(console, "log").mockImplementation(() => {});
		vi.spyOn(console, "error").mockImplementation(() => {});
	});
	afterEach(() => vi.restoreAllMocks());

	it.each([
		["completed", [], 0],
		["failed", ["input is corrupt"], 1],
		["failed", [], 1],
		["running", [], 1],
		["completed", ["unresolved error"], 1],
	] as const)(
		"returns %s with errors %j as exit code %i",
		async (status, errors, code) => {
			const run: IngestRun = {
				id: "test-run",
				source: "test",
				startedAt: new Date(),
				status,
				recordsProcessed: 12,
				errors: [...errors],
			};
			expect(await runIngestCommand("Test stage", async () => run)).toBe(code);
			expect(console.log).toHaveBeenCalledWith(
				`Test stage ${status}: 12 records processed`,
			);
			if (errors.length > 0) {
				expect(console.error).toHaveBeenCalledWith("Errors:", errors);
			} else {
				expect(console.error).not.toHaveBeenCalled();
			}
		},
	);

	it.each([
		undefined,
		null,
		{ status: "completed", recordsProcessed: 12 },
		{ status: "completed", recordsProcessed: 12, errors: null },
	])("rejects malformed runtime results: %j", async (result) => {
		// Exercise callers violating the TypeScript contract without accepting defaults.
		expect(
			await runIngestCommand("Test stage", async () => result as IngestRun),
		).toBe(1);
		expect(console.error).toHaveBeenCalledWith(
			"Fatal error:",
			expect.any(TypeError),
		);
	});

	it("reports an exception and returns failure", async () => {
		const error = new Error("cannot open database");
		expect(
			await runIngestCommand("Test stage", async () => {
				throw error;
			}),
		).toBe(1);
		expect(console.error).toHaveBeenCalledWith("Fatal error:", error);
		expect(console.log).not.toHaveBeenCalled();
	});
});

describe("ingest CLI exit status", () => {
	const packageDir = resolve(import.meta.dirname, "..");
	let dir: string;
	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), "ingest-command-"));
	});
	afterEach(() => rmSync(dir, { recursive: true, force: true }));

	function execute(script: string, args: string[]) {
		const result = spawnSync(
			process.execPath,
			[
				"--import",
				"tsx",
				`scripts/${script}.ts`,
				"--db",
				join(dir, "candidate.db"),
				...args,
			],
			{ cwd: packageDir, encoding: "utf8", timeout: 15_000 },
		);
		expect(result.error).toBeUndefined();
		expect(result.signal).toBeNull();
		return result;
	}

	function storedRun() {
		const db = new Database(join(dir, "candidate.db"), { readonly: true });
		try {
			return db
				.prepare("SELECT status, errors, recordsProcessed FROM ingest_runs")
				.get();
		} finally {
			db.close();
		}
	}

	function seedAsnArchives() {
		// Preseed synthetic ASN archives so the real CLI needs no network access.
		const now = new Date();
		const month = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
		for (const family of ["v4", "v6"]) {
			writeFileSync(
				join(dir, `iptoasn_${family}-ip2asn-${family}.tsv-${month}.gz`),
				gzipSync("# synthetic empty ASN data\n"),
			);
		}
	}

	it("canonical CLI reports committed rows after a late invalid range", () => {
		seedAsnArchives();
		const rows = Array.from({ length: 5000 }, (_, index) => {
			const ip = `198.41.${Math.floor(index / 256)}.${index % 256}`;
			return `${ip},${ip},NA,US,,Example,0,0`;
		});
		rows.push("invalid,198.41.0.255,NA,US,,Example,0,0");
		const input = join(dir, "dbip.csv");
		writeFileSync(input, rows.join("\n"));
		const result = execute("build-canonical", [
			"--data-dir",
			dir,
			"--dbip-file",
			input,
		]);
		expect(result.status).toBe(1);
		expect(result.stdout).toContain(
			"Canonical build failed: 5000 records processed",
		);
		expect(result.stderr).toContain("Invalid DB-IP row at CSV record 5001");
		expect(storedRun()).toMatchObject({
			status: "failed",
			recordsProcessed: 5000,
		});
		const db = new Database(join(dir, "candidate.db"), { readonly: true });
		try {
			expect(
				db.prepare("SELECT COUNT(*) AS count FROM geoip_v4_ranges").get(),
			).toEqual({ count: 5000 });
		} finally {
			db.close();
		}
	});

	it.each(["ingest-geonames", "ingest-postal"])(
		"%s exits nonzero for a persisted failed ingest",
		(script) => {
			const result = execute(script, ["--file", join(dir, "missing.txt")]);
			expect(result.status).toBe(1);
			expect(result.stdout).toContain("failed: 0 records processed");
			expect(result.stderr).toContain("ENOENT");
			expect(storedRun()).toMatchObject({
				status: "failed",
				recordsProcessed: 0,
			});
		},
	);

	it.each([
		["ingest-geonames", "1\tExample\tExample\t\t1\t2\tP\tPPL\tUS\n"],
		["ingest-postal", "US\t12345\tExample\tRegion\t01\t\t\t\t\t1\t2\t1\n"],
	])("%s exits zero after successful ingestion", (script, source) => {
		const input = join(dir, "input.txt");
		writeFileSync(input, source);
		const result = execute(script, ["--file", input]);
		expect(result.status).toBe(0);
		expect(result.stderr).toBe("");
		expect(storedRun()).toMatchObject({
			status: "completed",
			recordsProcessed: 1,
		});
	});

	it.each([
		["198.41.0.0,198.41.0.255,NA,US,,Example,0,0\n", "", 1],
		['"unterminated', "Quote Not Closed", 0],
		[
			"198.41.0.255,198.41.0.0,NA,US,,Example,0,0\n",
			"Invalid DB-IP row at CSV record 1",
			0,
		],
		[
			"2001:4860::2,2001:4860::1,NA,US,,Example,0,0\n",
			"Invalid DB-IP row at CSV record 1",
			0,
		],
		[
			"invalid,198.41.0.255,NA,US,,Example,0,0\n",
			"Invalid DB-IP row at CSV record 1",
			0,
		],
		[
			"198.41.0.0,198.41.0.20,NA,US,,Example,0,0\n198.41.0.10,198.41.0.30,NA,US,,Example,0,0",
			"Overlapping IPv4 ranges: rows 1 and 2",
			2,
		],
		[
			"2001:4860::,2001:4860::14,NA,US,,Example,0,0\n2001:4860::a,2001:4860::1e,NA,US,,Example,0,0",
			"Overlapping IPv6 ranges: rows 1 and 2",
			2,
		],
	] as const)(
		"canonical build reports the outcome for CSV %j",
		(source, expectedError, recordsProcessed) => {
			const valid = expectedError === "";
			seedAsnArchives();
			const input = join(dir, "dbip.csv");
			writeFileSync(input, source);
			const result = execute("build-canonical", [
				"--data-dir",
				dir,
				"--dbip-file",
				input,
			]);
			expect(result.status).toBe(valid ? 0 : 1);
			expect(storedRun()).toMatchObject({
				status: valid ? "completed" : "failed",
				recordsProcessed,
			});
			if (valid) {
				expect(result.stderr).toBe("");
			} else {
				expect(result.stderr).toContain(expectedError);
			}
		},
	);
});
