import { escapeHtml, renderQualityReport } from "../quality/render.js";
import type { ValidationDetails, ValidationResult } from "./types.js";

export function renderReleaseValidation(
	result: ValidationResult,
	details: ValidationDetails | null,
): string {
	const quality = details?.quality ?? {
		schemaVersion: "1" as const,
		kind: "benchmark-quality-error" as const,
		verdict: "fail" as const,
		reason:
			"Quality evaluation could not be completed; consult the private job diagnostics." as const,
	};
	const checks =
		"checks" in result
			? `<p>Release ${escapeHtml(result.releaseId)} · assessed ${escapeHtml(result.createdAt)}</p><table><thead><tr><th>Check</th><th>Result</th><th>Requirement</th></tr></thead><tbody>${result.checks.map((check) => `<tr><th>${escapeHtml(check.id)}</th><td>${escapeHtml(check.status)}</td><td>${escapeHtml(check.reason)}</td></tr>`).join("")}</tbody></table>`
			: `<p>${escapeHtml(result.reason)}</p>`;
	const statistics =
		details === null
			? ""
			: `<section><h2>Whole-database statistics and changes</h2><p>Address counts are exact decimal integers. Unknown counts include both ranges and addresses. Churn compares coalesced ranges, preserving gaps and value changes. Resource measurements come from the trusted build observer; validation timings describe this assessment.</p><pre>${escapeHtml(JSON.stringify({ current: details.statistics, baseline: details.baselineStatistics, rangeChurn: details.churn, buildResources: details.buildMetrics, baselineResources: details.baselineBuildMetrics, verification: details.verification }, null, 2))}</pre></section>`;
	return renderQualityReport(quality)
		.replace(
			"<title>geo-db.org quality report</title>",
			"<title>geo-db.org release validation</title>",
		)
		.replace(
			"<main>",
			`<main><h1>Release validation: ${escapeHtml(result.verdict)}</h1><section>${checks}</section>${statistics}`,
		);
}
