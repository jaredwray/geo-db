import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	checkResources,
	compareSizes,
	compareStatistics,
	type RangeChurn,
	rangeChurn,
} from "../../../src/validate/release/changes.js";
import type { DatabaseStatistics } from "../../../src/validate/release/database.js";
import { fixture, toSchema2 } from "../../export/fixture.js";
import { policy } from "./fixtures.js";

let directory: string, current: Database.Database, previous: Database.Database;
beforeEach(async () => {
	directory = mkdtempSync(join(tmpdir(), "release-churn-test-"));
	const data = await fixture(directory);
	const baseline = join(directory, "baseline.sqlite");
	copyFileSync(data.path, baseline);
	current = new Database(data.path);
	previous = new Database(baseline);
});
afterEach(() => {
	current.close();
	previous.close();
	rmSync(directory, { recursive: true, force: true });
});
describe("streamed baseline comparisons", () => {
	it("coalesces unchanged adjacent rows and counts independent families", async () => {
		const result = await rangeChurn(current, previous);
		expect(result.locations4).toEqual({
			added: 0,
			removed: 0,
			changed: 0,
			unchanged: 4,
		});
		expect(result.asns6.unchanged).toBeGreaterThan(0);
	});
	it.each([false, true])(
		"detects added, removed, value-changed and resegmented ranges (%s)",
		async (reverse) => {
			current.exec(
				"DELETE FROM locations WHERE start=x'02000000'; UPDATE locations SET city='Different' WHERE start=x'09000000'; UPDATE locations SET end=x'01000005' WHERE start=x'01000001'; DELETE FROM asns WHERE family=6; DELETE FROM locations WHERE family=6",
			);
			previous.exec(
				"DELETE FROM asns WHERE family=4; DELETE FROM locations WHERE start=x'c0000009'",
			);
			const result = await rangeChurn(
				reverse ? previous : current,
				reverse ? current : previous,
			);
			expect(result.locations4.changed).toBe(1);
			expect(result.locations4.added).toBeGreaterThan(0);
			expect(result.locations4.removed).toBeGreaterThan(0);
			expect(result.asns4[reverse ? "removed" : "added"]).toBeGreaterThan(0);
			expect(result.asns6[reverse ? "added" : "removed"]).toBeGreaterThan(0);
		},
	);
	it("counts a changed postal code or time zone between two schema 3 releases", async () => {
		current.exec(
			"UPDATE locations SET postalCode='90001' WHERE family=4 AND postalCode IS NOT NULL; UPDATE locations SET timezone='Europe/Dublin' WHERE family=6 AND timezone IS NOT NULL",
		);
		const result = await rangeChurn(current, previous);
		expect(result.locations4.changed).toBe(1);
		expect(result.locations6.changed).toBe(2);
	});
	it("compares only the shared fields with a schema 2 baseline", async () => {
		previous.close();
		await toSchema2(join(directory, "baseline.sqlite"));
		previous = new Database(join(directory, "baseline.sqlite"));
		expect((await rangeChurn(current, previous)).locations4).toEqual({
			added: 0,
			removed: 0,
			changed: 0,
			unchanged: 4,
		});
		current.exec(
			"UPDATE locations SET city='Different' WHERE countryCode='GH'",
		);
		expect((await rangeChurn(current, previous)).locations4.changed).toBe(1);
	});
	it("closes streaming iterators when an invalid export record fails", async () => {
		current.exec(
			"PRAGMA ignore_check_constraints=ON; UPDATE locations SET lng=NULL",
		);
		await expect(rangeChurn(current, previous)).rejects.toThrow(
			"Incomplete coordinates",
		);
		expect(() => current.exec("DROP TABLE locations")).not.toThrow();
	});
	it("compares IPv6 coverage and unknown rates exactly, including a one-address loss", () => {
		const addresses = 1n << 100n;
		const baseline = {
			locations6: {
				rows: 10,
				addresses: addresses.toString(),
				unknown: { country: { rows: 0, addresses: "0" } },
			},
		} as DatabaseStatistics;
		const candidate = structuredClone(baseline);
		candidate.locations6.addresses = (addresses - 1n).toString();
		candidate.locations6.rows = 9;
		candidate.locations6.unknown.country = { rows: 1, addresses: "1" };
		const changes = {
			locations6: { added: 1, removed: 1, changed: 1, unchanged: 8 },
		} as RangeChurn;
		const limits = {
			...policy().changes,
			maxRowDecreaseBps: 0,
			maxAddressDecreaseBps: 0,
			maxUnknownIncreaseBps: 0,
			maxRangeChurnBps: 0,
		} as NonNullable<ReturnType<typeof policy>["changes"]>;
		expect(
			compareStatistics(candidate, baseline, changes, limits).every(
				(check) => check.status === "fail",
			),
		).toBe(true);
		expect(
			compareStatistics(
				baseline,
				candidate,
				{
					locations6: { added: 0, removed: 0, changed: 0, unchanged: 9 },
				} as RangeChurn,
				limits,
			).every((check) => check.status === "pass"),
		).toBe(true);
	});
	it("applies absolute resource budgets and growth limits without inventing missing limits", () => {
		const metrics = {
			schemaVersion: "1" as const,
			releaseId: "fixture",
			requestSha256: "a".repeat(64),
			candidateSha256: "b".repeat(64),
			artifactDigests: {
				cityMmdb: "c".repeat(64),
				asnMmdb: "d".repeat(64),
				sqliteGzip: "e".repeat(64),
			},
			completedAt: "2026-09-20T00:00:00Z",
			durationMs: 1000,
			peakRssBytes: 1000,
			peakScratchBytes: 1000,
		};
		expect(
			checkResources(metrics, metrics, policy()).every(
				(check) => check.status === "pass",
			),
		).toBe(true);
		expect(
			checkResources(
				{
					...metrics,
					durationMs: 9000000,
					peakRssBytes: 2000000,
					peakScratchBytes: 20000000,
				},
				metrics,
				policy(),
			).every((check) => check.status === "fail"),
		).toBe(true);
		expect(
			checkResources(metrics, null, {
				...policy(),
				limits: null,
				changes: null,
			}).every((check) => check.status === "incomplete"),
		).toBe(true);
		expect(
			checkResources(metrics, metrics, { ...policy(), changes: null }),
		).toHaveLength(3);
		expect(compareSizes({ city: 110 }, { city: 100 }, 1000)[0].status).toBe(
			"pass",
		);
		expect(compareSizes({ city: 111 }, { city: 100 }, 1000)[0].status).toBe(
			"fail",
		);
	});
});
