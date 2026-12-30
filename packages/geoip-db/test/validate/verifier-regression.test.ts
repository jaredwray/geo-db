import { describe, expect, it } from "vitest";
import {
	compareAgainstTruth,
	compareRecords,
	type LookupResult,
} from "../../src/validate/compare";
import {
	buildReport,
	determineVerdict,
	formatReport,
	validationChecks,
} from "../../src/validate/report";

const record: LookupResult = {
	country: "US",
	region: "Virginia",
	city: "Ashburn",
	postalCode: "20149",
	lat: 39.04,
	lng: -77.49,
	timezone: "America/New_York",
	geonameId: 4744870,
};

function samples(found: number) {
	return Array.from({ length: 100 }, (_, index) =>
		compareRecords(
			index < found ? record : undefined,
			record,
			undefined,
			`192.0.2.${index}`,
			4,
			"synthetic regression",
		),
	);
}

describe("missing-result verifier regression", () => {
	it("rejects the reproduced 1-of-100 false pass and counts missing predictions", () => {
		const report = buildReport(samples(1), "candidate.db", "reference.mmdb");
		expect(report.coverage.foundInCustom).toBe(1);
		for (const field of ["country", "city", "lat/lng"]) {
			expect(report.fieldStats[field]).toMatchObject({
				total: 100,
				matches: 1,
				maxmindOnly: 99,
				rate: 0.01,
			});
		}
		expect(report.verdict).toBe("NEEDS_REVIEW");
		expect(
			validationChecks(report.fieldStats, report.coverage).every(
				(check) => !check.passed,
			),
		).toBe(true);
		const text = formatReport(report);
		expect(text).toContain("FAIL: Complete paired lookup coverage");
		expect(text).toContain("FAIL: country");
		expect(text).toContain("FAIL: city");
		expect(text).toContain("FAIL: lat/lng");
		expect(text).toContain("Verdict: NEEDS_REVIEW");
	});

	it("requires complete lookups even when match-rate floors are met", () => {
		const report = buildReport(samples(99), "candidate", "reference");
		expect(report.fieldStats.country.rate).toBe(0.99);
		expect(report.verdict).toBe("NEEDS_REVIEW");
	});

	it("passes complete matching samples", () => {
		const report = buildReport(samples(100), "candidate", "reference");
		expect(report.verdict).toBe("PASS");
		expect(formatReport(report)).toContain(
			"PASS: Complete paired lookup coverage",
		);
	});

	it.each(
		[
			[],
			samples(0),
			[
				compareRecords(
					record,
					undefined,
					undefined,
					"::1",
					6,
					"missing reference",
				),
			],
		].map((results) => ({ results })),
	)("rejects empty or unavailable lookup sets %#", ({ results }) => {
		expect(buildReport(results, "candidate", "reference").verdict).toBe(
			"NEEDS_REVIEW",
		);
	});

	it("rejects absent field statistics despite complete lookup coverage", () => {
		const { coverage } = buildReport(samples(100), "candidate", "reference");
		expect(determineVerdict({}, coverage)).toBe("NEEDS_REVIEW");
	});

	it("keeps labeled missing predictions eligible for ground truth denominators", () => {
		expect(
			compareAgainstTruth(undefined, {
				country: "US",
				region: "Virginia",
				city: "Ashburn",
			}),
		).toEqual({
			country: false,
			region: false,
			city: false,
			hasCountry: true,
			hasRegion: true,
			hasCity: true,
		});
	});
});
