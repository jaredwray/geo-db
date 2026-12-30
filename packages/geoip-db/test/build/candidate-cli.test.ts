import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const packageDir = resolve(import.meta.dirname, "../..");
const fixturesDir = join(packageDir, "test", "fixtures");

describe("candidate CLI exit status", () => {
	let dir: string;
	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), "candidate-cli-"));
	});
	afterEach(() => rmSync(dir, { recursive: true, force: true }));

	function execute(args: string[]) {
		const result = spawnSync(
			process.execPath,
			[
				"--import",
				"tsx",
				"scripts/build-candidate.ts",
				"--data-dir",
				dir,
				...args,
			],
			{ cwd: packageDir, encoding: "utf8", timeout: 60_000 },
		);
		expect(result.error).toBeUndefined();
		expect(result.signal).toBeNull();
		return result;
	}

	/** Local inputs only, so the real CLI needs no network access. */
	function sourceArgs(dbipContent: string | undefined): string[] {
		const sourceDir = join(dir, "sources");
		mkdirSync(sourceDir);
		const geonames = join(sourceDir, "geonames.txt");
		copyFileSync(join(fixturesDir, "geonames-sample.txt"), geonames);
		const postal = join(sourceDir, "postal.zip");
		copyFileSync(join(fixturesDir, "postal-sample.zip"), postal);
		const dbip = join(sourceDir, "dbip.csv");
		if (dbipContent !== undefined) {
			writeFileSync(dbip, dbipContent);
		}
		const v4 = join(sourceDir, "ip2asn-v4.tsv");
		writeFileSync(v4, "198.41.0.0\t198.41.0.255\t64512\tUS\tExample\n");
		const v6 = join(sourceDir, "ip2asn-v6.tsv");
		writeFileSync(v6, "");
		return [
			"--geonames-file",
			geonames,
			"--postal-file",
			postal,
			"--dbip-file",
			dbip,
			"--iptoasn-file",
			v4,
			"--iptoasn-file",
			v6,
		];
	}

	it("exits zero after promoting a candidate", () => {
		const result = execute([
			"--release-id",
			"cli",
			"--batch-size",
			"2",
			"--chunk-size",
			"5",
			...sourceArgs("198.41.0.0,198.41.0.255,NA,US,,Example,0,0\n"),
		]);
		expect(result.stderr).toBe("");
		expect(result.status).toBe(0);
		expect(result.stdout).toContain(
			"GeoNames ingest completed: 28 records processed",
		);
		expect(result.stdout).toContain(
			"Postal code ingest completed: 2 records processed",
		);
		expect(result.stdout).toContain(
			"Canonical build completed: 1 records processed",
		);
		expect(result.stdout).toContain(
			`Candidate cli promoted to ${join(dir, "geoip-cli.db")}`,
		);
		expect(existsSync(join(dir, "geoip-cli.db"))).toBe(true);
	}, 90_000);

	it("verifies sources against a pin and writes the sidecar", () => {
		const args = sourceArgs("198.41.0.0,198.41.0.255,NA,US,,Example,0,0\n");
		const pin = (id: string, file: string) => ({
			id,
			bytes: readFileSync(file).length,
			sha256: createHash("sha256").update(readFileSync(file)).digest("hex"),
		});
		const pinPath = join(dir, "pin.json");
		writeFileSync(
			pinPath,
			JSON.stringify({
				sources: [
					pin("geonames", args[1]),
					pin("geonames_postal", args[3]),
					pin("dbip", args[5]),
					pin("iptoasn_1", args[7]),
					pin("iptoasn_2", args[9]),
				],
			}),
		);
		const result = execute(["--release-id", "cli", "--pin", pinPath, ...args]);
		expect(result.stderr).toBe("");
		expect(result.status).toBe(0);
		expect(result.stdout).toContain(`Sources match the pin ${pinPath}`);
		expect(result.stdout).toContain(
			`Source manifest: ${join(dir, "geoip-cli.sources.json")}`,
		);
		expect(
			JSON.parse(readFileSync(join(dir, "geoip-cli.sources.json"), "utf8")),
		).toMatchObject({
			releaseId: "cli",
			sources: [
				expect.objectContaining(pin("geonames", args[1])),
				expect.objectContaining(pin("geonames_postal", args[3])),
				expect.objectContaining(pin("iptoasn_1", args[7])),
				expect.objectContaining(pin("iptoasn_2", args[9])),
				expect.objectContaining(pin("dbip", args[5])),
			],
		});
	}, 90_000);

	it("exits nonzero before any stage runs when a source differs from the pin", () => {
		const args = sourceArgs("198.41.0.0,198.41.0.255,NA,US,,Example,0,0\n");
		const pinPath = join(dir, "pin.json");
		writeFileSync(
			pinPath,
			JSON.stringify({
				sources: [{ id: "dbip", bytes: 1, sha256: "0".repeat(64) }],
			}),
		);
		const result = execute(["--release-id", "cli", "--pin", pinPath, ...args]);
		expect(result.status).toBe(1);
		expect(result.stderr).toContain("Candidate cli failed:");
		expect(result.stderr).toContain(
			"Sources do not match the pin: geonames is not pinned; geonames_postal is not pinned; iptoasn_1 is not pinned; iptoasn_2 is not pinned; dbip sha256 is ",
		);
		expect(result.stderr).toContain("dbip has 43 bytes, pinned 1.");
		expect(result.stdout).not.toContain("GeoNames ingest");
		expect(existsSync(join(dir, "geoip-cli.db"))).toBe(false);
		expect(existsSync(join(dir, "geoip-cli.sources.json"))).toBe(false);
	}, 90_000);

	it("rejects a non-numeric size before any stage runs", () => {
		const result = execute([
			"--release-id",
			"cli",
			"--batch-size",
			"invalid",
			...sourceArgs("198.41.0.0,198.41.0.255,NA,US,,Example,0,0\n"),
		]);
		expect(result.status).toBe(1);
		expect(result.stderr).toContain(
			"Invalid --batch-size value: invalid (expected a positive integer)",
		);
		expect(result.stdout).not.toContain("GeoNames ingest");
		expect(existsSync(join(dir, "geoip-cli.db"))).toBe(false);
	}, 90_000);

	it("exits nonzero without promoting when a stage fails", () => {
		const output = join(dir, "out", "cli.db");
		const result = execute([
			"--release-id",
			"cli",
			"--output",
			output,
			...sourceArgs(
				"198.41.0.0,198.41.0.20,NA,US,,Example,0,0\n198.41.0.10,198.41.0.30,NA,US,,Example,0,0\n",
			),
		]);
		expect(result.status).toBe(1);
		expect(result.stdout).toContain(
			"Canonical build failed: 2 records processed",
		);
		expect(result.stderr).toContain("Candidate cli failed:");
		expect(result.stderr).toContain(
			"Canonical build failed: Overlapping IPv4 ranges: rows 1 and 2",
		);
		expect(existsSync(output)).toBe(false);
		expect(existsSync(join(dir, "out"))).toBe(true);
		expect(existsSync(join(dir, "out", "cli.sources.json"))).toBe(false);
	}, 90_000);

	it("exits nonzero without creating the output directory when a source is missing", () => {
		const output = join(dir, "out", "cli.db");
		const result = execute([
			"--release-id",
			"cli",
			"--output",
			output,
			...sourceArgs(undefined),
		]);
		expect(result.status).toBe(1);
		expect(result.stderr).toContain("Candidate cli failed:");
		expect(result.stderr).toContain(
			`File not found: ${join(dir, "sources", "dbip.csv")}`,
		);
		expect(result.stdout).not.toContain("GeoNames ingest");
		expect(existsSync(join(dir, "out"))).toBe(false);
	}, 90_000);
});
