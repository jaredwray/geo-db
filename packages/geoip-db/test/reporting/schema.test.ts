import { expect, it } from "vitest";
import {
	publicDetailsSchema,
	publicQualitySchema,
} from "../../src/reporting/schema.js";
import { evaluateQuality } from "../../src/validate/quality/evaluate.js";
import { evaluation } from "../validate/quality/fixtures.js";

const report = () => structuredClone(evaluateQuality(evaluation()));
it("accepts the evaluator's aggregate output including zero-eligible metrics", () => {
	const value = report();
	expect(publicQualitySchema.parse(value)).toEqual(value);
	const metric = value.segments[0].current.metrics.city;
	Object.assign(metric, {
		eligible: 0,
		found: 0,
		correct: 0,
		networks: 0,
		rate: null,
		interval95: null,
	});
	expect(publicQualitySchema.parse(value)).toEqual(value);
});

it("accepts fully accounted exclusions and a report without any baseline", () => {
	const options = evaluation();
	const value = evaluateQuality({
		...options,
		inputs: { ...options.inputs, baselineSha256: null },
		baselineLookup: undefined,
	});
	value.selection.supplied += 3;
	value.selection.excluded = { "build-observation": 1, "build-network": 2 };
	expect(publicQualitySchema.parse(value)).toEqual(value);
});

it.each([
	"missing-exclusions",
	"excess-exclusions",
	"baseline-without-digest",
	"digest-without-baseline",
	"duplicate-family",
	"duplicate-country",
	"duplicate-network",
	"distance-count",
	"interval-with-zero-networks",
	"interval-with-one-network",
	"missing-interval",
])("rejects inconsistent aggregate %s", (kind) => {
	const value = report();
	const current = value.segments[0].current;
	if (kind === "missing-exclusions") value.selection.supplied++;
	if (kind === "excess-exclusions") value.selection.excluded.unapproved = 1;
	if (kind === "baseline-without-digest") value.inputs.baselineSha256 = null;
	if (kind === "digest-without-baseline") value.segments[0].baseline = null;
	if (kind.startsWith("duplicate-")) {
		const segment = value.segments.find(
			(row) => row.scope.kind === kind.slice("duplicate-".length),
		);
		if (!segment) throw new Error("fixture segment missing");
		value.segments.push(structuredClone(segment));
	}
	if (kind === "distance-count")
		current.distanceKm = { count: current.samples + 1, p50: 0, p90: 0, p95: 0 };
	if (kind === "interval-with-zero-networks") current.metrics.city.networks = 0;
	if (kind === "interval-with-one-network") current.metrics.city.networks = 1;
	if (kind === "missing-interval") current.metrics.city.interval95 = null;
	expect(publicQualitySchema.safeParse(value).success).toBe(false);
});

const details = () => ({
	quality: report(),
	statistics: Object.fromEntries(
		["locations4", "locations6", "asns4", "asns6"].map((table) => [
			table,
			{
				rows: 10,
				addresses: "100000000000000000000",
				unknown: { country: { rows: 10, addresses: "100000000000000000000" } },
			},
		]),
	),
	baselineStatistics: null,
	churn: null,
	baselineReleaseId: null,
});

it("accepts unknown-field subsets equal to table totals with exact large address counts", () => {
	const value = details();
	expect(publicDetailsSchema.parse(value)).toEqual(value);
});

it.each(["rows", "addresses", "invalid-decimal"])(
	"rejects unknown-field %s outside the table totals",
	(kind) => {
		const value = details();
		const unknown = value.statistics.locations6.unknown.country;
		if (kind === "rows") unknown.rows++;
		if (kind === "addresses") unknown.addresses = "100000000000000000001";
		if (kind === "invalid-decimal") unknown.addresses = "not-a-number";
		expect(publicDetailsSchema.safeParse(value).success).toBe(false);
	},
);
it.each([
	"correct",
	"found",
	"networks",
	"rate",
	"interval",
	"sample-networks",
	"sample-eligible",
	"metric-networks",
	"distance",
	"selection",
	"verdict",
	"private",
])("rejects malformed aggregate %s", (kind) => {
	const value = report(),
		current = value.segments[0].current,
		metric = current.metrics.city;
	if (kind === "correct") metric.correct = metric.found + 1;
	if (kind === "found") metric.found = metric.eligible + 1;
	if (kind === "networks") metric.networks = metric.eligible + 1;
	if (kind === "rate") metric.rate = 0.123;
	if (kind === "interval") metric.interval95 = { lower: 0.9, upper: 0.1 };
	if (kind === "sample-networks") current.networks = current.samples + 1;
	if (kind === "sample-eligible") {
		current.samples = 0;
		current.networks = 0;
	}
	if (kind === "metric-networks") current.networks = 0;
	if (kind === "distance")
		current.distanceKm = { count: 1, p50: 5, p90: 1, p95: 0 };
	if (kind === "selection")
		value.selection.selected = value.selection.supplied + 1;
	if (kind === "verdict") value.verdict = "fail";
	if (kind === "private") Object.assign(metric, { rawIp: "192.0.2.1" });
	expect(publicQualitySchema.safeParse(value).success).toBe(false);
});
