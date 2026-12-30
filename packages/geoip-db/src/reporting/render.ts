import type { IndexedRelease } from "@geo-db/contracts";
import {
	escapeHtml,
	renderQualityContent,
} from "../validate/quality/render.js";
import type { PublicReport } from "./read.js";

/** Only a verified release can show this text. It is for a release without an accuracy measurement. */
export const accuracyNotMeasured =
	"We did not measure how often the locations in this release are correct. The release passed the source, format, and integrity checks. These checks do not show that a location is correct.";
export const reportStyle = `:root{color-scheme:light dark;--paper:#f4f6f3;--ink:#172e28;--card:#fff;--line:#d6ded8;--muted:#496157;--accent:#166047}*{box-sizing:border-box}body{margin:0;font:16px/1.6 system-ui,sans-serif;background:var(--paper);color:var(--ink)}header,main,footer{max-width:1120px;margin:auto;padding:24px}header{display:flex;justify-content:space-between;align-items:center;border-bottom:1px solid var(--line);gap:24px;flex-wrap:wrap}header a{font-weight:700}nav{display:flex;gap:24px;flex-wrap:wrap}a{color:var(--accent);text-underline-offset:4px}a:focus-visible,section:focus-visible{outline:3px solid var(--accent);outline-offset:5px}h1{font-size:clamp(2rem,5vw,3.5rem);line-height:1.15;letter-spacing:-.04em;overflow-wrap:anywhere}h2{font-size:1.4rem;line-height:1.3;margin-top:0}h3{font-size:1.05rem}.eyebrow,dt{font-size:.8rem;text-transform:uppercase;letter-spacing:.06em;font-weight:700}.lede{max-width:760px;font-size:1.15rem}.notice,section{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:24px;margin:24px 0;overflow:auto}table{width:100%;border-collapse:collapse;font-size:.9rem}th,td{text-align:left;vertical-align:top;padding:12px;border-bottom:1px solid var(--line)}small,footer{color:var(--muted)}code,pre,dd{font-family:ui-monospace,monospace;overflow-wrap:anywhere;white-space:pre-wrap}dd{margin:4px 0 20px;font-size:.85rem}pre{font-size:.8rem}.hash{max-width:28rem;display:block;font-size:.75rem}.skip{position:absolute;left:-9999px}.skip:focus{left:16px;top:8px;background:var(--card);padding:8px;z-index:2}@media(max-width:600px){header,main,footer{padding:16px}section,.notice{padding:16px}th,td{padding:8px}.hash{max-width:13rem}}@media(prefers-color-scheme:dark){:root{--paper:#10241e;--ink:#e3eee6;--card:#173028;--line:#355247;--muted:#bbccbf;--accent:#95dfb8}}@media print{:root{color-scheme:light;--paper:#fff;--ink:#000;--card:#fff;--line:#777;--muted:#333;--accent:#06452f}body{background:var(--paper);color:var(--ink)}header nav,.skip{display:none}section{break-inside:avoid}}\n`;

function page(title: string, content: string, prefix: string) {
	return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="description" content="Versioned geolocation downloads, source attribution and validation evidence."><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'self'; base-uri 'none'; form-action 'none'"><title>${escapeHtml(title)} · geo-db.org</title><link rel="stylesheet" href="${prefix}report.css"></head><body><a class="skip" href="#content">Skip to content</a><header><a href="${prefix}index.html">geo-db.org</a><nav aria-label="Related services"><a href="https://net.info">IP lookup</a></nav></header><main id="content">${content.replaceAll("<section>", '<section tabindex="0">')}</main><footer><p>IP geolocation is an estimate. Results describe the reviewed sample, not every address or household.</p><p>Sponsored by <a href="https://hyphen.ai">Hyphen AI</a>. Source credits and license notices accompany each release.</p></footer></body></html>\n`;
}

/** The fields that the archive shows. The public release list has the same fields. */
export type ArchivedRelease = Pick<
	IndexedRelease,
	"releaseId" | "manifestSha256" | "order" | "assessedAt" | "accuracyStatus"
>;
export const archivedRelease = (report: PublicReport): ArchivedRelease => ({
	...report.pin,
	order: report.manifest.order,
	assessedAt: report.report.createdAt,
	accuracyStatus: report.report.accuracyStatus,
});
export const reportPath = (pin: PublicReport["pin"]) =>
	`releases/${pin.releaseId}.${pin.manifestSha256}/`;
export const isMeasured = (report: PublicReport) =>
	report.report.accuracyStatus === "measured";
const labels = {
	cityMmdb: "City MMDB",
	asnMmdb: "ASN MMDB",
	sqliteGzip: "SQLite (gzip)",
};
export function renderReleasePage(report: PublicReport, origin: string) {
	const { manifest, details, buildMetrics } = report;
	const url = (key: string) => escapeHtml(new URL(key, origin).href);
	const downloads = Object.entries(manifest.artifacts)
		.map(
			([name, artifact]) =>
				`<tr><th scope="row"><a href="${url(artifact.objectKey)}">${labels[name as keyof typeof labels]}</a></th><td>${artifact.bytes.toLocaleString("en-US")} bytes</td><td><code class="hash">${escapeHtml(artifact.sha256)}</code></td></tr>`,
		)
		.join("");
	const sources = manifest.sources
		.map(
			(source) =>
				`<tr><th scope="row">${escapeHtml(source.id)}</th><td>${escapeHtml(source.edition)}<br><small>Retrieved ${escapeHtml(source.retrievedAt)}<br>Checked ${escapeHtml(source.checkedAt)}</small></td><td><a href="${escapeHtml(source.url)}">Source</a> · <a href="${escapeHtml(source.licenseUrl)}">${escapeHtml(source.licenseId)}</a><p>${escapeHtml(source.attribution)}</p><p>${escapeHtml(source.transformationNotice)}</p><code class="hash">${source.sha256}</code></td></tr>`,
		)
		.join("");
	const checks = report.report.checks
		.map(
			(check) =>
				`<tr><th scope="row">${escapeHtml(check.id)}</th><td>${escapeHtml(check.status)}${check.required ? "" : " (optional)"}</td><td>${escapeHtml(check.reason)}</td></tr>`,
		)
		.join("");
	const statistics = Object.entries(details.statistics)
		.map(
			([name, totals]) =>
				`<tr><th scope="row">${escapeHtml(name)}</th><td>${totals.rows.toLocaleString("en-US")}</td><td><code>${escapeHtml(totals.addresses)}</code></td></tr>`,
		)
		.join("");
	const quality = renderQualityContent(details.quality)
		.replace(
			"<h1>Benchmark quality: pass</h1>",
			"<h2>Independent benchmark results</h2>",
		)
		.replace(
			"<h1>Accuracy not measured</h1>",
			"<h2>Accuracy not measured</h2>",
		);
	const notice = isMeasured(report)
		? ""
		: `<p class="notice"><strong>Accuracy not measured.</strong> ${accuracyNotMeasured}</p>`;
	return page(
		`Release ${manifest.releaseId}`,
		`<p class="eyebrow"><a href="../../index.html">Release archive</a> / Verified release metadata</p><h1>${escapeHtml(manifest.releaseId)}</h1><p class="lede">City and ASN databases for IPv4 and IPv6, built from the same canonical SQLite release.</p><p>Build requested ${escapeHtml(manifest.order.createdAt)} · assessed ${escapeHtml(report.report.createdAt)}.</p>${notice}<section><h2>Downloads</h2><p>Verify each downloaded file against its SHA-256 below. These pages verify release metadata; they do not re-download the database files.</p><table><caption>Immutable release artifacts</caption><thead><tr><th>Format</th><th>Size</th><th>SHA-256</th></tr></thead><tbody>${downloads}</tbody></table><p><a href="${url(`releases/${manifest.releaseId}/manifest.json`)}">Release manifest</a> · <a href="${url(manifest.notices.objectKey)}">License notices</a> · <a href="report.json">Aggregate report JSON</a></p><p>Decompress the SQLite download before opening it. City and ASN coverage is independent; an ASN registration country is not a physical location.</p></section><section><h2>Release verification</h2><table><thead><tr><th>Check</th><th>Result</th><th>Requirement</th></tr></thead><tbody>${checks}</tbody></table></section><section><h2>Database coverage</h2><p>Address counts are exact decimal integers. Coverage is distinct from benchmark accuracy; intentional gaps remain.</p><table><thead><tr><th>Table / family</th><th>Ranges</th><th>Addresses</th></tr></thead><tbody>${statistics}</tbody></table><h3>Unknown fields and changes</h3><pre>${escapeHtml(JSON.stringify({ current: details.statistics, baselineReleaseId: details.baselineReleaseId, baseline: details.baselineStatistics, rangeChurn: details.churn }, null, 2))}</pre></section>${quality}<section><h2>Sources and attribution</h2><table><thead><tr><th>Source</th><th>Edition</th><th>License and transformation</th></tr></thead><tbody>${sources}</tbody></table></section><section><h2>Reproducibility and resources</h2><dl><dt>Manifest SHA-256</dt><dd>${escapeHtml(report.pin.manifestSha256)}</dd><dt>Build commit</dt><dd>${escapeHtml(manifest.build.commit)}</dd><dt>Lockfile SHA-256</dt><dd>${escapeHtml(manifest.build.lockfileSha256)}</dd><dt>Configuration SHA-256</dt><dd>${escapeHtml(manifest.build.configSha256)}</dd><dt>Formats</dt><dd>SQLite ${escapeHtml(manifest.build.sqliteSchemaVersion)}; MMDB ${escapeHtml(manifest.build.mmdbSchemaVersion)}; exporter ${escapeHtml(manifest.build.exporterVersion)}</dd></dl><pre>${escapeHtml(JSON.stringify(buildMetrics, null, 2))}</pre></section>`,
		"../../",
	);
}

/** `archive` says which releases the archive lists and how they were chosen. */
export function renderReportIndex(
	releases: ArchivedRelease[],
	featuredReleaseId: string | null,
	archive = "This is a curated snapshot of explicitly pinned releases, not a live latest-release feed.",
) {
	const rows = releases
		.map(
			(release) =>
				`<tr><th scope="row"><a href="${escapeHtml(reportPath(release))}index.html">${escapeHtml(release.releaseId)}</a>${release.releaseId === featuredReleaseId ? " · Featured" : ""}</th><td>${escapeHtml(release.order.createdAt)}</td><td>${escapeHtml(release.assessedAt)}</td><td>Passing release checks${release.accuracyStatus === "measured" ? "" : " · Accuracy not measured"}</td></tr>`,
		)
		.join("");
	return page(
		"Database releases",
		`<p class="eyebrow">Open geolocation data</p><h1>Know the data<br>behind the location.</h1><p class="lede">Versioned City MMDB, ASN MMDB and SQLite downloads, with source attribution and validation evidence for each release.</p>${releases.length === 0 ? "<section><h2>No published releases configured</h2><p>Verified downloads will appear here when release manifests are available. No sample database is advertised as production data.</p></section>" : `<section><h2>Release archive</h2><p>${escapeHtml(archive)} Keep a release ID and checksum when reproducing a result.</p><table><thead><tr><th>Release</th><th>Requested</th><th>Assessed</th><th>Validation</th></tr></thead><tbody>${rows}</tbody></table></section>`}<section><h2>Read the evidence</h2><p>Each report says if a benchmark measured the accuracy. A measured report includes missing predictions in eligible denominators, IPv4 and IPv6 breakdowns, country and network segments, confidence intervals, and comparisons against the same baseline sample. A high score does not establish population-wide accuracy.</p><p>Weekly builds retrieve current source files; some upstream editions change less frequently. Public releases require all source, artifact, and quality gates to pass.</p></section><p><a href="index.json">Machine-readable release index</a></p>`,
		"",
	);
}
