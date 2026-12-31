import {
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { benchmarkSchema } from "@geo-db/contracts";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { snapshotFile } from "../../../src/sources/snapshot.js";
import {
	runAtlasImport,
	runBenchmarkApproval,
	runIndependenceTest,
} from "../../../src/validate/quality/atlas-command.js";
import { fixture } from "../../export/fixture.js";

const now = new Date("2026-12-31T12:00:00Z");
let directory: string;
beforeEach(() => {
	directory = mkdtempSync(join(tmpdir(), "atlas-command-test-"));
	vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
	rmSync(directory, { recursive: true, force: true });
});
const read = (...path: string[]) =>
	JSON.parse(readFileSync(join(directory, ...path), "utf8"));
async function save(name: string, value: string) {
	const path = join(directory, name);
	writeFileSync(path, value);
	const { sha256, bytes } = await snapshotFile(path);
	return { path, sha256, bytes };
}

/** A synthetic RIPE Atlas service. Each page has one probe. */
function serve(probes: number) {
	const requests: string[] = [];
	vi.stubGlobal("fetch", async (input: string) => {
		const url = new URL(input);
		requests.push(url.pathname + url.search);
		if (url.pathname !== "/api/v2/probes/")
			return Response.json(
				url.pathname.includes("/10304/")
					? Array.from({ length: probes }, (_, index) => ({
							prb_id: index + 1,
							from: `9.0.0.${index + 1}`,
							timestamp: now.getTime() / 1000 - 60,
							result: {
								rt: 3,
								answers: [{ RDATA: ["FRA.cf.f.root-servers.org"] }],
							},
						}))
					: [],
			);
		const id = Number(url.searchParams.get("page"));
		return Response.json({
			count: probes * 500,
			results: [
				{
					id,
					address_v4: `9.0.0.${id}`,
					address_v6: null,
					asn_v4: 64000 + id,
					asn_v6: null,
					country_code: "DE",
					geometry: { type: "Point", coordinates: [8.68, 50.11] },
					is_anchor: false,
					tags: [{ slug: "home" }],
				},
			],
		});
	});
	return requests;
}
const importOptions = () => ({
	version: "atlas-test",
	outputDirectory: join(directory, "import"),
});

it("downloads each page and measurement, and saves private files", async () => {
	const requests = serve(6);
	const summary = await runAtlasImport(importOptions(), {
		now: () => now,
	});
	expect(summary.addresses.kept).toBe(6);
	expect(requests.filter((url) => url.includes("/probes/")).sort()).toEqual(
		[1, 2, 3, 4, 5, 6].map(
			(page) =>
				`/api/v2/probes/?status=1&is_public=true&sort=id&page_size=500&page=${page}`,
		),
	);
	expect(requests).toHaveLength(10);
	expect(readdirSync(join(directory, "import")).sort()).toEqual([
		"benchmark.json",
		"misplaced.json",
		"sources",
		"summary.json",
	]);
	expect(read("import", "summary.json")).toEqual(summary);
	const { sha256, bytes } = await snapshotFile(summary.benchmark.path);
	expect(summary.benchmark).toMatchObject({ sha256, bytes });
	const mode = (...path: string[]) =>
		statSync(join(directory, "import", ...path)).mode & 0o777;
	expect([mode(), mode("benchmark.json"), mode("misplaced.json")]).toEqual([
		0o700, 0o600, 0o600,
	]);
});

it("uses the clock of the computer and does not replace an earlier import", async () => {
	serve(1);
	const before = Date.now();
	const summary = await runAtlasImport(importOptions());
	expect(Date.parse(summary.importedAt)).toBeGreaterThanOrEqual(before);
	await expect(runAtlasImport(importOptions())).rejects.toThrow("EEXIST");
});

it("approves the exact file if the permission is on record", async () => {
	serve(1);
	const { benchmark } = await runAtlasImport(importOptions(), {
		now: () => now,
	});
	const permission = await save("permission.txt", "Synthetic permission");
	const options = {
		benchmark,
		permission,
		reviewerId: "reviewer",
		reviewedAt: "2027-01-01T00:00:00Z",
		outputPath: join(directory, "approved.json"),
	};
	await expect(
		runBenchmarkApproval({ ...options, permission: undefined }),
	).rejects.toThrow();
	await expect(
		runBenchmarkApproval({
			...options,
			benchmark: { ...benchmark, sha256: "0".repeat(64) },
		}),
	).rejects.toThrow("Pinned benchmark digest or size mismatch");
	await expect(
		runBenchmarkApproval({
			...options,
			permission: { ...permission, bytes: permission.bytes + 1 },
		}),
	).rejects.toThrow("Pinned permission digest or size mismatch");
	const pin = await runBenchmarkApproval(options);
	const approved = benchmarkSchema.parse(read("approved.json"));
	expect(approved.observations).toMatchObject([
		{
			permittedUse: "aggregate-report",
			review: { state: "approved", reviewerId: "reviewer" },
		},
	]);
	const { sha256, bytes } = await snapshotFile(options.outputPath);
	expect(pin).toEqual({ path: options.outputPath, sha256, bytes });
	await expect(runBenchmarkApproval(options)).rejects.toThrow("EEXIST");
});

it("tests the independence of a real SQLite fixture without addresses in the result", async () => {
	const { path } = await fixture(directory);
	const { sha256, bytes } = await snapshotFile(path);
	const misplaced = await save(
		"misplaced.json",
		JSON.stringify([
			{ ip: "1.0.0.1", lat: 34.05, lng: -118.24, impossibleKm: 900 },
			{ ip: "1.0.0.2", lat: -33.87, lng: 151.21, impossibleKm: 200 },
		]),
	);
	const outputPath = join(directory, "independence.json");
	const result = await runIndependenceTest({
		database: { path, sha256, bytes },
		misplaced,
		outputPath,
	});
	expect(result).toEqual({
		releaseId: "test-export",
		misplacedSha256: misplaced.sha256,
		all: { addresses: 2, withCoordinates: 2, nearFalseLocation: 1 },
		farMisplaced: { addresses: 1, withCoordinates: 1, nearFalseLocation: 1 },
	});
	expect(read("independence.json")).toEqual(result);
});
