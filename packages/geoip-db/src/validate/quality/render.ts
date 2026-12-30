import type { Metric, PublicQualityResult, Statistics } from "./types.js";

export const escapeHtml = (value: string) =>
	value
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;")
		.replaceAll('"', "&quot;")
		.replaceAll("'", "&#39;");
/** Each public page shows this text for a release without an accuracy measurement. */
export const accuracyNotMeasured =
	"We did not measure how often the locations in this release are correct. The release passed the source, format, and integrity checks. These checks do not show that a location is correct.";
const percent = (value: number | null) =>
	value === null ? "—" : `${(value * 100).toFixed(2)}%`;
function metric(value: Metric): string {
	const interval =
		value.interval95 === null
			? "Insufficient networks for interval"
			: `95% interval ${percent(value.interval95.lower)}–${percent(value.interval95.upper)}`;
	return `<strong>${percent(value.rate)}</strong><br>${value.correct} / ${value.eligible} correct · ${value.found} with a prediction<br><small>${interval}</small>`;
}
function distance(value: Statistics["distanceKm"]): string {
	return value === null
		? "No paired coordinates"
		: `${value.count} paired coordinates; median ${value.p50.toFixed(1)} km, p90 ${value.p90.toFixed(1)} km, p95 ${value.p95.toFixed(1)} km`;
}

/** Public HTML content. Never interpolate raw observations, IPs, labels, or evidence links. */
export function renderQualityContent(report: PublicQualityResult): string {
	let content: string;
	if (report.kind === "benchmark-quality-error") {
		content = `<h1>Quality evaluation failed</h1><p>${escapeHtml(report.reason)}</p>`;
	} else {
		const segments = report.segments
			.map((segment) => {
				const current = segment.current;
				const rows = Object.entries(current.metrics)
					.map(
						([key, value]) =>
							`<tr><th scope="row">${escapeHtml(key)}</th><td>${metric(value)}</td><td>${segment.baseline === null ? "No baseline" : metric(segment.baseline.metrics[key as keyof typeof current.metrics])}</td></tr>`,
					)
					.join("");
				return `<section><h2>${escapeHtml(segment.scope.kind)}: ${escapeHtml(segment.scope.value)}</h2><p>${segment.required ? `Required segment: ${escapeHtml(segment.status)}` : "Descriptive segment; no quality floor has been approved for this segment."} · ${current.samples} observations across ${current.networks} ASNs</p><table><thead><tr><th>Metric</th><th>Candidate</th><th>Baseline on the same sample</th></tr></thead><tbody>${rows}</tbody></table><p>${distance(current.distanceKm)}</p></section>`;
			})
			.join("");
		const checks = report.checks
			.map(
				(check) =>
					`<tr><th scope="row">${escapeHtml(check.id)}</th><td>${escapeHtml(check.status)}${check.required ? "" : " (optional)"}</td><td>${escapeHtml(check.reason)}</td></tr>`,
			)
			.join("");
		const checksTable = `<section><h2>Checks</h2><table><thead><tr><th>Check</th><th>Result</th><th>Requirement</th></tr></thead><tbody>${checks}</tbody></table></section>`;
		const digests = `<section><h2>Frozen input digests</h2><dl>${Object.entries(
			report.inputs,
		)
			.map(
				([key, value]) =>
					`<dt>${escapeHtml(key)}</dt><dd>${value === null ? "No baseline" : escapeHtml(value)}</dd>`,
			)
			.join("")}</dl></section>`;
		// A segment table without a sample can look like a result. Do not show one.
		if (report.accuracyStatus === "not-measured")
			return `<h1>Accuracy not measured</h1><p class="notice">${accuracyNotMeasured}</p>${checksTable}${digests}`;
		const excluded = Object.entries(report.selection.excluded)
			.map(([reason, total]) => `<li>${escapeHtml(reason)}: ${total}</li>`)
			.join("");
		const limits = report.methodology.limitations
			.map((value) => `<li>${escapeHtml(value)}</li>`)
			.join("");
		content = `<p class="eyebrow">geo-db.org · Quality report</p><h1>Benchmark quality: ${escapeHtml(report.verdict)}</h1><p>Release <strong>${escapeHtml(report.releaseId)}</strong> · assessed ${escapeHtml(report.assessedAt)}</p><p>${report.selection.selected} of ${report.selection.supplied} observations selected. Benchmark ${escapeHtml(report.benchmarkVersion)} · policy ${escapeHtml(report.policyVersion)}.</p><p class="notice">This evaluates a canonical database against a reviewed benchmark. It is one part of release validation. A passing benchmark does not establish artifact integrity or authorize publication.</p><section><h2>Selection and limitations</h2><p>${escapeHtml(report.methodology.selection)}</p><ul>${limits}</ul><p>Results describe this sample. They do not establish population-wide accuracy. Small or underrepresented groups remain unvalidated. ASNs are the clustering unit; correlated observations and selection bias can remain across ASNs.</p><p>${escapeHtml(report.methodology.confidence)} (${report.methodology.replicates} replicates). ${escapeHtml(report.methodology.distance)}. Missing predictions remain in eligible denominators; distance percentiles use only paired coordinates.</p><h3>Excluded observations</h3>${excluded ? `<ul>${excluded}</ul>` : "<p>None.</p>"}</section>${checksTable}${segments}${digests}`;
	}
	return content;
}

export function renderQualityReport(report: PublicQualityResult): string {
	return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"><title>geo-db.org quality report</title><style>body{font:16px/1.55 system-ui,sans-serif;color:#182537;background:#f5f7fa;margin:0}main{max-width:1120px;margin:auto;padding:36px 24px}h1{font-size:2rem;line-height:1.2}h2{margin-top:0}.eyebrow{font-weight:700;color:#205da2}section,.notice{background:white;border:1px solid #d9e0e9;border-radius:8px;padding:24px;margin:24px 0;overflow:auto}table{border-collapse:collapse;width:100%;font-size:.9rem}th,td{text-align:left;vertical-align:top;padding:12px;border-bottom:1px solid #e2e8ef}small{color:#435870}dd{margin:0 0 12px;overflow-wrap:anywhere;font-family:monospace}dt{font-weight:600}@media print{body{background:white}main{padding:0}section{break-inside:avoid}}</style></head><body><main>${renderQualityContent(report)}</main></body></html>\n`;
}
