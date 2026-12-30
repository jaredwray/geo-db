import {
	type BenchmarkObservation,
	benchmarkSchema,
	qualityPolicySchema,
} from "@geo-db/contracts";
import benchmarkFixture from "../../../../contracts/fixtures/quality-benchmark.json";
import policyFixture from "../../../../contracts/fixtures/quality-policy.json";
import type { Prediction } from "../../../src/validate/quality/types.js";

// Synthetic records simulate independently reviewed evidence only inside tests.
export const benchmark = () =>
	benchmarkSchema.parse({
		...structuredClone(benchmarkFixture),
		kind: "independent",
		observations: benchmarkFixture.observations.map((row) => ({
			...structuredClone(row),
			origin: "independent-observation",
		})),
	});
export const policy = () =>
	qualityPolicySchema.parse(structuredClone(policyFixture));
/** The policy and the benchmark of a release that does not measure accuracy. */
export const unmeasured = () => {
	const value = policy();
	return {
		policy: qualityPolicySchema.parse({
			...value,
			accuracyStatus: "not-measured",
			requireBaseline: false,
			calibrationSha256: null,
			segments: value.segments.map((row) => ({
				...row,
				minimumRates: {},
				maximumDrops: {},
			})),
		}),
		benchmark: { ...benchmark(), observations: [] },
	};
};
export const prediction = (row: BenchmarkObservation): Prediction => ({
	found: true,
	country: row.expected.country,
	region: row.expected.region,
	city: row.expected.city,
	asn: row.networkAsn,
	coordinates:
		row.expected.coordinates === null
			? null
			: {
					lat: row.expected.coordinates.lat,
					lng: row.expected.coordinates.lng,
				},
});
export const missing: Prediction = {
	found: false,
	country: null,
	region: null,
	city: null,
	asn: null,
	coordinates: null,
};
export const bindings = {
	candidateSha256: "1".repeat(64),
	benchmarkSha256: "2".repeat(64),
	policySha256: "3".repeat(64),
	baselineSha256: "4".repeat(64),
};
export const evaluation = () => {
	const data = benchmark();
	const lookup = (ip: string) =>
		prediction(
			data.observations.find((row) => row.ip === ip) as BenchmarkObservation,
		);
	return {
		benchmark: data,
		policy: policy(),
		releaseId: "test-export",
		assessedAt: "2026-09-20T00:00:00Z",
		inputs: bindings,
		lookup,
		baselineLookup: lookup,
	};
};
