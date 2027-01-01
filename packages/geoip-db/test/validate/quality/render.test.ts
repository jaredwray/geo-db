import { describe, expect, it } from "vitest";
import { evaluateQuality } from "../../../src/validate/quality/evaluate.js";
import { renderQualityReport } from "../../../src/validate/quality/render.js";
import type { Statistics } from "../../../src/validate/quality/types.js";
import { evaluation, unmeasured } from "./fixtures.js";

describe("public quality reports", () => {
	it("renders aggregate rates, clustered intervals, distances and checks without private rows", () => {
		const report = evaluateQuality(evaluation());
		const html = renderQualityReport(report);
		for (const fragment of [
			"Benchmark quality: pass",
			"95% interval",
			"median 0.0 km",
			"Required segment: pass",
			"Descriptive segment",
			"Insufficient networks",
			"<p>None.</p>",
			"Content-Security-Policy",
			'<html lang="en"',
			"does not establish artifact integrity",
		])
			expect(html).toContain(fragment);
		for (const secret of [
			"fixture-reviewer",
			"fixture-v4-a",
			"1.0.0.1",
			"34.05223",
			"Los Angeles",
			"<script",
			"https://",
		])
			expect(html).not.toContain(secret);
		expect(html).toContain("100.00%");
	});
	it("shows home networks first and does not show an unreliable or untested rate", () => {
		const report = evaluateQuality(evaluation());
		const metrics = (eligible: number, correct: number) => ({
			eligible,
			correct,
			found: eligible,
			networks: 2,
			rate: eligible === 0 ? null : correct / eligible,
			interval95: null,
		});
		const current = (samples: number): Statistics => ({
			samples,
			networks: 2,
			distanceKm: null,
			metrics: {
				...report.segments[0].current.metrics,
				country: metrics(samples, samples - 1),
				city: metrics(0, 0),
				within50km: metrics(0, 0),
			},
		});
		const segment = (
			scope: (typeof report.segments)[number]["scope"],
			samples: number,
			required = false,
		) => ({
			scope,
			required,
			status: "pass" as const,
			current: current(samples),
			baseline: null,
		});
		report.segments = [
			segment({ kind: "all", value: "all" }, 2000, true),
			segment({ kind: "family", value: "4" }, 1000, true),
			segment({ kind: "country", value: "DE" }, 30),
			segment({ kind: "country", value: "FR" }, 29),
			segment({ kind: "country", value: "VU" }, 1),
			segment({ kind: "country", value: "US" }, 40, true),
			segment({ kind: "network", value: "residential" }, 500, true),
			segment({ kind: "network", value: "hosting" }, 400),
			segment({ kind: "network", value: "unknown" }, 0),
			segment({ kind: "network", value: "vpn" }, 29),
		];
		const html = renderQualityReport(report);
		const row = (label: string) =>
			html
				.match(
					new RegExp(`<tr><th scope="row">${label}</th><td>(.*?)</td></tr>`),
				)?.[1]
				.split("</td><td>");
		expect(row("Home networks")).toEqual([
			"500",
			"2",
			"99.8%",
			"Not tested",
			expect.any(String),
		]);
		expect(row("All tested addresses")?.[0]).toBe("2,000");
		expect(row("Country: DE")?.[2]).toBe("96.7%");
		expect(row("Network type: vpn")?.[2]).toBe("Too few to show");
		// A country with too few addresses is in the list and not in the table.
		expect(row("Country: FR")).toBeUndefined();
		expect(row("Country: VU")).toBeUndefined();
		expect(html).toContain("<p>FR, VU</p>");
		// Only a required country has a full table.
		const headings = [...html.matchAll(/<section><h2>(.*?)<\/h2>/g)].map(
			([, heading]) => heading,
		);
		expect(html).toContain("No paired coordinates");
		expect(headings).toEqual([
			"Results by group",
			"Selection and limitations",
			"Home networks",
			"Data centers",
			"IPv4",
			"All tested addresses",
			"Network type: vpn",
			"Country: US",
		]);
		expect(html).toContain(
			'<th scope="row">Correct city name</th><td>Not tested</td>',
		);
	});
	it.each([
		{ samples: 29, table: false, list: true },
		{ samples: 30, table: true, list: false },
	])(
		"omits the empty part of the country results when each country has $samples addresses",
		({ samples, table, list }) => {
			const report = evaluateQuality(evaluation());
			for (const { scope, current } of report.segments)
				if (scope.kind === "country") current.samples = samples;
			const html = renderQualityReport(report);
			expect(html.includes("Countries with 30 or more addresses")).toBe(table);
			expect(html.includes("Countries with too few addresses")).toBe(list);
		},
	);
	it("shows missing baselines, exclusions and incomplete required segments", () => {
		const options = evaluation();
		options.policy.requireBaseline = false;
		options.benchmark.observations[0].permittedUse = "restricted";
		const html = renderQualityReport(
			evaluateQuality({
				...options,
				inputs: { ...options.inputs, baselineSha256: null },
				baselineLookup: undefined,
			}),
		);
		expect(html).toContain("No baseline");
		expect(html).toContain("incomplete (optional)");
		expect(html).toContain("restricted-use: 1");
		expect(html).toContain("Benchmark quality: incomplete");
	});
	it("does not say that release checks passed when it has no evidence of them", () => {
		const options = { ...evaluation(), ...unmeasured() };
		options.policy.review = {
			state: "rejected",
			reviewerId: "fixture-reviewer",
			reviewedAt: "2026-09-03T00:00:00Z",
		};
		const html = renderQualityReport(evaluateQuality(options));
		expect(html).toContain("<h1>Accuracy not measured</h1>");
		expect(html).toContain("Result of the other quality checks: fail.");
		expect(html).not.toContain("The release passed");
	});
	it("escapes every public text surface, including declared selection metadata", () => {
		const options = evaluation();
		const hostile = `<script data-x="'&">alert(1)</script>`;
		options.benchmark.selectionMethod = hostile;
		options.benchmark.limitations = [hostile];
		const report = evaluateQuality(options);
		report.releaseId = hostile;
		report.checks[0].reason = hostile;
		const html = renderQualityReport(report);
		expect(html).not.toContain(hostile);
		expect(html).toContain(
			"&lt;script data-x=&quot;&#39;&amp;&quot;&gt;alert(1)&lt;/script&gt;",
		);
	});
	it("renders a generic failure with no accidental partial success", () => {
		const html = renderQualityReport({
			schemaVersion: "1",
			kind: "benchmark-quality-error",
			verdict: "fail",
			reason:
				"Quality evaluation could not be completed; consult the private job diagnostics.",
		});
		expect(html).toContain("Quality evaluation failed");
		expect(html).not.toContain("Benchmark quality: pass");
	});
});
