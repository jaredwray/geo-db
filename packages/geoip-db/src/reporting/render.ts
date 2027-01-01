import type { IndexedRelease } from "@geo-db/contracts";
import {
	escapeHtml,
	renderQualityContent,
} from "../validate/quality/render.js";
import type { PublicReport } from "./read.js";

export const accuracyNotMeasured =
	"We did not measure location accuracy for this release.";
export const accuracyMeasured =
	"We tested this release against known locations.";

export const releaseDate = (timestamp: string) =>
	`${new Date(timestamp).toLocaleDateString("en-US", { timeZone: "UTC", year: "numeric", month: "short", day: "numeric" })} UTC`;

export const reportStyle = `:root{color-scheme:light dark;--bg:light-dark(#fff,#000);--raised:light-dark(#fafafa,#0a0a0a);--ink:light-dark(#0a0a0a,#ededed);--line:light-dark(#e6e6e6,#242424);--strong:light-dark(#c4c4c4,#4a4a4a);--muted:light-dark(#5c5c5c,#a1a1a1);--accent:light-dark(#0062d6,#52a8ff);--sans:Geist,system-ui,sans-serif;--mono:"Geist Mono",ui-monospace,monospace}
*{box-sizing:border-box}
body{margin:0;font:16px/1.6 var(--sans);background:var(--bg);color:var(--ink);-webkit-font-smoothing:antialiased}
header{position:sticky;top:0;z-index:2;display:flex;justify-content:space-between;align-items:center;gap:24px;min-height:64px;padding:0 max(16px,calc((100% - 1200px)/2));border-bottom:1px solid var(--line);background:color-mix(in srgb,var(--bg) 82%,transparent);backdrop-filter:saturate(180%) blur(14px)}
header a{font-weight:600;letter-spacing:-.035em;text-decoration:none}
nav{display:flex;flex-wrap:wrap;gap:6px 20px;margin-left:auto}nav a{font-size:.875rem;font-weight:400;letter-spacing:0;color:var(--muted)}nav a:hover{color:var(--ink)}
details{border-top:1px solid var(--line);padding-block:16px}
summary{cursor:pointer;font-weight:600}
details section{margin-top:20px;padding-block:24px}
summary:focus-visible{outline:2px solid var(--accent)}
#accuracy{scroll-margin-top:110px;padding-top:32px}
main{width:min(100% - 32px,1200px);margin:auto;padding:72px 0 0;border-inline:1px solid var(--line)}
main>*{margin:0;padding-inline:32px}
a{color:inherit;text-underline-offset:4px;text-decoration-color:var(--strong)}a:hover{text-decoration-color:currentColor}
a:focus-visible,section:focus-visible{outline:2px solid var(--accent);outline-offset:-2px;border-radius:4px}
h1,h2,h3,strong{font-weight:600}h1{padding-block:16px 24px;font-size:clamp(2.1rem,5vw,3.75rem);line-height:1.04;letter-spacing:-.045em;overflow-wrap:anywhere}
h2{margin:0 0 16px;font-size:1.55rem;line-height:1.2;letter-spacing:-.035em}h3{margin:28px 0 12px;font-size:1.05rem;letter-spacing:-.02em}
.eyebrow,dt,caption,thead th{font:500 .78rem/1.5 var(--mono);color:var(--muted)}caption{text-align:left;padding-bottom:12px}
main>p:not(.eyebrow,.notice){max-width:900px;padding-bottom:24px;color:var(--muted)}main>.lede{font-size:1.15rem;padding-bottom:16px}
.notice{margin-top:16px;padding-block:18px;border-top:1px solid var(--line);background:var(--raised);font-size:.95rem;color:var(--muted)}.notice strong{color:var(--ink)}
section{position:relative;padding-block:48px;border-top:1px solid var(--line);overflow:auto}section>p{max-width:820px;color:var(--muted)}
section+p{border-top:1px solid var(--line);padding-top:24px}
table{width:100%;border-collapse:collapse;font-size:.9rem}th,td{text-align:left;vertical-align:top;padding:14px 20px 14px 0;border-bottom:1px solid var(--line)}tbody th{font-weight:500}tbody tr{transition:background .2s}tbody tr:hover{background:var(--raised)}
small,td p{color:var(--muted)}td p{margin:8px 0}
code,pre,dd{font-family:var(--mono);overflow-wrap:anywhere;white-space:pre-wrap}dd{margin:4px 0 20px;font-size:.85rem}
pre{margin:16px 0;padding:20px;border:1px solid var(--line);border-radius:12px;background:var(--raised);font-size:.8rem;line-height:1.7}
.hash{max-width:30rem;display:block;font-size:.75rem;color:var(--muted)}
footer{padding:32px max(16px,calc((100% - 1200px)/2));border-top:1px solid var(--line);font-size:.86rem;color:var(--muted)}
.skip{position:absolute;left:-9999px}.skip:focus{left:16px;top:8px;background:var(--bg);border:1px solid var(--strong);border-radius:8px;padding:10px 14px;z-index:3}
@media(max-width:780px){header{position:static;flex-wrap:wrap;gap:8px;padding-block:12px}nav{order:1;width:100%;justify-content:space-between;gap:6px 12px}nav a{font-size:.8rem}main{width:100%;border-inline:0}main>*{padding-inline:16px}}
@media(max-width:640px){main{padding-top:40px}th,td{padding:10px 10px 10px 0}.hash{max-width:13rem}}
@media(prefers-reduced-motion:no-preference){@view-transition{navigation:auto}}
@media print{:root{color-scheme:light;--bg:#fff;--raised:#fff;--ink:#000;--line:#777;--strong:#777;--muted:#333;--accent:#003e8a}header{position:static}header nav,.skip{display:none}section{break-inside:avoid}}
`;

/** The theme control of a site and the path of its script. The page has no script without it. */
export interface PageTheme {
	control: string;
	script: string;
}

function page(
	title: string,
	content: string,
	prefix: string,
	theme?: PageTheme,
) {
	const home = theme ? `${prefix}../` : "https://geo-db.org/";
	return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="description" content="Download City, ASN and SQLite files. See the sources, checksums and accuracy status for each release."><meta http-equiv="Content-Security-Policy" content="default-src 'none'; ${theme ? "script-src 'self' https://static.cloudflareinsights.com; connect-src 'self'; " : ""}style-src 'self'; font-src 'self'; base-uri 'none'; form-action 'none'"><title>${escapeHtml(title)} · geo-db.org</title>${theme ? `<script src="${escapeHtml(theme.script)}"></script>` : ""}<link rel="stylesheet" href="${prefix}report.css"></head><body><a class="skip" href="#content">Skip to content</a><header><a href="${home}">geo-db.org</a><nav aria-label="Main navigation"><a href="${home}#downloads">Downloads</a><a href="${home}docs/getting-started/">Guides</a><a href="${home}docs/methodology/">How we check the data</a><a href="https://net.info" aria-label="Look up an IP on net.info">Look up an IP <span aria-hidden="true">↗</span></a></nav>${theme?.control ?? ""}</header><main id="content">${content.replaceAll("<section>", '<section tabindex="0">')}</main><footer><p>An IP address can give you a location estimate. It cannot identify a home.</p><p>Sponsored by <a href="https://hyphen.ai">Hyphen AI</a>. Source credits and license notices accompany each release.</p></footer></body></html>\n`;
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
const gigabyte = 1_000_000_000;
/** The units are decimal: 1 MB is 1,000,000 bytes and 1 GB is 1,000 MB. */
export const fileSize = (bytes: number) => {
	const [value, unit] =
		bytes < gigabyte
			? [bytes / 1_000_000, "megabyte"]
			: [bytes / gigabyte, "gigabyte"];
	return value.toLocaleString("en-US", {
		style: "unit",
		unit,
		maximumSignificantDigits: 3,
	});
};
const datasets = {
	locations4: "IPv4 locations",
	locations6: "IPv6 locations",
	asns4: "IPv4 networks",
	asns6: "IPv6 networks",
};

export function renderReleasePage(
	report: PublicReport,
	origin: string,
	theme?: PageTheme,
) {
	const { manifest, details, buildMetrics } = report;
	const url = (key: string) => escapeHtml(new URL(key, origin).href);
	const downloads = Object.entries(manifest.artifacts)
		.map(
			([name, artifact]) =>
				`<tr><th scope="row"><a href="${url(artifact.objectKey)}">${labels[name as keyof typeof labels]}</a></th><td>${fileSize(artifact.bytes)}</td><td><code class="hash">${escapeHtml(artifact.sha256)}</code></td></tr>`,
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
				`<tr><th scope="row">${datasets[name as keyof typeof datasets]}</th><td>${totals.rows.toLocaleString("en-US")}</td><td><code>${escapeHtml(totals.addresses)}</code></td></tr>`,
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
	const accuracy = isMeasured(report)
		? `<strong>${accuracyMeasured}</strong> <a href="#accuracy">See the results and their limits</a>.`
		: `<strong>${accuracyNotMeasured}</strong> We don’t know how often the locations are correct.`;
	const comparison =
		details.baselineReleaseId === null
			? "We did not compare this release with an earlier release."
			: `We compared coverage with release ${escapeHtml(details.baselineReleaseId)}.`;
	const changes = {
		current: details.statistics,
		baselineReleaseId: details.baselineReleaseId,
		baseline: details.baselineStatistics,
		rangeChurn: details.churn,
	};
	return page(
		`Release ${manifest.releaseId}`,
		`<p class="eyebrow"><a href="../../index.html">All releases</a></p>
<h1>Release ${escapeHtml(manifest.releaseId)}</h1>
<p class="lede"><strong>Checks passed.</strong> We checked the sources, file formats and file integrity.</p>
<p class="notice">${accuracy} ${comparison}</p>
<section><h2>Downloads</h2><p>Compare the SHA-256 checksum of each file with the value below.</p>
<table><caption>Files in this release</caption><thead><tr><th>File</th><th>Size</th><th>SHA-256</th></tr></thead><tbody>${downloads}</tbody></table>
<p><a href="${url(`releases/${manifest.releaseId}/manifest.json`)}">Release manifest</a> · <a href="${url(manifest.notices.objectKey)}">License notices</a> · <a href="report.json">Download report (JSON)</a></p>
<p>Decompress the SQLite file before you open it. Use City for location estimates. The network’s registration country can differ from its location.</p></section>
<section><h2>Coverage</h2><p>These counts show how many IP addresses have a record. They do not tell you how often the location is correct.</p>
<table><thead><tr><th>Dataset</th><th>Ranges</th><th>Addresses</th></tr></thead><tbody>${statistics}</tbody></table>
<details><summary>${details.baselineReleaseId === null ? "Missing values" : "Missing values and changes since the previous release"}</summary><pre>${escapeHtml(JSON.stringify(changes, null, 2))}</pre></details></section>
<section><h2>Sources &amp; licenses</h2><table><thead><tr><th>Source</th><th>Edition</th><th>License and changes</th></tr></thead><tbody>${sources}</tbody></table></section>
<section><h2>Technical details</h2>
<details><summary>Release checks</summary><table><thead><tr><th>Check</th><th>Result</th><th>Requirement</th></tr></thead><tbody>${checks}</tbody></table></details>
<details><summary>Build details</summary>
<dl><dt>Build request</dt><dd>${escapeHtml(manifest.order.createdAt)}</dd><dt>Checked on</dt><dd>${escapeHtml(report.report.createdAt)}</dd>
<dt>Manifest SHA-256</dt><dd>${escapeHtml(report.pin.manifestSha256)}</dd><dt>Build commit</dt><dd>${escapeHtml(manifest.build.commit)}</dd><dt>Lockfile SHA-256</dt><dd>${escapeHtml(manifest.build.lockfileSha256)}</dd><dt>Configuration SHA-256</dt><dd>${escapeHtml(manifest.build.configSha256)}</dd><dt>Formats</dt><dd>SQLite ${escapeHtml(manifest.build.sqliteSchemaVersion)} · MMDB ${escapeHtml(manifest.build.mmdbSchemaVersion)} · exporter ${escapeHtml(manifest.build.exporterVersion)}</dd></dl>
<pre>${escapeHtml(JSON.stringify(buildMetrics, null, 2))}</pre></details></section>
<div id="accuracy">${quality}</div>`,
		"../../",
		theme,
	);
}

/** Only the live index identifies the current release. */
export function renderReportIndex(
	releases: ArchivedRelease[],
	featuredReleaseId: string | null,
	archive = "This page shows selected releases. New releases won’t appear here automatically.",
	theme?: PageTheme,
	label: "Current" | "Selected" = "Selected",
) {
	const rows = releases
		.map(
			(release) =>
				`<tr><th scope="row"><a href="${escapeHtml(reportPath(release))}index.html">${escapeHtml(release.releaseId)}</a>${release.releaseId === featuredReleaseId ? ` · ${label}` : ""}</th><td>${releaseDate(release.assessedAt)}</td><td>Passed</td><td>${release.accuracyStatus === "measured" ? "Measured" : "Not measured"}</td></tr>`,
		)
		.join("");
	const guide = theme
		? "../docs/methodology/"
		: "https://geo-db.org/docs/methodology/";
	return page(
		"All releases",
		`<h1>All releases</h1>${
			releases.length === 0
				? "<p>No releases yet.</p>"
				: `<p class="lede">Choose a release to download its files, check its sources or see what we tested.</p>
<p>${escapeHtml(archive)}</p>
<section><table><caption>Database releases</caption><thead><tr><th>Release</th><th>Checked on</th><th>File checks</th><th>Location accuracy</th></tr></thead><tbody>${rows}</tbody></table></section>`
		}
<p><a href="${guide}">How we check the data</a> · <a href="index.json">Release reports (JSON)</a></p>`,
		"",
		theme,
	);
}
