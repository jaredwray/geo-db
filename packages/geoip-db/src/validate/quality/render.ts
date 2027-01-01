import type { QualityMetric, QualitySegment } from "@geo-db/contracts";
import type {
	Metric,
	PublicQualityResult,
	SegmentResult,
	Statistics,
} from "./types.js";

export const escapeHtml = (value: string) =>
	value
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;")
		.replaceAll('"', "&quot;")
		.replaceAll("'", "&#39;");
const percent = (value: number, digits = 2) =>
	`${(value * 100).toFixed(digits)}%`;
const metricLabels: Record<QualityMetric, string> = {
	lookup: "Has a record",
	country: "Correct country",
	region: "Correct region name",
	city: "Correct city name",
	asn: "Correct network (ASN)",
	within25km: "Within 25 km",
	within50km: "Within 50 km",
	within100km: "Within 100 km",
};
const networkLabels: Partial<Record<string, string>> = {
	residential: "Home networks",
	mobile: "Mobile networks",
	institutional: "Offices and universities",
	hosting: "Data centers",
};
/** Home networks are first, because most readers have a question about them. */
const summaryOrder = [...Object.keys(networkLabels), "4", "6", "all"];
/** A scope that is not in the list comes last. */
const rank = (value: string) =>
	(summaryOrder.indexOf(value) + summaryOrder.length + 1) %
	(summaryOrder.length + 1);

function segmentLabel(scope: QualitySegment): string {
	switch (scope.kind) {
		case "all":
			return "All tested addresses";
		case "family":
			return `IPv${scope.value}`;
		case "network":
			return networkLabels[scope.value] ?? `Network type: ${scope.value}`;
		case "country":
			return `Country: ${scope.value}`;
	}
}

/** One address can change the rate of a small group by many points. */
const smallestGroup = 30;
const shortRate = (value: Metric) =>
	value.eligible === 0
		? "Not tested"
		: value.eligible < smallestGroup
			? "Too few to show"
			: percent(value.rate as number, 1);

function summaryTable(caption: string, segments: SegmentResult[]): string {
	const columns = ["country", "within50km", "within100km"] as const;
	const rows = segments
		.map(
			({ scope, current }) =>
				`<tr><th scope="row">${escapeHtml(segmentLabel(scope))}</th><td>${current.samples.toLocaleString("en-US")}</td><td>${current.networks.toLocaleString("en-US")}</td>${columns.map((key) => `<td>${shortRate(current.metrics[key])}</td>`).join("")}</tr>`,
		)
		.join("");
	return `<table><caption>${caption}</caption><thead><tr><th>Group</th><th>Addresses</th><th>Networks</th>${columns.map((key) => `<th>${metricLabels[key]}</th>`).join("")}</tr></thead><tbody>${rows}</tbody></table>`;
}

/** A country with too few addresses has no rate. Put its code in a list, not in the table. */
function countryResults(countries: SegmentResult[]): string {
	const isSmall = ({ current }: SegmentResult) =>
		current.samples < smallestGroup;
	const large = countries.filter((segment) => !isSmall(segment));
	const small = countries.filter(isSmall).map(({ scope }) => scope.value);
	const table =
		large.length === 0
			? ""
			: summaryTable(
					`Countries with ${smallestGroup} or more addresses`,
					large,
				);
	const list =
		small.length === 0
			? ""
			: `<h3>Countries with too few addresses</h3><p>We do not show a rate for fewer than ${smallestGroup} addresses.</p><p>${escapeHtml(small.join(", "))}</p>`;
	return `<details><summary>Results by country</summary>${table}${list}</details>`;
}

function metric(value: Metric): string {
	if (value.eligible === 0) return "Not tested";
	const interval =
		value.interval95 === null
			? "Insufficient networks for interval"
			: `95% interval ${percent(value.interval95.lower)}–${percent(value.interval95.upper)}`;
	return `<strong>${percent(value.rate as number)}</strong><br>${value.correct} / ${value.eligible} correct · ${value.found} with a prediction<br><small>${interval}</small>`;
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
		// A group without addresses has no result. A required group must always appear.
		const shown = report.segments
			.filter((segment) => segment.required || segment.current.samples > 0)
			.sort((a, b) => rank(a.scope.value) - rank(b.scope.value));
		const groups = shown.filter(({ scope }) => scope.kind !== "country");
		const countries = shown.filter(({ scope }) => scope.kind === "country");
		const segments = [...groups, ...countries.filter((row) => row.required)]
			.map((segment) => {
				const current = segment.current;
				const rows = Object.entries(current.metrics)
					.map(
						([key, value]) =>
							`<tr><th scope="row">${metricLabels[key as QualityMetric]}</th><td>${metric(value)}</td><td>${segment.baseline === null ? "No baseline" : metric(segment.baseline.metrics[key as QualityMetric])}</td></tr>`,
					)
					.join("");
				return `<section><h2>${escapeHtml(segmentLabel(segment.scope))}</h2><p>${segment.required ? `Required segment: ${escapeHtml(segment.status)}` : "Descriptive segment; no quality floor has been approved for this segment."} · ${current.samples} observations across ${current.networks} ASNs</p><table><thead><tr><th>Metric</th><th>This release</th><th>Earlier release, same addresses</th></tr></thead><tbody>${rows}</tbody></table><p>${distance(current.distanceKm)}</p></section>`;
			})
			.join("");
		const summary = `<section><h2>Results by group</h2><p>We compared this release with addresses that have a known location. A missing result counts as wrong. These groups do not represent all internet users.</p>${summaryTable("How often the database is right", groups)}${countryResults(countries)}</section>`;
		const checks = report.checks
			.map(
				(check) =>
					`<tr><th scope="row">${escapeHtml(check.id)}</th><td>${escapeHtml(check.status)}${check.required ? "" : " (optional)"}</td><td>${escapeHtml(check.reason)}</td></tr>`,
			)
			.join("");
		const checksTable = `<details><summary>Quality checks</summary><section><table><thead><tr><th>Check</th><th>Result</th><th>Requirement</th></tr></thead><tbody>${checks}</tbody></table></section></details>`;
		const digests = `<details><summary>Checksums for the files we tested</summary><dl>${Object.entries(
			report.inputs,
		)
			.map(
				([key, value]) =>
					`<dt>${escapeHtml(key)}</dt><dd>${value === null ? "No baseline" : escapeHtml(value)}</dd>`,
			)
			.join("")}</dl></details>`;
		// A segment table without a sample can look like a result. Do not show one.
		if (report.accuracyStatus === "not-measured")
			return `<h1>Accuracy not measured</h1><p class="notice">We did not measure how often the locations in this release are correct. Result of the other quality checks: ${escapeHtml(report.verdict)}.</p>${checksTable}${digests}`;
		const excluded = Object.entries(report.selection.excluded)
			.map(([reason, total]) => `<li>${escapeHtml(reason)}: ${total}</li>`)
			.join("");
		const limits = report.methodology.limitations
			.map((value) => `<li>${escapeHtml(value)}</li>`)
			.join("");
		content = `<p class="eyebrow">geo-db.org · Quality report</p><h1>Benchmark quality: ${escapeHtml(report.verdict)}</h1><p>Release <strong>${escapeHtml(report.releaseId)}</strong> · assessed ${escapeHtml(report.assessedAt)}</p><p>${report.selection.selected} of ${report.selection.supplied} observations selected. Benchmark ${escapeHtml(report.benchmarkVersion)} · policy ${escapeHtml(report.policyVersion)}.</p><p class="notice">This evaluates a canonical database against a reviewed benchmark. It is one part of release validation. A passing benchmark does not establish artifact integrity or authorize publication.</p>${summary}<section><h2>Selection and limitations</h2><p>${escapeHtml(report.methodology.selection)}</p><ul>${limits}</ul><p>Results describe this sample. They do not establish population-wide accuracy. Small or underrepresented groups remain unvalidated. ASNs are the clustering unit; correlated observations and selection bias can remain across ASNs.</p><p>${escapeHtml(report.methodology.confidence)} (${report.methodology.replicates} replicates). ${escapeHtml(report.methodology.distance)}. A missing result counts as a miss. We calculate distances only when both coordinates are available.</p><h3>Excluded observations</h3>${excluded ? `<ul>${excluded}</ul>` : "<p>None.</p>"}</section>${segments}${checksTable}${digests}`;
	}
	return content;
}

export function renderQualityReport(report: PublicQualityResult): string {
	return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"><title>geo-db.org quality report</title><style>body{font:16px/1.55 system-ui,sans-serif;color:#182537;background:#f5f7fa;margin:0}main{max-width:1120px;margin:auto;padding:36px 24px}h1{font-size:2rem;line-height:1.2}h2{margin-top:0}.eyebrow{font-weight:700;color:#205da2}section,.notice{background:white;border:1px solid #d9e0e9;border-radius:8px;padding:24px;margin:24px 0;overflow:auto}table{border-collapse:collapse;width:100%;font-size:.9rem}th,td{text-align:left;vertical-align:top;padding:12px;border-bottom:1px solid #e2e8ef}small{color:#435870}dd{margin:0 0 12px;overflow-wrap:anywhere;font-family:monospace}dt{font-weight:600}@media print{body{background:white}main{padding:0}section{break-inside:avoid}}</style></head><body><main>${renderQualityContent(report)}</main></body></html>\n`;
}
