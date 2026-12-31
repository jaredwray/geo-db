import { describe, expect, it } from "vitest";
import {
	evaluateQuality,
	verdict,
} from "../../../src/validate/quality/evaluate.js";
import { score, statistics } from "../../../src/validate/quality/statistics.js";
import {
	benchmark,
	evaluation,
	missing,
	prediction,
	unmeasured,
} from "./fixtures.js";

describe("independent benchmark scoring", () => {
	it("scores both families, countries, and network types with reproducible clustered intervals", () => {
		const options = evaluation();
		const report = evaluateQuality(options);
		expect(report.verdict).toBe("pass");
		expect(report.selection).toEqual({
			supplied: 4,
			selected: 4,
			excluded: {},
		});
		expect(report.segments[0].current.metrics.country).toEqual({
			eligible: 4,
			found: 4,
			correct: 4,
			networks: 4,
			rate: 1,
			interval95: { lower: 1, upper: 1 },
		});
		expect(report.segments[0].baseline).toEqual(report.segments[0].current);
		expect(
			report.segments.find(
				(row) => row.scope.kind === "country" && row.scope.value === "US",
			)?.current.samples,
		).toBe(2);
		expect(
			report.segments.find(
				(row) =>
					row.scope.kind === "network" && row.scope.value === "residential",
			)?.current.metrics.country.interval95,
		).toBeNull();
		expect(evaluateQuality(options)).toEqual(report);
		options.benchmark.observations.reverse();
		expect(evaluateQuality(options)).toEqual(report);
	});
	it("fails the 1-of-100 regression without removing missing predictions from denominators", () => {
		const options = evaluation();
		const template = options.benchmark.observations[0];
		options.benchmark.observations = Array.from({ length: 100 }, (_, i) => ({
			...structuredClone(template),
			id: `sample-${i}`,
			ip: i < 50 ? `11.0.0.${i + 1}` : `2001:4860::${(i + 1).toString(16)}`,
			networkAsn: i + 1000,
		}));
		options.lookup = (ip) =>
			ip === "11.0.0.1"
				? prediction(options.benchmark.observations[0])
				: missing;
		const report = evaluateQuality(options);
		expect(report.verdict).toBe("fail");
		const metrics = report.segments[0].current.metrics;
		for (const key of [
			"lookup",
			"country",
			"region",
			"city",
			"asn",
			"within25km",
			"within50km",
			"within100km",
		] as const) {
			expect(metrics[key]).toMatchObject({
				eligible: 100,
				found: 1,
				correct: 1,
				rate: 0.01,
				networks: 100,
			});
		}
		expect(
			report.checks
				.filter((check) => check.id.endsWith("regression"))
				.some((check) => check.status === "fail"),
		).toBe(true);
	});
	it("keeps a found empty location distinct from a miss, and preserves independent ASN coverage", () => {
		const options = evaluation();
		options.lookup = (ip) => ({
			...missing,
			found: true,
			asn:
				options.benchmark.observations.find((row) => row.ip === ip)
					?.networkAsn ?? null,
		});
		const report = evaluateQuality(options);
		expect(report.verdict).toBe("fail");
		expect(report.segments[0].current.metrics.lookup.correct).toBe(4);
		expect(report.segments[0].current.metrics.country).toMatchObject({
			eligible: 4,
			found: 0,
			correct: 0,
		});
		expect(report.segments[0].current.metrics.asn.correct).toBe(4);
		expect(report.segments[0].current.distanceKm).toBeNull();
	});
	it("reports absent labels as unvalidated rather than perfect accuracy", () => {
		const options = evaluation();
		for (const row of options.benchmark.observations)
			Object.assign(row.expected, {
				region: null,
				city: null,
				coordinates: null,
			});
		const report = evaluateQuality(options);
		expect(report.verdict).toBe("incomplete");
		expect(report.segments[0].current.metrics.city).toMatchObject({
			eligible: 0,
			rate: null,
			interval95: null,
		});
		expect(
			report.checks.find((check) => check.id === "all-all-city")?.status,
		).toBe("incomplete");
	});
	it("separates synthetic fixtures and unapproved policies from real-world evidence", () => {
		const options = evaluation();
		options.benchmark.kind = "synthetic";
		expect(evaluateQuality(options).verdict).toBe("incomplete");
		options.benchmark.kind = "independent";
		options.policy.review = {
			state: "pending",
			reviewedAt: null,
			reviewerId: null,
		};
		options.policy.calibrationSha256 = null;
		for (const rule of options.policy.segments) {
			rule.minimumRates = {};
			rule.maximumDrops = {};
		}
		expect(evaluateQuality(options).verdict).toBe("incomplete");
		options.policy.review = {
			state: "rejected",
			reviewedAt: "2026-09-03T00:00:00Z",
			reviewerId: "reviewer",
		};
		expect(evaluateQuality(options).verdict).toBe("fail");
	});
	it("requires an approved policy to exist at assessment time", () => {
		const options = evaluation();
		options.policy.review.reviewedAt = "2026-09-21T00:00:00Z";
		expect(
			evaluateQuality(options).checks.find(
				(check) => check.id === "policy-time",
			)?.status,
		).toBe("fail");
	});
	it.each([
		[
			"unapproved",
			{ review: { state: "pending", reviewerId: null, reviewedAt: null } },
		],
		["not-independent", { origin: "provider-comparison" }],
		["restricted-use", { permittedUse: "restricted" }],
		["stale-evidence", { expiresAt: "2026-09-20T00:00:00Z" }],
		[
			"uncertain-location",
			{
				expected: {
					country: "US",
					region: null,
					city: null,
					coordinates: { lat: 0, lng: 0, uncertaintyKm: 11 },
				},
			},
		],
	] as const)(
		"excludes %s evidence and prevents a silent partial pass",
		(reason, patch) => {
			const options = evaluation();
			Object.assign(options.benchmark.observations[0], patch);
			const report = evaluateQuality(options);
			expect(report.selection.excluded[reason]).toBe(1);
			expect(
				report.checks.find((check) => check.id === "evidence-completeness")
					?.status,
			).toBe("incomplete");
			expect(report.verdict).toBe("incomplete");
		},
	);
	it("expires old observations even when their declared expiry is later", () => {
		const options = evaluation();
		options.policy.maxObservationAgeDays = 1;
		expect(evaluateQuality(options).selection.excluded).toEqual({
			"stale-evidence": 4,
		});
	});
	it.each([true, false])(
		"rejects future observations or reviews (%s)",
		(observationFuture) => {
			const options = evaluation();
			options.benchmark.createdAt = "2026-09-23T00:00:00Z";
			const row = options.benchmark.observations[0];
			if (observationFuture) row.observedAt = "2026-09-21T00:00:00Z";
			row.review.reviewedAt = "2026-09-22T00:00:00Z";
			const report = evaluateQuality(options);
			expect(report.selection.excluded["future-evidence"]).toBe(1);
			expect(report.verdict).toBe("fail");
		},
	);
	it("holds out entire training networks across families and time", () => {
		const options = evaluation();
		options.benchmark.observations[0].split = "build";
		options.benchmark.observations[2].networkAsn =
			options.benchmark.observations[0].networkAsn;
		options.benchmark.observations[1].observedAt = "2026-08-31T00:00:00Z";
		expect(evaluateQuality(options).selection).toEqual({
			supplied: 4,
			selected: 1,
			excluded: {
				"before-holdout": 1,
				"build-network": 1,
				"build-observation": 1,
			},
		});
	});
	it.each(["anycast", "vpn", "unknown"] as const)(
		"reports %s observations without claiming a unique endpoint location",
		(networkType) => {
			const options = evaluation();
			options.benchmark.observations[0].networkType = networkType;
			expect(
				evaluateQuality(options).selection.excluded["ambiguous-network"],
			).toBe(1);
		},
	);
	it("excludes non-global IPv4 and IPv6 observations", () => {
		const options = evaluation();
		options.benchmark.observations[0].ip = "10.0.0.1";
		options.benchmark.observations[2].ip = "fc00::1";
		expect(evaluateQuality(options).selection.excluded["non-global"]).toBe(2);
	});
	it("caps network dominance deterministically before reading predictions", () => {
		const options = evaluation();
		options.benchmark.observations.push({
			...structuredClone(options.benchmark.observations[0]),
			id: "another",
			ip: "1.0.0.2",
		});
		options.policy.maxSamplesPerNetwork = 1;
		const first = evaluateQuality(options);
		expect(first.selection).toEqual({
			supplied: 5,
			selected: 4,
			excluded: { "network-limit": 1 },
		});
		options.benchmark.observations.reverse();
		expect(evaluateQuality(options)).toEqual(first);
	});
	it.each(["1.0.0.1", "2001:4860:0:0:0:0:0:1"])(
		"rejects a duplicate canonical IP %s",
		(ip) => {
			const options = evaluation();
			options.benchmark.observations.push({
				...structuredClone(options.benchmark.observations[0]),
				id: "duplicate-ip",
				ip,
			});
			expect(() => evaluateQuality(options)).toThrow(
				"Duplicate canonical benchmark IP",
			);
		},
	);
	it("keeps required and optional baseline decisions explicit", () => {
		const options = {
			...evaluation(),
			inputs: { ...evaluation().inputs, baselineSha256: null },
			baselineLookup: undefined,
		};
		expect(evaluateQuality(options).verdict).toBe("incomplete");
		options.policy.requireBaseline = false;
		const report = evaluateQuality(options);
		expect(report.verdict).toBe("pass");
		expect(report.segments[0].baseline).toBeNull();
		expect(
			report.checks.find((check) => check.id === "baseline"),
		).toMatchObject({ required: false, status: "incomplete" });
	});
	it.each([
		[0, "pass"],
		[4, "fail"],
	])(
		"without an accuracy measurement, %i observations give the verdict %s",
		(supplied, expected) => {
			const options = { ...evaluation(), ...unmeasured() };
			if (supplied) options.benchmark = benchmark();
			const report = evaluateQuality(options);
			expect(report.accuracyStatus).toBe("not-measured");
			expect(report.selection.supplied).toBe(supplied);
			expect(report.verdict).toBe(expected);
			expect(report.segments.some((segment) => segment.required)).toBe(false);
		},
	);
	it("does not let an unreviewed policy skip the accuracy measurement", () => {
		const options = { ...evaluation(), ...unmeasured() };
		options.policy.review = {
			state: "pending",
			reviewerId: null,
			reviewedAt: null,
		};
		expect(evaluateQuality(options).verdict).toBe("incomplete");
	});
	it("points to the benchmark only if the previous release fails the same minimum", () => {
		const reason = (previousFails: boolean) => {
			const options = evaluation();
			const good = options.lookup;
			options.lookup = () => missing;
			options.baselineLookup = previousFails ? () => missing : good;
			const check = evaluateQuality(options).checks.find(
				(check) => check.id === "all-all-country",
			);
			expect(check?.status).toBe("fail");
			return check?.reason;
		};
		expect(reason(true)).toContain("Examine the benchmark first.");
		expect(reason(false)).not.toContain("Examine the benchmark first.");
	});
	it("fails regressions even when the absolute floor passes", () => {
		const options = evaluation();
		for (const rule of options.policy.segments) rule.minimumRates.country = 0.5;
		const good = options.lookup;
		options.lookup = (ip) => ({
			...good(ip),
			country: ip === "1.0.0.1" ? "CA" : good(ip).country,
		});
		const report = evaluateQuality(options);
		expect(
			report.checks.find((check) => check.id === "all-all-country")?.status,
		).toBe("pass");
		expect(
			report.checks.find((check) => check.id === "all-all-country-regression")
				?.status,
		).toBe("fail");
		expect(report.verdict).toBe("fail");
	});
	it("requires explicitly listed empty countries and network segments", () => {
		const options = evaluation();
		options.policy.segments.push({
			...structuredClone(options.policy.segments[0]),
			scope: { kind: "country", value: "FR" },
		});
		options.policy.segments.push({
			...structuredClone(options.policy.segments[0]),
			scope: { kind: "network", value: "mobile" },
		});
		expect(evaluateQuality(options).verdict).toBe("incomplete");
	});
	it("does not convert reader failures or malformed predictions into ordinary misses", () => {
		const options = evaluation();
		expect(() =>
			evaluateQuality({ ...options, baselineLookup: undefined }),
		).toThrow("Baseline reader and digest");
		expect(() =>
			evaluateQuality({
				...options,
				inputs: { ...options.inputs, baselineSha256: null },
			}),
		).toThrow("Baseline reader and digest");
		expect(() =>
			evaluateQuality({
				...options,
				lookup: () => {
					throw new Error("reader corrupt");
				},
			}),
		).toThrow("reader corrupt");
		expect(() =>
			evaluateQuality({
				...options,
				lookup: () => ({ ...missing, country: "US" }),
			}),
		).toThrow("missing location");
		expect(() =>
			evaluateQuality({
				...options,
				baselineLookup: () => ({
					...missing,
					coordinates: { lat: 91, lng: 0 },
				}),
			}),
		).toThrow();
	});
	it("keeps restricted observation details out of public segments", () => {
		const options = evaluation();
		options.benchmark.observations[0].permittedUse = "restricted";
		options.benchmark.observations[0].expected.country = "CZ";
		const serialized = JSON.stringify(evaluateQuality(options));
		for (const secret of [
			"fixture-reviewer",
			"fixture-v4-a",
			"1.0.0.1",
			"34.05223",
			'"CZ"',
		])
			expect(serialized).not.toContain(secret);
	});
	it("counts only required checks toward the verdict", () => {
		expect(verdict([])).toBe("incomplete");
		expect(
			verdict([
				{ id: "optional", required: false, status: "fail", reason: "optional" },
			]),
		).toBe("incomplete");
		expect(
			verdict([
				{ id: "required", required: true, status: "pass", reason: "ok" },
				{ id: "optional", required: false, status: "fail", reason: "optional" },
			]),
		).toBe("pass");
	});
});

describe("geographic and clustered statistics", () => {
	it("uses strict normalized names, preserves zeros, and incorporates location uncertainty", () => {
		const row = benchmark().observations[0];
		row.expected.city = "  Ｚｅｒｏ   Place ";
		row.expected.coordinates = { lat: 0, lng: 0, uncertaintyKm: 30 };
		const result = score(row, 4, { ...prediction(row), city: "zero place" });
		expect(result.marks.city.correct).toBe(true);
		expect(result.distance).toBe(0);
		expect(result.marks.within25km.correct).toBe(false);
		expect(result.marks.within50km.correct).toBe(true);
		expect(result.marks.within100km.correct).toBe(true);
	});
	it("reports paired distance percentiles and finite antipodal distances", () => {
		const a = benchmark().observations[0];
		const b = benchmark().observations[1];
		a.expected.coordinates = { lat: 45, lng: 20, uncertaintyKm: 0 };
		b.expected.coordinates = { lat: 0, lng: 0, uncertaintyKm: 0 };
		const rows = [
			score(a, 4, { ...prediction(a), coordinates: { lat: -45, lng: -160 } }),
			score(b, 4, prediction(b)),
		];
		const result = statistics(rows, "seed", 200);
		expect(result.distanceKm).toMatchObject({ count: 2, p50: 0 });
		expect(result.distanceKm?.p95).toBeCloseTo(20015.0868, 3);
		expect(result.metrics.within100km.interval95).toEqual({
			lower: 0,
			upper: 1,
		});
	});
	it("does not treat samples within one ASN as independent networks", () => {
		const row = benchmark().observations[0];
		const rows = Array.from({ length: 20 }, () =>
			score(row, 4, prediction(row)),
		);
		expect(statistics(rows, "seed", 200).metrics.country).toMatchObject({
			eligible: 20,
			networks: 1,
			interval95: null,
		});
	});
});
