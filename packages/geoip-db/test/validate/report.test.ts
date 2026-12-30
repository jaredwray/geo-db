import { describe, expect, it } from "vitest";
import {
	type ComparisonResult,
	compareRecords,
} from "../../src/validate/compare.js";
import {
	buildReport,
	computeCoverage,
	computeFieldStats,
	determineVerdict,
	formatDisagreementsCsv,
	formatReport,
} from "../../src/validate/report.js";

function makeResult(
	overrides: Partial<ComparisonResult> = {},
): ComparisonResult {
	return {
		ip: "8.8.8.8",
		version: 4,
		label: "test",
		foundInCustom: true,
		foundInMaxmind: true,
		fields: [
			{
				field: "country",
				status: "match",
				customValue: "US",
				maxmindValue: "US",
			},
			{
				field: "region",
				status: "match",
				customValue: "Virginia",
				maxmindValue: "Virginia",
			},
			{
				field: "city",
				status: "match",
				customValue: "Ashburn",
				maxmindValue: "Ashburn",
			},
			{
				field: "postalCode",
				status: "match",
				customValue: "20149",
				maxmindValue: "20149",
			},
			{
				field: "lat/lng",
				status: "match",
				customValue: "39.04,-77.49",
				maxmindValue: "39.05,-77.47",
				detail: "distance: 1.5km",
			},
			{
				field: "timezone",
				status: "match",
				customValue: "America/New_York",
				maxmindValue: "America/New_York",
			},
			{
				field: "geonameId",
				status: "match",
				customValue: 4744870,
				maxmindValue: 4744870,
			},
		],
		...overrides,
	};
}

describe("computeCoverage", () => {
	it("should count totals correctly", () => {
		const results = [
			makeResult({ version: 4 }),
			makeResult({ version: 6, ip: "2001::1" }),
			makeResult({ ip: "1.2.3.4", foundInCustom: false }),
			makeResult({ ip: "5.6.7.8", foundInMaxmind: false }),
		];
		const coverage = computeCoverage(results);
		expect(coverage.total).toBe(4);
		expect(coverage.ipv4Count).toBe(3);
		expect(coverage.ipv6Count).toBe(1);
		expect(coverage.foundInCustom).toBe(3);
		expect(coverage.foundInMaxmind).toBe(3);
		expect(coverage.foundInBoth).toBe(2);
	});

	it("should handle empty results", () => {
		const coverage = computeCoverage([]);
		expect(coverage.total).toBe(0);
		expect(coverage.foundInBoth).toBe(0);
	});
});

describe("computeFieldStats", () => {
	it("should count field statuses correctly", () => {
		const results = [
			makeResult(),
			makeResult({
				ip: "1.2.3.4",
				fields: [
					{
						field: "country",
						status: "mismatch",
						customValue: "US",
						maxmindValue: "CA",
					},
					{
						field: "region",
						status: "customOnly",
						customValue: "Virginia",
						maxmindValue: "",
					},
					{
						field: "city",
						status: "maxmindOnly",
						customValue: "",
						maxmindValue: "Toronto",
					},
					{
						field: "postalCode",
						status: "bothMissing",
						customValue: "",
						maxmindValue: "",
					},
					{
						field: "lat/lng",
						status: "match",
						customValue: "39,-77",
						maxmindValue: "39,-77",
					},
					{
						field: "timezone",
						status: "match",
						customValue: "America/New_York",
						maxmindValue: "America/New_York",
					},
					{
						field: "geonameId",
						status: "bothMissing",
						customValue: 0,
						maxmindValue: 0,
					},
				],
			}),
		];

		const stats = computeFieldStats(results);
		expect(stats.country.matches).toBe(1);
		expect(stats.country.mismatches).toBe(1);
		expect(stats.country.total).toBe(2);
		expect(stats.region.customOnly).toBe(1);
		expect(stats.city.maxmindOnly).toBe(1);
		expect(stats.postalCode.bothMissing).toBe(1);
		expect(stats.geonameId.bothMissing).toBe(1);
	});

	it("should compute rate excluding bothMissing", () => {
		const results = [
			makeResult(),
			makeResult({
				ip: "1.2.3.4",
				fields: [
					{
						field: "country",
						status: "match",
						customValue: "US",
						maxmindValue: "US",
					},
					{
						field: "region",
						status: "bothMissing",
						customValue: "",
						maxmindValue: "",
					},
					{
						field: "city",
						status: "bothMissing",
						customValue: "",
						maxmindValue: "",
					},
					{
						field: "postalCode",
						status: "bothMissing",
						customValue: "",
						maxmindValue: "",
					},
					{
						field: "lat/lng",
						status: "bothMissing",
						customValue: undefined,
						maxmindValue: undefined,
					},
					{
						field: "timezone",
						status: "bothMissing",
						customValue: "",
						maxmindValue: "",
					},
					{
						field: "geonameId",
						status: "bothMissing",
						customValue: 0,
						maxmindValue: 0,
					},
				],
			}),
		];

		const stats = computeFieldStats(results);
		// country: 2 matches, 0 bothMissing, denominator = 2, rate = 1.0
		expect(stats.country.rate).toBe(1.0);
		// region: 1 match, 1 bothMissing, denominator = 1, rate = 1.0
		expect(stats.region.rate).toBe(1.0);
	});

	it("should handle rate when all bothMissing", () => {
		const results = [
			makeResult({
				fields: [
					{
						field: "country",
						status: "bothMissing",
						customValue: "",
						maxmindValue: "",
					},
					{
						field: "region",
						status: "bothMissing",
						customValue: "",
						maxmindValue: "",
					},
					{
						field: "city",
						status: "bothMissing",
						customValue: "",
						maxmindValue: "",
					},
					{
						field: "postalCode",
						status: "bothMissing",
						customValue: "",
						maxmindValue: "",
					},
					{
						field: "lat/lng",
						status: "bothMissing",
						customValue: undefined,
						maxmindValue: undefined,
					},
					{
						field: "timezone",
						status: "bothMissing",
						customValue: "",
						maxmindValue: "",
					},
					{
						field: "geonameId",
						status: "bothMissing",
						customValue: 0,
						maxmindValue: 0,
					},
				],
			}),
		];
		const stats = computeFieldStats(results);
		expect(stats.country.rate).toBe(0);
	});

	it("should ignore unknown field names", () => {
		const results = [
			makeResult({
				fields: [
					{
						field: "unknownField",
						status: "match",
						customValue: "a",
						maxmindValue: "a",
					},
					{
						field: "country",
						status: "match",
						customValue: "US",
						maxmindValue: "US",
					},
				],
			}),
		];
		const stats = computeFieldStats(results);
		expect(stats.country.matches).toBe(1);
		expect(stats.unknownField).toBeUndefined();
	});

	it("counts one-sided fields even when one database misses the lookup", () => {
		const results = [
			compareRecords(
				undefined,
				{ country: "US" } as never,
				undefined,
				"1",
				4,
				"missing custom",
			),
			compareRecords(
				{ country: "US" } as never,
				undefined,
				undefined,
				"2",
				4,
				"missing reference",
			),
		];
		const stats = computeFieldStats(results);
		expect(stats.country.total).toBe(2);
		expect(stats.country.maxmindOnly).toBe(1);
		expect(stats.country.customOnly).toBe(1);
	});
});

describe("determineVerdict", () => {
	it("should return PASS when all thresholds met", () => {
		const stats = {
			country: {
				matches: 96,
				mismatches: 4,
				customOnly: 0,
				maxmindOnly: 0,
				bothMissing: 0,
				total: 100,
				rate: 0.96,
			},
			region: {
				matches: 80,
				mismatches: 20,
				customOnly: 0,
				maxmindOnly: 0,
				bothMissing: 0,
				total: 100,
				rate: 0.8,
			},
			city: {
				matches: 85,
				mismatches: 15,
				customOnly: 0,
				maxmindOnly: 0,
				bothMissing: 0,
				total: 100,
				rate: 0.85,
			},
			postalCode: {
				matches: 60,
				mismatches: 40,
				customOnly: 0,
				maxmindOnly: 0,
				bothMissing: 0,
				total: 100,
				rate: 0.6,
			},
			"lat/lng": {
				matches: 92,
				mismatches: 8,
				customOnly: 0,
				maxmindOnly: 0,
				bothMissing: 0,
				total: 100,
				rate: 0.92,
			},
			timezone: {
				matches: 98,
				mismatches: 2,
				customOnly: 0,
				maxmindOnly: 0,
				bothMissing: 0,
				total: 100,
				rate: 0.98,
			},
			geonameId: {
				matches: 70,
				mismatches: 30,
				customOnly: 0,
				maxmindOnly: 0,
				bothMissing: 0,
				total: 100,
				rate: 0.7,
			},
		};
		expect(determineVerdict(stats, computeCoverage([makeResult()]))).toBe(
			"PASS",
		);
	});

	it("should return NEEDS_REVIEW when country is below 95%", () => {
		const stats = {
			country: {
				matches: 90,
				mismatches: 10,
				customOnly: 0,
				maxmindOnly: 0,
				bothMissing: 0,
				total: 100,
				rate: 0.9,
			},
			region: {
				matches: 80,
				mismatches: 20,
				customOnly: 0,
				maxmindOnly: 0,
				bothMissing: 0,
				total: 100,
				rate: 0.8,
			},
			city: {
				matches: 85,
				mismatches: 15,
				customOnly: 0,
				maxmindOnly: 0,
				bothMissing: 0,
				total: 100,
				rate: 0.85,
			},
			postalCode: {
				matches: 60,
				mismatches: 40,
				customOnly: 0,
				maxmindOnly: 0,
				bothMissing: 0,
				total: 100,
				rate: 0.6,
			},
			"lat/lng": {
				matches: 92,
				mismatches: 8,
				customOnly: 0,
				maxmindOnly: 0,
				bothMissing: 0,
				total: 100,
				rate: 0.92,
			},
			timezone: {
				matches: 98,
				mismatches: 2,
				customOnly: 0,
				maxmindOnly: 0,
				bothMissing: 0,
				total: 100,
				rate: 0.98,
			},
			geonameId: {
				matches: 70,
				mismatches: 30,
				customOnly: 0,
				maxmindOnly: 0,
				bothMissing: 0,
				total: 100,
				rate: 0.7,
			},
		};
		expect(determineVerdict(stats, computeCoverage([makeResult()]))).toBe(
			"NEEDS_REVIEW",
		);
	});

	it("should return NEEDS_REVIEW when city is below 80%", () => {
		const stats = {
			country: {
				matches: 96,
				mismatches: 4,
				customOnly: 0,
				maxmindOnly: 0,
				bothMissing: 0,
				total: 100,
				rate: 0.96,
			},
			region: {
				matches: 80,
				mismatches: 20,
				customOnly: 0,
				maxmindOnly: 0,
				bothMissing: 0,
				total: 100,
				rate: 0.8,
			},
			city: {
				matches: 70,
				mismatches: 30,
				customOnly: 0,
				maxmindOnly: 0,
				bothMissing: 0,
				total: 100,
				rate: 0.7,
			},
			postalCode: {
				matches: 60,
				mismatches: 40,
				customOnly: 0,
				maxmindOnly: 0,
				bothMissing: 0,
				total: 100,
				rate: 0.6,
			},
			"lat/lng": {
				matches: 92,
				mismatches: 8,
				customOnly: 0,
				maxmindOnly: 0,
				bothMissing: 0,
				total: 100,
				rate: 0.92,
			},
			timezone: {
				matches: 98,
				mismatches: 2,
				customOnly: 0,
				maxmindOnly: 0,
				bothMissing: 0,
				total: 100,
				rate: 0.98,
			},
			geonameId: {
				matches: 70,
				mismatches: 30,
				customOnly: 0,
				maxmindOnly: 0,
				bothMissing: 0,
				total: 100,
				rate: 0.7,
			},
		};
		expect(determineVerdict(stats, computeCoverage([makeResult()]))).toBe(
			"NEEDS_REVIEW",
		);
	});

	it("should return NEEDS_REVIEW when lat/lng is below 90%", () => {
		const stats = {
			country: {
				matches: 96,
				mismatches: 4,
				customOnly: 0,
				maxmindOnly: 0,
				bothMissing: 0,
				total: 100,
				rate: 0.96,
			},
			region: {
				matches: 80,
				mismatches: 20,
				customOnly: 0,
				maxmindOnly: 0,
				bothMissing: 0,
				total: 100,
				rate: 0.8,
			},
			city: {
				matches: 85,
				mismatches: 15,
				customOnly: 0,
				maxmindOnly: 0,
				bothMissing: 0,
				total: 100,
				rate: 0.85,
			},
			postalCode: {
				matches: 60,
				mismatches: 40,
				customOnly: 0,
				maxmindOnly: 0,
				bothMissing: 0,
				total: 100,
				rate: 0.6,
			},
			"lat/lng": {
				matches: 80,
				mismatches: 20,
				customOnly: 0,
				maxmindOnly: 0,
				bothMissing: 0,
				total: 100,
				rate: 0.8,
			},
			timezone: {
				matches: 98,
				mismatches: 2,
				customOnly: 0,
				maxmindOnly: 0,
				bothMissing: 0,
				total: 100,
				rate: 0.98,
			},
			geonameId: {
				matches: 70,
				mismatches: 30,
				customOnly: 0,
				maxmindOnly: 0,
				bothMissing: 0,
				total: 100,
				rate: 0.7,
			},
		};
		expect(determineVerdict(stats, computeCoverage([makeResult()]))).toBe(
			"NEEDS_REVIEW",
		);
	});
});

describe("buildReport", () => {
	it("should build a complete report", () => {
		const results = [
			makeResult(),
			makeResult({
				ip: "1.2.3.4",
				fields: [
					{
						field: "country",
						status: "mismatch",
						customValue: "US",
						maxmindValue: "CA",
					},
					{
						field: "region",
						status: "match",
						customValue: "Ontario",
						maxmindValue: "Ontario",
					},
					{
						field: "city",
						status: "mismatch",
						customValue: "Toronto",
						maxmindValue: "Ottawa",
					},
					{
						field: "postalCode",
						status: "match",
						customValue: "M5V",
						maxmindValue: "M5V",
					},
					{
						field: "lat/lng",
						status: "match",
						customValue: "43.6,-79.4",
						maxmindValue: "43.7,-79.3",
					},
					{
						field: "timezone",
						status: "match",
						customValue: "America/Toronto",
						maxmindValue: "America/Toronto",
					},
					{
						field: "geonameId",
						status: "mismatch",
						customValue: 123,
						maxmindValue: 456,
					},
				],
			}),
		];

		const report = buildReport(
			results,
			"/path/to/custom.db",
			"/path/to/maxmind.mmdb",
		);
		expect(report.meta.customDbPath).toBe("/path/to/custom.db");
		expect(report.meta.maxmindPath).toBe("/path/to/maxmind.mmdb");
		expect(report.coverage.total).toBe(2);
		expect(report.coverage.foundInBoth).toBe(2);
		expect(report.fieldStats.country.matches).toBe(1);
		expect(report.fieldStats.country.mismatches).toBe(1);
		expect(report.disagreements.length).toBe(1);
		expect(report.disagreements[0].ip).toBe("1.2.3.4");
	});

	it("should not include results without mismatches in disagreements", () => {
		const results = [makeResult()];
		const report = buildReport(results, "a.db", "b.mmdb");
		expect(report.disagreements.length).toBe(0);
	});

	it("should not include results where either DB is missing", () => {
		const results = [makeResult({ foundInCustom: false })];
		const report = buildReport(results, "a.db", "b.mmdb");
		expect(report.disagreements.length).toBe(0);
	});

	it("should set date to today", () => {
		const report = buildReport([], "a.db", "b.mmdb");
		expect(report.meta.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
	});
});

describe("formatReport", () => {
	it("should produce a formatted string with all sections", () => {
		const results = [
			makeResult(),
			makeResult({
				ip: "1.2.3.4",
				fields: [
					{
						field: "country",
						status: "mismatch",
						customValue: "US",
						maxmindValue: "CA",
					},
					{
						field: "region",
						status: "match",
						customValue: "Ontario",
						maxmindValue: "Ontario",
					},
					{
						field: "city",
						status: "mismatch",
						customValue: "Toronto",
						maxmindValue: "Ottawa",
					},
					{
						field: "postalCode",
						status: "match",
						customValue: "M5V",
						maxmindValue: "M5V",
					},
					{
						field: "lat/lng",
						status: "match",
						customValue: "43.6,-79.4",
						maxmindValue: "43.7,-79.3",
					},
					{
						field: "timezone",
						status: "match",
						customValue: "America/Toronto",
						maxmindValue: "America/Toronto",
					},
					{
						field: "geonameId",
						status: "match",
						customValue: 123,
						maxmindValue: 123,
					},
				],
			}),
		];

		const report = buildReport(results, "custom.db", "maxmind.mmdb");
		const formatted = formatReport(report);

		expect(formatted).toContain("=== GeoIP Database Validation Report ===");
		expect(formatted).toContain("custom.db");
		expect(formatted).toContain("maxmind.mmdb");
		expect(formatted).toContain("IPs tested: 2");
		// Coverage table with all three DBs
		expect(formatted).toContain("| Source");
		expect(formatted).toContain("| geo-db");
		expect(formatted).toContain("| MaxMind");
		expect(formatted).toContain("| IP2");
		expect(formatted).toContain("| All Three");
		// Field stats table
		expect(formatted).toContain("Field Match Rates");
		expect(formatted).toContain("| country");
		expect(formatted).toContain(`Verdict: ${report.verdict}`);
	});

	it("should handle empty results", () => {
		const report = buildReport([], "a.db", "b.mmdb");
		const formatted = formatReport(report);
		expect(formatted).toContain("IPs tested: 0");
		expect(formatted).not.toContain("Disagreements");
	});

	it("should handle zero total in coverage", () => {
		const report = buildReport([], "a.db", "b.mmdb");
		const formatted = formatReport(report);
		expect(formatted).toContain("N/A");
	});

	it("should render per-field disagreement tables when all three DBs disagree", () => {
		const mkResult = (
			ip: string,
			geodb: { country: string; region: string; city: string },
			maxmind: { country: string; region: string; city: string },
			ip2: { country: string; region: string; city: string },
		): ComparisonResult => {
			const baseFields = {
				postalCode: "",
				lat: 0,
				lng: 0,
				timezone: "",
				geonameId: 0,
			};
			return {
				ip,
				version: 4,
				label: ip,
				foundInCustom: true,
				foundInMaxmind: true,
				foundInIp2: true,
				customResult: { ...geodb, ...baseFields },
				maxmindResult: { ...maxmind, ...baseFields },
				ip2Result: { ...ip2, ...baseFields },
				fields: [],
			};
		};

		const results: ComparisonResult[] = [
			// country: 2v1 (geo-db outlier), region + city all agree
			mkResult(
				"1.2.3.4",
				{ country: "CA", region: "Ontario", city: "Toronto" },
				{ country: "US", region: "Ontario", city: "Toronto" },
				{ country: "US", region: "Ontario", city: "Toronto" },
			),
			// region: 3-way disagreement on region
			mkResult(
				"5.6.7.8",
				{ country: "US", region: "California", city: "San Francisco" },
				{ country: "US", region: "CA", city: "San Francisco" },
				{ country: "US", region: "Cali", city: "San Francisco" },
			),
			// city: 2v1 split
			mkResult(
				"9.10.11.12",
				{ country: "US", region: "California", city: "San Jose" },
				{ country: "US", region: "California", city: "San Jose" },
				{ country: "US", region: "California", city: "Sunnyvale" },
			),
			// All three agree → should not appear
			mkResult(
				"20.20.20.20",
				{ country: "US", region: "New York", city: "New York" },
				{ country: "US", region: "New York", city: "New York" },
				{ country: "US", region: "New York", city: "New York" },
			),
		];

		const report = buildReport(results, "a.db", "b.mmdb");
		const formatted = formatReport(report);

		expect(formatted).toContain("Country Disagreements");
		expect(formatted).toContain("Region Disagreements");
		expect(formatted).toContain("City Disagreements");
		expect(formatted).toContain("1.2.3.4");
		expect(formatted).toContain("5.6.7.8");
		expect(formatted).toContain("9.10.11.12");
		// All-agree IP should not appear in any table
		expect(formatted).not.toContain("20.20.20.20");
	});

	it("should skip disagreement tables when no disagreements exist", () => {
		const result: ComparisonResult = {
			ip: "1.2.3.4",
			version: 4,
			label: "agree",
			foundInCustom: true,
			foundInMaxmind: true,
			foundInIp2: true,
			customResult: {
				country: "US",
				region: "CA",
				city: "SF",
				postalCode: "",
				lat: 0,
				lng: 0,
				timezone: "",
				geonameId: 0,
			},
			maxmindResult: {
				country: "US",
				region: "CA",
				city: "SF",
				postalCode: "",
				lat: 0,
				lng: 0,
				timezone: "",
				geonameId: 0,
			},
			ip2Result: {
				country: "US",
				region: "CA",
				city: "SF",
				postalCode: "",
				lat: 0,
				lng: 0,
				timezone: "",
				geonameId: 0,
			},
			fields: [],
		};
		const report = buildReport([result], "a.db", "b.mmdb");
		const formatted = formatReport(report);

		expect(formatted).not.toContain("Country Disagreements");
		expect(formatted).not.toContain("Region Disagreements");
		expect(formatted).not.toContain("City Disagreements");
	});

	it("should truncate cell values longer than the column width", () => {
		// IPv6 addresses can exceed the 22-char IP column width — should ellipsize
		const longIp = "2001:db8:aaaa:bbbb:cccc:dddd:eeee:ffff";
		const result: ComparisonResult = {
			ip: longIp,
			version: 6,
			label: "long-ip",
			foundInCustom: true,
			foundInMaxmind: true,
			foundInIp2: true,
			customResult: {
				country: "US",
				region: "",
				city: "",
				postalCode: "",
				lat: 0,
				lng: 0,
				timezone: "",
				geonameId: 0,
			},
			maxmindResult: {
				country: "CA",
				region: "",
				city: "",
				postalCode: "",
				lat: 0,
				lng: 0,
				timezone: "",
				geonameId: 0,
			},
			ip2Result: {
				country: "US",
				region: "",
				city: "",
				postalCode: "",
				lat: 0,
				lng: 0,
				timezone: "",
				geonameId: 0,
			},
			fields: [],
		};
		const report = buildReport([result], "a.db", "b.mmdb");
		const formatted = formatReport(report);
		expect(formatted).toContain("…");
	});

	it("should render an AI column when verdicts are present", () => {
		const result: ComparisonResult = {
			ip: "1.2.3.4",
			version: 4,
			label: "ai-row",
			foundInCustom: true,
			foundInMaxmind: true,
			foundInIp2: true,
			customResult: {
				country: "US",
				region: "",
				city: "",
				postalCode: "",
				lat: 0,
				lng: 0,
				timezone: "",
				geonameId: 0,
			},
			maxmindResult: {
				country: "United States",
				region: "",
				city: "",
				postalCode: "",
				lat: 0,
				lng: 0,
				timezone: "",
				geonameId: 0,
			},
			ip2Result: {
				country: "USA",
				region: "",
				city: "",
				postalCode: "",
				lat: 0,
				lng: 0,
				timezone: "",
				geonameId: 0,
			},
			fields: [],
		};
		const report = buildReport([result], "a.db", "b.mmdb");
		// Attach AI verdicts to the fieldDisagreements (different so they survive the filter)
		if (report.fieldDisagreements) {
			for (const r of report.fieldDisagreements.country) {
				r.aiVerdict = "different";
				r.aiReason = "neither matches";
			}
		}
		const formatted = formatReport(report);
		expect(formatted).toContain("| AI");
		expect(formatted).toContain("different");
		expect(formatted).toContain("neither matches");
	});

	it("should hide rows the AI marked as similar", () => {
		const mkResult = (ip: string, geodb: string): ComparisonResult => ({
			ip,
			version: 4,
			label: ip,
			foundInCustom: true,
			foundInMaxmind: true,
			foundInIp2: true,
			customResult: {
				country: geodb,
				region: "",
				city: "",
				postalCode: "",
				lat: 0,
				lng: 0,
				timezone: "",
				geonameId: 0,
			},
			maxmindResult: {
				country: "United States",
				region: "",
				city: "",
				postalCode: "",
				lat: 0,
				lng: 0,
				timezone: "",
				geonameId: 0,
			},
			ip2Result: {
				country: "USA",
				region: "",
				city: "",
				postalCode: "",
				lat: 0,
				lng: 0,
				timezone: "",
				geonameId: 0,
			},
			fields: [],
		});

		const results = [mkResult("1.1.1.1", "US"), mkResult("2.2.2.2", "DE")];
		const report = buildReport(results, "a.db", "b.mmdb");
		if (report.fieldDisagreements) {
			report.fieldDisagreements.country[0].aiVerdict = "similar";
			report.fieldDisagreements.country[0].aiReason = "all US variants";
			report.fieldDisagreements.country[1].aiVerdict = "different";
			report.fieldDisagreements.country[1].aiReason = "DE != US";
		}
		const formatted = formatReport(report);

		// The "similar" row should be filtered out
		expect(formatted).not.toContain("1.1.1.1");
		// The "different" row should remain
		expect(formatted).toContain("2.2.2.2");
		// Header should mention the filter count
		expect(formatted).toContain("AI filtered 1 similar");
	});

	it("should skip the table entirely when AI marks all rows as similar", () => {
		const result: ComparisonResult = {
			ip: "1.1.1.1",
			version: 4,
			label: "all-similar",
			foundInCustom: true,
			foundInMaxmind: true,
			foundInIp2: true,
			customResult: {
				country: "US",
				region: "",
				city: "",
				postalCode: "",
				lat: 0,
				lng: 0,
				timezone: "",
				geonameId: 0,
			},
			maxmindResult: {
				country: "United States",
				region: "",
				city: "",
				postalCode: "",
				lat: 0,
				lng: 0,
				timezone: "",
				geonameId: 0,
			},
			ip2Result: {
				country: "USA",
				region: "",
				city: "",
				postalCode: "",
				lat: 0,
				lng: 0,
				timezone: "",
				geonameId: 0,
			},
			fields: [],
		};
		const report = buildReport([result], "a.db", "b.mmdb");
		if (report.fieldDisagreements) {
			report.fieldDisagreements.country[0].aiVerdict = "similar";
			report.fieldDisagreements.country[0].aiReason = "ok";
		}
		const formatted = formatReport(report);
		expect(formatted).not.toContain("Country Disagreements");
	});

	it("should skip rows where all three values are empty", () => {
		const result: ComparisonResult = {
			ip: "1.2.3.4",
			version: 4,
			label: "all-empty",
			foundInCustom: true,
			foundInMaxmind: true,
			foundInIp2: true,
			customResult: {
				country: "",
				region: "",
				city: "",
				postalCode: "",
				lat: 0,
				lng: 0,
				timezone: "",
				geonameId: 0,
			},
			maxmindResult: {
				country: "",
				region: "",
				city: "",
				postalCode: "",
				lat: 0,
				lng: 0,
				timezone: "",
				geonameId: 0,
			},
			ip2Result: {
				country: "",
				region: "",
				city: "",
				postalCode: "",
				lat: 0,
				lng: 0,
				timezone: "",
				geonameId: 0,
			},
			fields: [],
		};
		const report = buildReport([result], "a.db", "b.mmdb");
		// fieldDisagreements should be empty arrays — the empty-everywhere row was skipped
		expect(report.fieldDisagreements?.country).toEqual([]);
		expect(report.fieldDisagreements?.region).toEqual([]);
		expect(report.fieldDisagreements?.city).toEqual([]);
	});

	it("should use findFieldDisagreements when fieldDisagreements is absent", () => {
		const result: ComparisonResult = {
			ip: "1.2.3.4",
			version: 4,
			label: "no-fd",
			foundInCustom: true,
			foundInMaxmind: true,
			foundInIp2: true,
			customResult: {
				country: "US",
				region: "",
				city: "",
				postalCode: "",
				lat: 0,
				lng: 0,
				timezone: "",
				geonameId: 0,
			},
			maxmindResult: {
				country: "CA",
				region: "",
				city: "",
				postalCode: "",
				lat: 0,
				lng: 0,
				timezone: "",
				geonameId: 0,
			},
			ip2Result: {
				country: "US",
				region: "",
				city: "",
				postalCode: "",
				lat: 0,
				lng: 0,
				timezone: "",
				geonameId: 0,
			},
			fields: [],
		};
		const report = buildReport([result], "a.db", "b.mmdb");
		const reportWithoutFd = { ...report, fieldDisagreements: undefined };
		const formatted = formatReport(reportWithoutFd);
		expect(formatted).toContain("Country Disagreements");
		expect(formatted).toContain("1.2.3.4");
	});

	it("should render empty string for aiVerdict when undefined in an AI-enabled table", () => {
		const mkCountryRow = (
			ip: string,
			geodb: string,
			maxmind: string,
		): ComparisonResult => ({
			ip,
			version: 4,
			label: ip,
			foundInCustom: true,
			foundInMaxmind: true,
			foundInIp2: true,
			customResult: {
				country: geodb,
				region: "",
				city: "",
				postalCode: "",
				lat: 0,
				lng: 0,
				timezone: "",
				geonameId: 0,
			},
			maxmindResult: {
				country: maxmind,
				region: "",
				city: "",
				postalCode: "",
				lat: 0,
				lng: 0,
				timezone: "",
				geonameId: 0,
			},
			ip2Result: {
				country: "US",
				region: "",
				city: "",
				postalCode: "",
				lat: 0,
				lng: 0,
				timezone: "",
				geonameId: 0,
			},
			fields: [],
		});

		const results = [
			mkCountryRow("1.1.1.1", "US", "CA"),
			mkCountryRow("2.2.2.2", "DE", "CA"),
		];
		const report = buildReport(results, "a.db", "b.mmdb");
		if (report.fieldDisagreements) {
			// First row gets a verdict with no reason (aiReason undefined)
			report.fieldDisagreements.country[0].aiVerdict = "different";
			// Second row has no verdict (aiVerdict undefined) — triggers formatAiVerdict(undefined)
		}
		const formatted = formatReport(report);
		expect(formatted).toContain("| AI");
		expect(formatted).toContain("different");
		// The row without verdict renders an empty verdict cell — just check it doesn't crash
		expect(formatted).toContain("2.2.2.2");
	});

	it("should limit each disagreement table to 30 rows", () => {
		const results: ComparisonResult[] = [];
		for (let i = 0; i < 40; i++) {
			results.push({
				ip: `10.0.0.${i}`,
				version: 4,
				label: `row-${i}`,
				foundInCustom: true,
				foundInMaxmind: true,
				foundInIp2: true,
				customResult: {
					country: "US",
					region: "",
					city: "",
					postalCode: "",
					lat: 0,
					lng: 0,
					timezone: "",
					geonameId: 0,
				},
				maxmindResult: {
					country: "CA",
					region: "",
					city: "",
					postalCode: "",
					lat: 0,
					lng: 0,
					timezone: "",
					geonameId: 0,
				},
				ip2Result: {
					country: "US",
					region: "",
					city: "",
					postalCode: "",
					lat: 0,
					lng: 0,
					timezone: "",
					geonameId: 0,
				},
				fields: [],
			});
		}
		const report = buildReport(results, "a.db", "b.mmdb");
		const formatted = formatReport(report);

		expect(formatted).toContain("Country Disagreements (30 of 40 shown)");
		// First row is present, last row (should be cut) is not
		expect(formatted).toContain("10.0.0.0");
		expect(formatted).not.toContain("10.0.0.35");
	});

	it("should show one-side-missing count in field stats", () => {
		const results = [
			makeResult({
				fields: [
					{
						field: "country",
						status: "match",
						customValue: "US",
						maxmindValue: "US",
					},
					{
						field: "region",
						status: "customOnly",
						customValue: "Virginia",
						maxmindValue: "",
					},
					{
						field: "city",
						status: "maxmindOnly",
						customValue: "",
						maxmindValue: "Ashburn",
					},
					{
						field: "postalCode",
						status: "match",
						customValue: "20149",
						maxmindValue: "20149",
					},
					{
						field: "lat/lng",
						status: "match",
						customValue: "39,-77",
						maxmindValue: "39,-77",
					},
					{
						field: "timezone",
						status: "match",
						customValue: "America/New_York",
						maxmindValue: "America/New_York",
					},
					{
						field: "geonameId",
						status: "match",
						customValue: 123,
						maxmindValue: 123,
					},
				],
			}),
		];
		const report = buildReport(results, "a.db", "b.mmdb");
		const formatted = formatReport(report);
		// Table has geo-db Only and MaxMind Only columns with non-zero values
		expect(formatted).toContain("geo-db Only");
		expect(formatted).toContain("MaxMind Only");
	});
});

describe("formatDisagreementsCsv", () => {
	it("should produce CSV with headers", () => {
		const results = [
			makeResult({
				ip: "1.2.3.4",
				fields: [
					{
						field: "country",
						status: "mismatch",
						customValue: "US",
						maxmindValue: "CA",
					},
					{
						field: "region",
						status: "match",
						customValue: "Virginia",
						maxmindValue: "Virginia",
					},
					{
						field: "city",
						status: "mismatch",
						customValue: "Toronto",
						maxmindValue: "Ottawa",
					},
					{
						field: "postalCode",
						status: "bothMissing",
						customValue: "",
						maxmindValue: "",
					},
					{
						field: "lat/lng",
						status: "match",
						customValue: "39,-77",
						maxmindValue: "39,-77",
					},
					{
						field: "timezone",
						status: "match",
						customValue: "America/New_York",
						maxmindValue: "America/New_York",
					},
					{
						field: "geonameId",
						status: "customOnly",
						customValue: 123,
						maxmindValue: 0,
					},
				],
			}),
		];
		const report = buildReport(results, "a.db", "b.mmdb");
		const csv = formatDisagreementsCsv(report);
		const lines = csv.split("\n");

		expect(lines[0]).toBe(
			"ip,version,label,field,status,geodb_value,maxmind_value,ip2_value,detail,asn,asn_org,network_type,confidence,ai_verdict,ai_reason",
		);
		// Should include mismatch and customOnly rows, but not match or bothMissing
		expect(lines.length).toBe(4); // header + 3 non-match/non-bothMissing rows
		expect(lines[1]).toContain("country");
		expect(lines[1]).toContain("US");
		expect(lines[1]).toContain("CA");
	});

	it("should escape CSV values with commas and quotes", () => {
		const results = [
			makeResult({
				ip: "1.2.3.4",
				fields: [
					{
						field: "city",
						status: "mismatch",
						customValue: 'City, "Test"',
						maxmindValue: "Normal",
					},
					{
						field: "country",
						status: "match",
						customValue: "US",
						maxmindValue: "US",
					},
					{
						field: "region",
						status: "match",
						customValue: "VA",
						maxmindValue: "VA",
					},
					{
						field: "postalCode",
						status: "match",
						customValue: "20149",
						maxmindValue: "20149",
					},
					{
						field: "lat/lng",
						status: "match",
						customValue: "39,-77",
						maxmindValue: "39,-77",
					},
					{
						field: "timezone",
						status: "match",
						customValue: "America/New_York",
						maxmindValue: "America/New_York",
					},
					{
						field: "geonameId",
						status: "match",
						customValue: 123,
						maxmindValue: 123,
					},
				],
			}),
		];
		const report = buildReport(results, "a.db", "b.mmdb");
		const csv = formatDisagreementsCsv(report);

		expect(csv).toContain('"City, ""Test"""');
	});

	it("should handle empty disagreements", () => {
		const report = buildReport([makeResult()], "a.db", "b.mmdb");
		const csv = formatDisagreementsCsv(report);
		const lines = csv.split("\n");
		expect(lines.length).toBe(1); // header only
	});

	it("should include ip2 values in CSV when ip2Result is present", () => {
		const mismatchFields = (
			field: string,
			customValue: string | number,
			maxmindValue: string | number,
		) =>
			[
				{
					field: "country",
					status: "mismatch" as const,
					customValue: "US",
					maxmindValue: "CA",
				},
				{
					field: "region",
					status: "mismatch" as const,
					customValue: "California",
					maxmindValue: "Nevada",
				},
				{
					field: "city",
					status: "mismatch" as const,
					customValue: "San Francisco",
					maxmindValue: "Reno",
				},
				{
					field: "postalCode",
					status: "mismatch" as const,
					customValue: "94043",
					maxmindValue: "89501",
				},
				{
					field: "lat/lng",
					status: "mismatch" as const,
					customValue: "37,-122",
					maxmindValue: "39,-119",
				},
				{
					field: "timezone",
					status: "mismatch" as const,
					customValue: "America/Los_Angeles",
					maxmindValue: "America/Denver",
				},
				{
					field: "geonameId",
					status: "mismatch" as const,
					customValue: 123,
					maxmindValue: 456,
				},
				{
					field: "unknownField",
					status: "mismatch" as const,
					customValue,
					maxmindValue,
				},
			].filter((f) => f.field === field || field === "all");

		const result: ComparisonResult = {
			ip: "1.2.3.4",
			version: 4,
			label: "csv-ip2-test",
			foundInCustom: true,
			foundInMaxmind: true,
			foundInIp2: true,
			ip2Result: {
				country: "IP2-US",
				region: "IP2-CA",
				city: "IP2-SF",
				postalCode: "IP2-94043",
				lat: 37.5,
				lng: -122.5,
				timezone: "IP2-TZ",
				geonameId: 999,
			},
			fields: mismatchFields("all", "x", "y"),
		};
		const report = buildReport([result], "a.db", "b.mmdb");
		const csv = formatDisagreementsCsv(report);

		// All ip2 field values should appear in the CSV
		expect(csv).toContain("IP2-US");
		expect(csv).toContain("IP2-CA");
		expect(csv).toContain("IP2-SF");
		expect(csv).toContain("IP2-94043");
		expect(csv).toContain("37.5,-122.5");
		expect(csv).toContain("IP2-TZ");
		expect(csv).toContain("999");
	});

	it("should emit empty ip2_value when ip2Result is absent", () => {
		const result: ComparisonResult = {
			ip: "1.2.3.4",
			version: 4,
			label: "no-ip2",
			foundInCustom: true,
			foundInMaxmind: true,
			foundInIp2: false,
			fields: [
				{
					field: "country",
					status: "mismatch",
					customValue: "US",
					maxmindValue: "CA",
				},
			],
		};
		const report = buildReport([result], "a.db", "b.mmdb");
		const csv = formatDisagreementsCsv(report);
		const lines = csv.split("\n");
		// Row: ip,version,label,field,status,geodb_value,maxmind_value,ip2_value,detail,...
		// ip2_value (8th column, zero-indexed 7) should be empty
		const cells = lines[1].split(",");
		expect(cells[7]).toBe("");
	});

	it("should emit empty string for undefined customValue and maxmindValue", () => {
		const result: ComparisonResult = {
			ip: "1.2.3.4",
			version: 4,
			label: "undef-values",
			foundInCustom: true,
			foundInMaxmind: true,
			foundInIp2: false,
			fields: [
				{
					field: "country",
					status: "mismatch",
					customValue: undefined,
					maxmindValue: undefined,
				},
			],
		};
		const report = buildReport([result], "a.db", "b.mmdb");
		const csv = formatDisagreementsCsv(report);
		const lines = csv.split("\n");
		// cells 5 and 6 should be empty (geodb_value, maxmind_value)
		const cells = lines[1].split(",");
		expect(cells[5]).toBe("");
		expect(cells[6]).toBe("");
	});

	it("should include ai_verdict and ai_reason from fieldDisagreements", () => {
		const result: ComparisonResult = {
			ip: "1.2.3.4",
			version: 4,
			label: "with-ai",
			foundInCustom: true,
			foundInMaxmind: true,
			foundInIp2: true,
			customResult: {
				country: "US",
				region: "California",
				city: "Mountain View",
				postalCode: "",
				lat: 0,
				lng: 0,
				timezone: "",
				geonameId: 0,
			},
			maxmindResult: {
				country: "United States",
				region: "CA",
				city: "Mtn View",
				postalCode: "",
				lat: 0,
				lng: 0,
				timezone: "",
				geonameId: 0,
			},
			ip2Result: {
				country: "USA",
				region: "California",
				city: "Mountain View",
				postalCode: "",
				lat: 0,
				lng: 0,
				timezone: "",
				geonameId: 0,
			},
			fields: [
				{
					field: "country",
					status: "mismatch",
					customValue: "US",
					maxmindValue: "United States",
				},
			],
		};

		const report = buildReport([result], "a.db", "b.mmdb");
		// Mutate fieldDisagreements to attach AI verdicts on all three fields
		if (report.fieldDisagreements) {
			for (const r of report.fieldDisagreements.country) {
				r.aiVerdict = "similar";
				r.aiReason = "all variants of United States";
			}
			for (const r of report.fieldDisagreements.region) {
				r.aiVerdict = "similar";
				r.aiReason = "California abbreviation";
			}
			for (const r of report.fieldDisagreements.city) {
				r.aiVerdict = "similar";
				r.aiReason = "Mtn View == Mountain View";
			}
		}

		const csv = formatDisagreementsCsv(report);
		expect(csv).toContain("similar");
		expect(csv).toContain("all variants of United States");
	});

	it("should emit empty ai_verdict when fieldDisagreements is missing", () => {
		const result: ComparisonResult = {
			ip: "1.2.3.4",
			version: 4,
			label: "no-fd",
			foundInCustom: true,
			foundInMaxmind: true,
			foundInIp2: false,
			fields: [
				{
					field: "country",
					status: "mismatch",
					customValue: "US",
					maxmindValue: "CA",
				},
			],
		};
		const report = buildReport([result], "a.db", "b.mmdb");
		// Force fieldDisagreements to be undefined to exercise the early-return branch
		report.fieldDisagreements = undefined;
		const csv = formatDisagreementsCsv(report);
		const lines = csv.split("\n");
		const cells = lines[1].split(",");
		// ai_verdict (14th column, index 13) and ai_reason (15th, index 14) should be empty
		expect(cells[13]).toBe("");
		expect(cells[14]).toBe("");
	});
});

describe("buildReport with ground truth", () => {
	it("should include groundTruth field when provided", () => {
		const groundTruth = {
			totalSamples: 200,
			custom: {
				countryMatches: 199,
				countryTotal: 200,
				regionMatches: 178,
				regionTotal: 200,
				cityMatches: 142,
				cityTotal: 200,
			},
			maxmind: {
				countryMatches: 200,
				countryTotal: 200,
				regionMatches: 185,
				regionTotal: 200,
				cityMatches: 156,
				cityTotal: 200,
			},
			ip2: {
				countryMatches: 198,
				countryTotal: 200,
				regionMatches: 180,
				regionTotal: 200,
				cityMatches: 150,
				cityTotal: 200,
			},
		};
		const report = buildReport([], "a.db", "b.mmdb", groundTruth);
		expect(report.groundTruth).toBeDefined();
		expect(report.groundTruth?.totalSamples).toBe(200);
	});

	it("should leave groundTruth undefined when not provided", () => {
		const report = buildReport([], "a.db", "b.mmdb");
		expect(report.groundTruth).toBeUndefined();
	});
});

describe("formatReport with ground truth section", () => {
	it("should render the ground truth table when present", () => {
		const groundTruth = {
			totalSamples: 200,
			custom: {
				countryMatches: 199,
				countryTotal: 200,
				regionMatches: 178,
				regionTotal: 200,
				cityMatches: 142,
				cityTotal: 200,
			},
			maxmind: {
				countryMatches: 200,
				countryTotal: 200,
				regionMatches: 185,
				regionTotal: 200,
				cityMatches: 156,
				cityTotal: 200,
			},
			ip2: {
				countryMatches: 198,
				countryTotal: 200,
				regionMatches: 180,
				regionTotal: 200,
				cityMatches: 150,
				cityTotal: 200,
			},
		};
		const report = buildReport([], "a.db", "b.mmdb", groundTruth);
		const formatted = formatReport(report);

		expect(formatted).toContain("Ground Truth Accuracy");
		expect(formatted).toContain("200 curated IPs");
		expect(formatted).toContain("geo-db");
		expect(formatted).toContain("MaxMind");
		expect(formatted).toContain("IP2");
		expect(formatted).toContain("199/200");
		expect(formatted).toContain("99.5%");
		// IP2 row
		expect(formatted).toContain("198/200");
	});

	it("should render n/a when a ground-truth field has no samples", () => {
		const groundTruth = {
			totalSamples: 50,
			custom: {
				countryMatches: 50,
				countryTotal: 50,
				regionMatches: 0,
				regionTotal: 0,
				cityMatches: 0,
				cityTotal: 0,
			},
			maxmind: {
				countryMatches: 50,
				countryTotal: 50,
				regionMatches: 0,
				regionTotal: 0,
				cityMatches: 0,
				cityTotal: 0,
			},
			ip2: {
				countryMatches: 50,
				countryTotal: 50,
				regionMatches: 0,
				regionTotal: 0,
				cityMatches: 0,
				cityTotal: 0,
			},
		};
		const report = buildReport([], "a.db", "b.mmdb", groundTruth);
		const formatted = formatReport(report);

		expect(formatted).toContain("n/a");
	});

	it("should not render the ground truth section when undefined", () => {
		const report = buildReport([], "a.db", "b.mmdb");
		const formatted = formatReport(report);
		expect(formatted).not.toContain("Ground Truth Accuracy");
	});

	it("should render AI-adjusted ground truth cells when cityAiMatches is set", () => {
		const groundTruth = {
			totalSamples: 100,
			custom: {
				countryMatches: 95,
				countryTotal: 100,
				regionMatches: 90,
				regionTotal: 100,
				cityMatches: 60,
				cityTotal: 100,
				cityAiMatches: 15,
			},
			maxmind: {
				countryMatches: 100,
				countryTotal: 100,
				regionMatches: 95,
				regionTotal: 100,
				cityMatches: 70,
				cityTotal: 100,
				cityAiMatches: 10,
			},
			ip2: {
				countryMatches: 98,
				countryTotal: 100,
				regionMatches: 92,
				regionTotal: 100,
				cityMatches: 65,
				cityTotal: 100,
				cityAiMatches: 5,
			},
		};
		const report = buildReport([], "a.db", "b.mmdb", groundTruth);
		const formatted = formatReport(report);

		expect(formatted).toContain("raw → AI-adjusted");
		// geo-db: 60→75/100
		expect(formatted).toContain("60→75/100");
		// MaxMind: 70→80/100
		expect(formatted).toContain("70→80/100");
		// IP2: 65→70/100
		expect(formatted).toContain("65→70/100");
	});

	it("should render city AI adjustments table when cityAiAdjustments is present", () => {
		const groundTruth = {
			totalSamples: 100,
			custom: {
				countryMatches: 95,
				countryTotal: 100,
				regionMatches: 90,
				regionTotal: 100,
				cityMatches: 60,
				cityTotal: 100,
				cityAiMatches: 3,
				cityAiAdjustments: [
					{
						candidate: "Köln",
						truth: "Cologne",
						reason: "Köln is the German name for Cologne",
					},
					{
						candidate: "Manhattan",
						truth: "New York",
						reason: "Manhattan is a borough of New York City",
					},
					{
						candidate: "Mountain View",
						truth: "Mountain View, CA",
						reason: "Same city with state suffix",
					},
				],
			},
			maxmind: {
				countryMatches: 100,
				countryTotal: 100,
				regionMatches: 95,
				regionTotal: 100,
				cityMatches: 70,
				cityTotal: 100,
				cityAiMatches: 0,
			},
			ip2: {
				countryMatches: 98,
				countryTotal: 100,
				regionMatches: 92,
				regionTotal: 100,
				cityMatches: 65,
				cityTotal: 100,
				cityAiMatches: 0,
			},
		};
		const report = buildReport([], "a.db", "b.mmdb", groundTruth);
		const formatted = formatReport(report);

		expect(formatted).toContain("geo-db City AI Adjustments");
		expect(formatted).toContain("3 accepted by Gemini");
		expect(formatted).toContain("Original (geo-db → truth)");
		expect(formatted).toContain("AI Reason");
		expect(formatted).toContain("Köln → Cologne");
		expect(formatted).toContain("German name for Cologne");
		expect(formatted).toContain("Manhattan → New York");
		expect(formatted).toContain("Mountain View → Mountain View, CA");
	});

	it("should not render the adjustments table when cityAiAdjustments is empty", () => {
		const groundTruth = {
			totalSamples: 100,
			custom: {
				countryMatches: 95,
				countryTotal: 100,
				regionMatches: 90,
				regionTotal: 100,
				cityMatches: 60,
				cityTotal: 100,
				cityAiMatches: 0,
				cityAiAdjustments: [],
			},
			maxmind: {
				countryMatches: 100,
				countryTotal: 100,
				regionMatches: 95,
				regionTotal: 100,
				cityMatches: 70,
				cityTotal: 100,
			},
			ip2: {
				countryMatches: 98,
				countryTotal: 100,
				regionMatches: 92,
				regionTotal: 100,
				cityMatches: 65,
				cityTotal: 100,
			},
		};
		const report = buildReport([], "a.db", "b.mmdb", groundTruth);
		const formatted = formatReport(report);
		expect(formatted).not.toContain("geo-db City AI Adjustments");
	});

	it("should not show arrow when cityAiMatches is zero", () => {
		const groundTruth = {
			totalSamples: 100,
			custom: {
				countryMatches: 95,
				countryTotal: 100,
				regionMatches: 90,
				regionTotal: 100,
				cityMatches: 60,
				cityTotal: 100,
				cityAiMatches: 0,
			},
			maxmind: {
				countryMatches: 100,
				countryTotal: 100,
				regionMatches: 95,
				regionTotal: 100,
				cityMatches: 70,
				cityTotal: 100,
				cityAiMatches: 0,
			},
			ip2: {
				countryMatches: 98,
				countryTotal: 100,
				regionMatches: 92,
				regionTotal: 100,
				cityMatches: 65,
				cityTotal: 100,
				cityAiMatches: 0,
			},
		};
		const report = buildReport([], "a.db", "b.mmdb", groundTruth);
		const formatted = formatReport(report);

		// hasAi is true (the field is defined), but no cell shows the arrow
		expect(formatted).toContain("raw → AI-adjusted");
		expect(formatted).not.toContain("→75/");
		expect(formatted).toContain("60/100");
	});
});
