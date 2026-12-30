import { describe, expect, it } from "vitest";
import benchmark from "../fixtures/quality-benchmark.json";
import policy from "../fixtures/quality-policy.json";
import {
	benchmarkObservationSchema,
	benchmarkSchema,
	qualityPolicySchema,
} from "../src/index";

describe("private benchmark and quality policy contracts", () => {
	it("accepts the explicitly synthetic fixtures", () => {
		expect(benchmarkSchema.parse(benchmark)).toEqual(benchmark);
		expect(qualityPolicySchema.parse(policy)).toEqual(policy);
	});
	it("supports pending review and explicit null labels", () => {
		const row = structuredClone(benchmark.observations[0]);
		const pending = { state: "pending", reviewerId: null, reviewedAt: null };
		expect(
			benchmarkSchema.safeParse({
				...benchmark,
				observations: [
					{
						...row,
						review: pending,
						expected: {
							...row.expected,
							region: null,
							city: null,
							coordinates: null,
						},
					},
				],
			}).success,
		).toBe(true);
		expect(
			qualityPolicySchema.safeParse({
				...policy,
				review: pending,
				calibrationSha256: null,
				segments: policy.segments.map((row) => ({
					...row,
					minimumRates: {},
					maximumDrops: {},
				})),
			}).success,
		).toBe(true);
	});
	it.each([
		{ ip: "not-an-ip" },
		{ networkAsn: 0 },
		{ networkAsn: 4294967296 },
		{ networkType: "invented" },
		{ origin: "ai-opinion" },
		{ permittedUse: "unspecified" },
		{ evidenceSha256: "unhashed" },
		{ expiresAt: "2026-08-31T00:00:00Z" },
		{
			review: {
				state: "approved",
				reviewerId: null,
				reviewedAt: "2026-09-02T00:00:00Z",
			},
		},
		{ review: { state: "rejected", reviewerId: "reviewer", reviewedAt: null } },
		{
			review: {
				state: "approved",
				reviewerId: "reviewer",
				reviewedAt: "2026-08-31T00:00:00Z",
			},
		},
		{
			expected: {
				country: "US",
				city: null,
				region: null,
				coordinates: { lat: 91, lng: 0, uncertaintyKm: 1 },
			},
		},
	])("rejects invalid or unauditable observation %#", (patch) => {
		expect(
			benchmarkObservationSchema.safeParse({
				...benchmark.observations[0],
				...patch,
			}).success,
		).toBe(false);
	});
	it("rejects duplicate identities and snapshots that predate their contents", () => {
		expect(
			benchmarkSchema.safeParse({
				...benchmark,
				observations: [...benchmark.observations, benchmark.observations[0]],
			}).success,
		).toBe(false);
		expect(
			benchmarkSchema.safeParse({
				...benchmark,
				createdAt: "2026-08-31T00:00:00Z",
			}).success,
		).toBe(false);
		expect(
			benchmarkSchema.safeParse({
				...benchmark,
				createdAt: "2026-09-01T12:00:00Z",
			}).success,
		).toBe(false);
	});
	it.each([
		{ calibrationSha256: null },
		{ segments: [...policy.segments, policy.segments[0]] },
		{
			segments: policy.segments.map((row) => ({
				...row,
				scope: { kind: "country", value: "US" },
			})),
		},
		{ segments: policy.segments.map((row) => ({ ...row, minSamples: 1 })) },
		{
			segments: policy.segments.map((row) => ({
				...row,
				minimumRates: { lookup: 0.9 },
				maximumDrops: {},
			})),
		},
		{
			segments: policy.segments.map((row) => ({
				...row,
				minimumRates: { country: 0.9 },
				maximumDrops: {},
			})),
		},
		{
			segments: policy.segments.map((row) => ({
				...row,
				maximumDrops: { region: 0.1 },
			})),
		},
		{ bootstrapReplicates: 0 },
		{ accuracyStatus: undefined },
		{ accuracyStatus: "not-measured" },
		{ maxSamplesPerNetwork: 0 },
	])("rejects invalid or uncalibrated policy %#", (patch) => {
		expect(qualityPolicySchema.safeParse({ ...policy, ...patch }).success).toBe(
			false,
		);
	});
	it("approves a policy that does not measure accuracy without accuracy floors", () => {
		expect(
			qualityPolicySchema.safeParse({
				...policy,
				accuracyStatus: "not-measured",
				calibrationSha256: null,
				segments: policy.segments.map((row) => ({
					...row,
					minimumRates: {},
					maximumDrops: {},
				})),
			}).success,
		).toBe(true);
	});
	it("supports explicit country and network requirements", () => {
		const segments = [
			...policy.segments,
			...[
				{ kind: "country", value: "US" },
				{ kind: "network", value: "mobile" },
			].map((scope) => ({ ...policy.segments[0], scope })),
		];
		expect(qualityPolicySchema.safeParse({ ...policy, segments }).success).toBe(
			true,
		);
	});
});
