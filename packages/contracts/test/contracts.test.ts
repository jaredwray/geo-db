import { describe, expect, it } from "vitest";
import override from "../fixtures/approved-override.json";
import completeRelease from "../fixtures/complete-release.json";
import confirmation from "../fixtures/confirmation.json";
import correction from "../fixtures/correction.json";
import failedReport from "../fixtures/failed-report.json";
import ipv6Asn from "../fixtures/ipv6-asn.json";
import ipv6Location from "../fixtures/ipv6-location.json";
import missingLocation from "../fixtures/missing-location.json";
import observation from "../fixtures/observation.json";
import candidate from "../fixtures/partial-candidate.json";
import passingReport from "../fixtures/passing-report.json";
import decision from "../fixtures/reviewed-correction.json";
import {
	artifactSchema,
	asnRecordSchema,
	candidateManifestSchema,
	contributionSchema,
	correctionOverrideSchema,
	locationRecordSchema,
	observationSchema,
	rangeSchema,
	releaseBundleSchema,
	releaseManifestSchema,
	reviewDecisionSchema,
	reviewJudgmentSchema,
	verificationReportSchema,
} from "../src/index";

it.each([
	[releaseManifestSchema, completeRelease],
	[candidateManifestSchema, candidate],
	[verificationReportSchema, failedReport],
	[verificationReportSchema, passingReport],
	[locationRecordSchema, ipv6Location],
	[locationRecordSchema, missingLocation],
	[asnRecordSchema, ipv6Asn],
	[observationSchema, observation],
	[contributionSchema, confirmation],
	[contributionSchema, correction],
	[reviewDecisionSchema, decision],
	[correctionOverrideSchema, override],
])("validates versioned synthetic fixture %#", (schema, fixture) => {
	expect(schema.parse(fixture)).toEqual(fixture);
});

describe("release contracts", () => {
	it("accepts partial candidates but never as published downloads", () => {
		expect(releaseManifestSchema.safeParse(candidate).success).toBe(false);
		expect(
			releaseManifestSchema.safeParse({ ...candidate, state: "published" })
				.success,
		).toBe(false);
	});
	it.each(["blocked", "reference_only"])(
		"rejects %s sources in a public release",
		(publication) => {
			expect(
				releaseManifestSchema.safeParse({
					...completeRelease,
					sources: [{ ...completeRelease.sources[0], publication }],
				}).success,
			).toBe(false);
		},
	);
	it("rejects duplicated source IDs and artifact keys from another release", () => {
		expect(
			releaseManifestSchema.safeParse({
				...completeRelease,
				sources: [...completeRelease.sources, ...completeRelease.sources],
			}).success,
		).toBe(false);
		expect(
			releaseManifestSchema.safeParse({
				...completeRelease,
				notices: {
					...completeRelease.notices,
					objectKey: "releases/other/NOTICE.txt",
				},
			}).success,
		).toBe(false);
	});
	it("requires the schema version and rejects unknown fields", () => {
		expect(
			releaseManifestSchema.safeParse({
				...completeRelease,
				schemaVersion: "2",
			}).success,
		).toBe(false);
		expect(
			releaseManifestSchema.safeParse({
				...completeRelease,
				secret: "never public",
			}).success,
		).toBe(false);
	});
	it.each([
		{ sha256: "bad" },
		{ bytes: -1 },
		{ bytes: Number.MAX_SAFE_INTEGER + 1 },
		{ generation: 9007199254740992 },
		{ generation: "0" },
		{ url: "http://example.invalid/file" },
		{ objectKey: "releases/../file" },
	])("rejects malformed artifact metadata %#", (patch) => {
		expect(
			artifactSchema.safeParse({ ...completeRelease.notices, ...patch })
				.success,
		).toBe(false);
	});
});

describe("verification report contracts", () => {
	it("rejects a false passing verdict and impossible counters", () => {
		expect(
			verificationReportSchema.safeParse({ ...failedReport, verdict: "pass" })
				.success,
		).toBe(false);
		expect(
			verificationReportSchema.safeParse({
				...passingReport,
				coverage: { eligible: 100, found: 101 },
			}).success,
		).toBe(false);
		expect(
			verificationReportSchema.safeParse({
				...passingReport,
				accuracy: {
					...passingReport.accuracy,
					city: { eligible: 100, correct: 101 },
				},
			}).success,
		).toBe(false);
		expect(
			verificationReportSchema.safeParse({
				...passingReport,
				accuracy: {
					...passingReport.accuracy,
					city: { eligible: 101, correct: 1 },
				},
			}).success,
		).toBe(false);
	});
	it("cannot pass empty samples", () => {
		const emptyMetric = { eligible: 0, correct: 0 };
		expect(
			verificationReportSchema.safeParse({
				...passingReport,
				coverage: { eligible: 0, found: 0 },
				accuracy: {
					country: emptyMetric,
					region: emptyMetric,
					city: emptyMetric,
				},
			}).success,
		).toBe(false);
	});
	it("requires incomplete verdicts for incomplete checks or absent required checks", () => {
		const check = { ...passingReport.checks[0], status: "incomplete" };
		expect(
			verificationReportSchema.safeParse({
				...passingReport,
				verdict: "incomplete",
				checks: [check],
			}).success,
		).toBe(true);
		expect(
			verificationReportSchema.safeParse({ ...passingReport, checks: [check] })
				.success,
		).toBe(false);
		const optional = { ...check, required: false };
		expect(
			verificationReportSchema.safeParse({
				...passingReport,
				verdict: "incomplete",
				checks: [optional],
			}).success,
		).toBe(true);
		expect(
			verificationReportSchema.safeParse({
				...passingReport,
				checks: [optional],
			}).success,
		).toBe(false);
	});
	it("optional failed diagnostics do not change passing required checks", () => {
		expect(
			verificationReportSchema.safeParse({
				...passingReport,
				checks: [
					...passingReport.checks,
					{
						id: "optional",
						required: false,
						status: "fail",
						reason: "Diagnostic only",
					},
				],
			}).success,
		).toBe(true);
	});
});

describe("release bundle identities", () => {
	it("binds a passing report to the release", () => {
		expect(
			releaseBundleSchema.safeParse({
				manifest: completeRelease,
				report: passingReport,
			}).success,
		).toBe(true);
	});
	it.each([
		failedReport,
		{ ...passingReport, releaseId: "another-release" },
		{ ...passingReport, policyVersion: "another-policy" },
		{ ...passingReport, benchmarkSha256: "f".repeat(64) },
	])("rejects a mismatched or failed report %#", (report) => {
		expect(
			releaseBundleSchema.safeParse({ manifest: completeRelease, report })
				.success,
		).toBe(false);
	});
});

describe("canonical contracts", () => {
	it("keeps zero coordinates distinct from missing data", () => {
		expect(
			locationRecordSchema.parse(ipv6Location).location.coordinates,
		).toEqual({ lat: 0, lng: 0 });
		expect(
			locationRecordSchema.parse(missingLocation).location.coordinates,
		).toBeNull();
	});
	it("keeps ASN and location boundaries and country meanings independent", () => {
		expect(asnRecordSchema.parse(ipv6Asn).range).not.toEqual(
			locationRecordSchema.parse(ipv6Location).range,
		);
		expect(ipv6Asn.registrationCountryCode).toBe("GB");
		expect(ipv6Location.location.countryCode).toBe("US");
	});
	it("requires provenance for each populated field", () => {
		expect(
			locationRecordSchema.safeParse({ ...ipv6Location, provenance: {} })
				.success,
		).toBe(false);
	});
	it.each([
		{ family: 4, start: "c00002ff", end: "c0000200" },
		{
			family: 6,
			start: "ffffffffffffffffffffffffffffffff",
			end: "00000000000000000000000000000000",
		},
		{ family: 6, start: "2001:db8::", end: "2001:db8::ff" },
	])("rejects reversed or noncanonical ranges %#", (range) => {
		expect(rangeSchema.safeParse(range).success).toBe(false);
	});
	it("does not round adjacent IPv6 endpoints", () => {
		const range = {
			family: 6,
			start: "fffffffffffffffffffffffffffffffe",
			end: "ffffffffffffffffffffffffffffffff",
		};
		expect(rangeSchema.parse(range)).toEqual(range);
	});
	it("rejects unsupported coordinates, codes, and extra fields", () => {
		for (const patch of [
			{ coordinates: { lat: 91, lng: 0 } },
			{ countryCode: "United States" },
			{ timezone: "" },
		]) {
			expect(
				locationRecordSchema.safeParse({
					...ipv6Location,
					location: { ...ipv6Location.location, ...patch },
				}).success,
			).toBe(false);
		}
	});
});

describe("private contribution contracts", () => {
	it("accepts coordinates only with granted permission", () => {
		const browserLocation = { lat: 37, lng: -122, accuracyMeters: 20 };
		expect(
			observationSchema.safeParse({
				...observation,
				browserLocation,
				permission: "granted",
			}).success,
		).toBe(true);
		expect(
			observationSchema.safeParse({ ...observation, browserLocation }).success,
		).toBe(false);
	});
	it("enforces expiry chronologically including fractional seconds", () => {
		expect(
			observationSchema.safeParse({
				...observation,
				deleteAfter: observation.observedAt,
			}).success,
		).toBe(false);
		expect(
			observationSchema.safeParse({
				...observation,
				deleteAfter: "2026-09-08T00:00:00.500Z",
			}).success,
		).toBe(true);
		expect(
			correctionOverrideSchema.safeParse({
				...override,
				expiresAt: override.validFrom,
			}).success,
		).toBe(false);
	});
	it("does not let confirmations carry a proposed correction", () => {
		expect(
			contributionSchema.safeParse({
				...confirmation,
				proposed: correction.proposed,
			}).success,
		).toBe(false);
	});
	it("requires distinct model providers and valid evidence references", () => {
		expect(
			reviewDecisionSchema.safeParse({
				...decision,
				judgments: [decision.judgments[0], decision.judgments[0]],
			}).success,
		).toBe(false);
		expect(
			reviewDecisionSchema.safeParse({
				...decision,
				judgments: [{ ...decision.judgments[0], evidenceIds: ["invented"] }],
			}).success,
		).toBe(false);
		expect(
			reviewDecisionSchema.safeParse({ ...decision, judgments: [] }).success,
		).toBe(true);
	});
	it("validates one archived judgment on its own", () => {
		const [judgment] = decision.judgments;
		expect(reviewJudgmentSchema.parse(judgment)).toEqual(judgment);
		for (const change of [
			{ provider: "gemini" },
			{ outcome: "similar" },
			{ usage: { ...judgment.usage, costUsd: -1 } },
			{ inputSha256: "not-a-digest" },
			{ placeId: "geonames-1" },
			{ reviewedAt: "yesterday" },
			{ reviewedAt: undefined },
		])
			expect(
				reviewJudgmentSchema.safeParse({ ...judgment, ...change }).success,
			).toBe(false);
	});
	it("requires a judgment that names a relationship to cite evidence", () => {
		const [judgment] = decision.judgments;
		for (const outcome of ["same_place", "same_metro", "different_place"]) {
			expect(
				reviewJudgmentSchema.safeParse({ ...judgment, outcome }).success,
			).toBe(true);
			expect(
				reviewJudgmentSchema.safeParse({
					...judgment,
					outcome,
					evidenceIds: [],
				}).success,
			).toBe(false);
		}
		for (const outcome of [
			"insufficient_evidence",
			"timeout",
			"invalid_output",
		])
			expect(
				reviewJudgmentSchema.safeParse({
					...judgment,
					outcome,
					evidenceIds: [],
				}).success,
			).toBe(true);
	});
});
