import type { IndexedRelease, ReleaseIndex } from "@geo-db/contracts";
import {
	type ArchivedRelease,
	accuracyNotMeasured,
	archivedRelease,
	escapeHtml,
	type PublicReport,
	reportPath,
} from "@geo-db/geoip-db/reporting";
import type { SiteConfig } from "./config.js";
import type { Selection } from "./releases.js";

// The generated partial is compiled by Handlebars; neutralize template delimiters too.
const text = (value: string) =>
	escapeHtml(value).replaceAll("{", "&#123;").replaceAll("}", "&#125;");
const labels = {
	cityMmdb: "City MMDB",
	asnMmdb: "ASN MMDB",
	sqliteGzip: "SQLite · gzip",
};
const descriptions = {
	cityMmdb:
		"Country, region and city estimates. Coordinates and place identity where supported.",
	asnMmdb:
		"Network ownership and autonomous system numbers, independent of location coverage.",
	sqliteGzip:
		"The canonical database. Explore ranges, source provenance and explicit unknown values.",
};

const ccBy = {
	license: "CC BY 4.0",
	licenseUrl: "https://creativecommons.org/licenses/by/4.0/",
};
const sources = [
	{
		role: "Locations",
		name: "DB-IP City Lite",
		url: "https://db-ip.com",
		credit: "IP Geolocation by DB-IP",
		thanks:
			"DB-IP shares the IP ranges and location estimates that each release starts from.",
		...ccBy,
	},
	{
		role: "Places",
		name: "GeoNames",
		url: "https://www.geonames.org/",
		credit: "Visit GeoNames",
		thanks:
			"The GeoNames community maintains the names and identities of places around the world.",
		...ccBy,
	},
	{
		role: "Networks",
		name: "IPtoASN",
		url: "https://iptoasn.com/",
		credit: "Visit IPtoASN",
		thanks:
			"Frank Denis maintains IPtoASN, which shows the network that announces each address.",
		license: "PDDL 1.0",
		licenseUrl: "https://opendatacommons.org/licenses/pddl/1-0/",
	},
];

function renderThanks(base: string) {
	const cards = sources
		.map(
			(source) =>
				`<article class="download-card"><p class="eyebrow">${source.role}</p><h3>${source.name}</h3><p>${source.thanks}</p><a class="text-link" href="${source.url}">${source.credit} <span aria-hidden="true">↗</span></a><p class="file-size">License: <a href="${source.licenseUrl}">${source.license}</a></p></article>`,
		)
		.join("");
	return `<section class="section" id="thanks"><div class="section-heading"><div><p class="eyebrow">With gratitude</p><h2>Thank you to the people behind the data.</h2></div><a class="text-link" href="${base}/docs/sources/">Sources and licenses <span aria-hidden="true">↗</span></a></div><div class="download-grid">${cards}</div><p class="fine-print">geo-db.org exists because these projects share their work. Please keep their credits when you use a release, and support them if you can.</p></section>`;
}

/** The release data that the build and the live release list both have. */
type ShownRelease = ArchivedRelease & {
	publishedAt: string | null;
	files: IndexedRelease["files"];
};

function renderEmpty(title: string, detail: string) {
	return `<div class="empty"><span class="status-dot" aria-hidden="true"></span><div><h3>${title}</h3><p>${detail}</p></div></div>`;
}

function renderRelease(
	base: string,
	release: ShownRelease,
	status: string,
	notice = "",
) {
	const cards = Object.entries(release.files)
		.map(
			([name, file]) =>
				`<article class="download-card"><p class="eyebrow">IPv4 + IPv6</p><h3>${labels[name as keyof typeof labels]}</h3><p>${descriptions[name as keyof typeof descriptions]}</p><a class="button" href="${text(file.url)}">Download ${labels[name as keyof typeof labels]} <span aria-hidden="true">↓</span></a><p class="file-size">${file.bytes.toLocaleString("en-US")} bytes</p><details><summary>SHA-256 checksum</summary><code>${text(file.sha256)}</code></details></article>`,
		)
		.join("");
	const accuracy =
		release.accuracyStatus === "measured"
			? ""
			: `<p class="notice"><strong>Accuracy not measured.</strong> ${accuracyNotMeasured}</p>`;
	return `<div class="release-summary"><div><p class="eyebrow">${status}</p><h3>${text(release.releaseId)}</h3></div><a class="text-link" href="${base}/reports/${reportPath(release)}index.html">Read this release’s evidence <span aria-hidden="true">↗</span></a></div>${notice}${accuracy}<div class="download-grid">${cards}</div><p class="release-time">Assessed ${text(release.assessedAt)}${release.publishedAt === null ? "" : ` · Published ${text(release.publishedAt)}`}.</p>`;
}

const finePrint = (value: string) => `<p class="fine-print">${value}</p>`;

/** The Worker replaces the text between these comments with the current release. */
const liveStart = "<!--live-release-->";
const liveEnd = "<!--/live-release-->";

export function replaceDownloads(page: string, downloads: string) {
	const start = page.indexOf(liveStart);
	const end = page.indexOf(liveEnd);
	if (start === -1 || end < start)
		throw new Error("The home page has no place for the current release");
	return `${page.slice(0, start)}${downloads}${page.slice(end + liveEnd.length)}`;
}

export function renderLiveDownloads(index: ReleaseIndex, origin: string) {
	const current = index.releases.find(
		(release) => release.releaseId === index.currentReleaseId,
	) as IndexedRelease;
	return `${renderRelease("", current, "Latest verified release")}${finePrint(`This release is the current one in the <a href="${text(origin)}index.json">release list</a>. Verify downloaded bytes against their SHA-256.`)}`;
}

export function renderUnavailableDownloads() {
	return renderEmpty(
		"The release list is not available now",
		"We could not read the current release. Try again in some minutes.",
	);
}

export function renderHome(config: SiteConfig, selection: Selection) {
	const base = new URL(config.siteUrl).pathname.replace(/\/$/, "");
	const current = selection.current;
	const status = {
		latest: "Latest verified release",
		fallback: "Previous verified release",
		pinned: "Pinned release",
		archive: "Browse the release archive",
		empty: "Downloads are not available yet",
	}[selection.state];
	const notice =
		selection.state === "fallback"
			? '<p class="notice" role="status">The latest release could not be verified during this site build. These downloads are a separately verified, pinned fallback. They are not labelled as the latest release.</p>'
			: selection.state === "pinned"
				? '<p class="notice">This release was selected by an explicit version pin. Automatic latest-release discovery is disabled for this site build.</p>'
				: "";
	const file = (name: keyof IndexedRelease["files"]) => {
		const artifact = (current as PublicReport).manifest.artifacts[name];
		return {
			...artifact,
			url: new URL(artifact.objectKey, config.origin as string).href,
		};
	};
	const downloads =
		current === null
			? renderEmpty(
					status,
					selection.state === "archive"
						? "Verified retained releases are available in the archive. No current release has been selected."
						: "The build and validation tools are ready. Production downloads will appear here after a release passes every required check.",
				)
			: renderRelease(
					base,
					{
						...archivedRelease(current),
						publishedAt: selection.publishedAt,
						files: {
							cityMmdb: file("cityMmdb"),
							asnMmdb: file("asnMmdb"),
							sqliteGzip: file("sqliteGzip"),
						},
					},
					status,
					notice,
				);
	return `<section class="hero"><div><p class="eyebrow"><span class="status-dot" aria-hidden="true"></span> Independent IP geolocation</p><h1>A location is an estimate.<br><em>The evidence is open.</em></h1><p class="lede">City, network and country data you can inspect. Download versioned databases, trace their sources, and see exactly how each release was tested.</p><div class="actions"><a class="button" href="#downloads">Explore downloads <span aria-hidden="true">↓</span></a><a class="text-link" href="${base}/docs/methodology/">How we check each release <span aria-hidden="true">↗</span></a></div></div><div class="atlas" aria-hidden="true"><span class="orbit orbit-one"></span><span class="orbit orbit-two"></span><span class="orbit orbit-three"></span><span class="atlas-point"></span><span class="atlas-label">AN ESTIMATE, WITH CONTEXT</span><span class="atlas-coordinate">IPv4 / IPv6</span></div></section><div class="principles"><span><b>01</b> Versioned releases</span><span><b>02</b> Traceable sources</span><span><b>03</b> Open evidence</span></div><section class="section" id="downloads"><div class="section-heading"><div><p class="eyebrow">Take the data with you</p><h2>One release. Three formats.</h2></div><a class="text-link" href="${base}/reports/index.html">Version archive <span aria-hidden="true">↗</span></a></div>${liveStart}${downloads}${finePrint(`Metadata checked ${text(selection.checkedAt)}. This page is a snapshot from that build. Verify downloaded bytes against their SHA-256; database files are not downloaded by the website builder.`)}${liveEnd}</section><section class="evidence section"><div><p class="eyebrow">Understand the result</p><h2>Useful data.<br>Honest limitations.</h2><p>IP addresses describe networks, not individual homes. Coverage and accuracy are different questions. Every release report shows the coverage and says if we measured the accuracy.</p><a class="text-link" href="${base}/docs/methodology/">Explore the methodology <span aria-hidden="true">↗</span></a></div><ol class="evidence-list"><li><span>01</span><div><h3>Start with the sources</h3><p>Edition dates, licenses, attribution and source hashes travel with each release.</p></div></li><li><span>02</span><div><h3>Read the denominators</h3><p>When we measure accuracy, missing predictions count. Reports expose selected observations, exclusions and unvalidated groups.</p></div></li><li><span>03</span><div><h3>Keep uncertainty visible</h3><p>Network-clustered intervals and distance summaries describe the reviewed sample, not the entire internet.</p></div></li></ol></section>${renderThanks(base)}<section class="guide-strip"><div><p class="eyebrow">From download to first lookup</p><h2>Make the database your own.</h2><p>Choose a format, verify a checksum, and keep the release ID with your results.</p></div><a class="button secondary" href="${base}/docs/getting-started/">Read the quick start <span aria-hidden="true">↗</span></a></section>`;
}
