import type { IndexedRelease, ReleaseIndex } from "@geo-db/contracts";
import {
	type ArchivedRelease,
	accuracyNotMeasured,
	archivedRelease,
	escapeHtml,
	fileSize,
	type PublicReport,
	reportPath,
} from "@geo-db/geoip-db/reporting";
import type { SiteConfig } from "./config.js";
import { renderGlobe } from "./globe.js";
import type { Selection } from "./releases.js";

// The generated partial is compiled by Handlebars; neutralize template delimiters too.
const text = (value: string) =>
	escapeHtml(value).replaceAll("{", "&#123;").replaceAll("}", "&#125;");
const labels = {
	cityMmdb: "City MMDB",
	asnMmdb: "ASN MMDB",
	sqliteGzip: "SQLite · gzip",
};
const extensions = {
	cityMmdb: ".mmdb",
	asnMmdb: ".mmdb",
	sqliteGzip: ".sqlite.gz",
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

/** Each source has one color. The globe, the pipeline, and the credits use it. */
const tone = (index: number) => `tone-${index + 1}`;

function renderThanks(base: string) {
	const cards = sources
		.map(
			(source, index) =>
				`<article class="cell source ${tone(index)}"><p class="eyebrow">${source.role}</p><h3>${source.name}</h3><p>${source.thanks}</p><a class="text-link" href="${source.url}">${source.credit} <span aria-hidden="true">↗</span></a><p class="file-size">License: <a href="${source.licenseUrl}">${source.license}</a></p></article>`,
		)
		.join("");
	return `<section class="section" id="thanks"><div class="section-heading"><div><p class="eyebrow">With gratitude</p><h2>Thank you to the people behind the data.</h2></div><a class="text-link" href="${base}/docs/sources/">Sources and licenses <span aria-hidden="true">→</span></a></div><div class="cells">${cards}</div><p class="fine-print">geo-db.org exists because these projects share their work. Please keep their credits when you use a release, and support them if you can.</p></section>`;
}

function renderHero(base: string) {
	const legend = sources
		.map(
			(source, index) =>
				`<li class="${tone(index)}">${source.role} <span>${source.name}</span></li>`,
		)
		.join("");
	return `<section class="hero"><div class="hero-text"><h1><span>IP geolocation.</span> <em>Open by design.</em></h1><p class="lede">City, network and country data you can inspect. Download versioned databases, trace their sources, and see exactly how each release was tested.</p><div class="actions"><a class="button" href="#downloads">Explore downloads <span aria-hidden="true">↓</span></a><a class="button secondary" href="${base}/docs/methodology/">How we check each release</a></div></div><div class="stage">${renderGlobe()}</div><div class="stage-bar"><ul class="legend">${legend}</ul><p>The arcs are an illustration.</p><label class="motion"><input type="checkbox" id="pause-motion"> Pause motion</label></div></section>`;
}

const principles = [
	["Versioned releases", "Each release keeps its ID, its files, and its page."],
	["Traceable sources", "Each report gives the source editions and hashes."],
	["Open evidence", "Each report says if we measured the accuracy."],
];
const renderPrinciples = () =>
	`<div class="cells principles">${principles.map(([title, detail]) => `<div class="cell"><strong>${title}</strong><p>${detail}</p></div>`).join("")}</div>`;

/** The lines go between the centers of three nodes and one point. */
const wires = (paths: string[], tones: boolean) =>
	`<svg class="wires" viewBox="0 0 100 300" preserveAspectRatio="none" aria-hidden="true">${paths.map((path, index) => `<g${tones ? ` class="${tone(index)}"` : ""}><path d="${path}"/><path class="beam" pathLength="100" d="${path}"/></g>`).join("")}</svg>`;

function renderPipeline(base: string) {
	const inputs = sources
		.map(
			(source, index) =>
				`<li class="${tone(index)}"><strong>${source.name}</strong><span>${source.role}</span></li>`,
		)
		.join("");
	const outputs = Object.entries(labels)
		.map(
			([name, label]) =>
				`<li><strong>${label}</strong><span>${extensions[name as keyof typeof extensions]}</span></li>`,
		)
		.join("");
	const rows = [50, 150, 250];
	return `<div class="pipeline"><ul class="nodes" aria-label="Data sources">${inputs}</ul>${wires(
		rows.map((y) => `M0 ${y}C50 ${y} 50 150 100 150`),
		true,
	)}<div class="core"><img src="${base}/mark.svg" width="44" height="44" alt=""><strong>One canonical build</strong><span>Source, export, and integrity checks</span></div>${wires(
		rows.map((y) => `M0 150C50 150 50 ${y} 100 ${y}`),
		false,
	)}<ul class="nodes" aria-label="Database formats">${outputs}</ul></div>`;
}

type Illustrated = { title: string; detail: string; art: string };
const renderIllustrated = (items: Illustrated[]) =>
	`<ul class="cells illustrated">${items.map(({ title, detail, art }) => `<li class="cell">${art}<h3>${title}</h3><p>${detail}</p></li>`).join("")}</ul>`;

/** The numbers come from the ranges for examples (RFC 5737). They are not release data. */
const simple: Illustrated[] = [
	{
		title: "Each computer uses a number",
		detail:
			"A letter needs an address to find a house. A web page needs a number to find your computer. We call this number an IP address.",
		art: `<div class="art art-letter" aria-hidden="true"><span>To: 192.0.2.7</span></div>`,
	},
	{
		title: "We make a big book of numbers",
		detail:
			"The book puts the numbers in groups. For each group, it can show a city, a country, and the company that runs the network.",
		art: `<div class="art art-book" aria-hidden="true">${["192.0.2", "198.51.100", "203.0.113"].map((group) => `<span>${group}.*</span>`).join("")}</div>`,
	},
	{
		title: "The book makes a careful guess",
		detail:
			"It can guess the city, but not the house. It does not know your name. Sometimes the guess is wrong, and sometimes the book has no answer.",
		art: `<div class="art art-guess" aria-hidden="true"><span>Near here?</span></div>`,
	},
];

const renderSimple = () =>
	`<section class="section" id="simple"><div class="section-heading"><div><p class="eyebrow">The simple version</p><h2>Explain it like I am 5.</h2></div><div class="section-detail"><p>geo-db.org is a big, free book about the internet. It helps a website guess where in the world a computer is.</p></div></div>${renderIllustrated(simple)}<p class="notice"><strong>Why is this useful?</strong> A website can use the book to show the weather near you, or to select your language. Everyone can see who helped us make the book, and how we check it.</p></section>`;

const evidence: Illustrated[] = [
	{
		title: "Start with the sources",
		detail:
			"Edition dates, licenses, attribution and source hashes travel with each release.",
		art: `<div class="art art-hashes" aria-hidden="true">${sources.map((_, index) => `<span class="${tone(index)}"></span>`).join("")}</div>`,
	},
	{
		title: "Read the denominators",
		detail:
			"When we measure accuracy, missing predictions count. Reports expose selected observations, exclusions and unvalidated groups.",
		art: `<div class="art art-counts" aria-hidden="true">${"<i></i>".repeat(60)}</div>`,
	},
	{
		title: "Keep uncertainty visible",
		detail:
			"Network-clustered intervals and distance summaries describe the reviewed sample, not the entire internet.",
		art: `<div class="art art-range" aria-hidden="true"><i></i><i></i><i></i></div>`,
	},
];

function renderEvidence(base: string) {
	return `<section class="section" id="evidence"><div class="section-heading"><div><p class="eyebrow">Understand the result</p><h2>Useful data.<br>Honest limitations.</h2></div><div class="section-detail"><p>IP addresses describe networks, not individual homes. Coverage and accuracy are different questions. Every release report shows the coverage and says if we measured the accuracy.</p><a class="text-link" href="${base}/docs/methodology/">Explore the methodology <span aria-hidden="true">→</span></a></div></div>${renderPipeline(base)}${renderIllustrated(evidence)}</section>`;
}

/** The example is the same as the example in the guide for the first lookup. */
const example = `<code><b>import</b> maxmind <b>from</b> <q>'maxmind'</q>;

<b>const</b> city = <b>await</b> maxmind.open(<q>'./city.mmdb'</q>);
<b>const</b> asn = <b>await</b> maxmind.open(<q>'./asn.mmdb'</q>);

console.log(city.get(<q>'8.8.8.8'</q>));
console.log(asn.get(<q>'8.8.8.8'</q>));</code>`;

const renderStart = (base: string) =>
	`<section class="section start"><div><p class="eyebrow">From download to first lookup</p><h2>Make the database your own.</h2><p>Choose a format, verify a checksum, and keep the release ID with your results.</p><a class="button" href="${base}/docs/getting-started/">Read the quick start <span aria-hidden="true">→</span></a></div><figure class="terminal"><figcaption>lookup.js</figcaption><pre>${example}</pre></figure></section>`;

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
				`<article class="cell download"><p class="eyebrow">IPv4 + IPv6 <span aria-hidden="true">${extensions[name as keyof typeof extensions]}</span></p><h3>${labels[name as keyof typeof labels]}</h3><p>${descriptions[name as keyof typeof descriptions]}</p><a class="button" href="${text(file.url)}">Download ${labels[name as keyof typeof labels]} <span aria-hidden="true">↓</span></a><p class="file-size">${fileSize(file.bytes)}</p><details><summary>SHA-256 checksum</summary><code>${text(file.sha256)}</code></details></article>`,
		)
		.join("");
	const accuracy =
		release.accuracyStatus === "measured"
			? ""
			: `<p class="notice"><strong>Accuracy not measured.</strong> ${accuracyNotMeasured}</p>`;
	return `<div class="release-summary"><div><p class="eyebrow">${status}</p><h3>${text(release.releaseId)}</h3></div><a class="text-link" href="${base}/reports/${reportPath(release)}index.html">Read this release’s evidence <span aria-hidden="true">→</span></a></div>${notice}${accuracy}<div class="cells">${cards}</div><p class="release-time">Assessed ${text(release.assessedAt)}${release.publishedAt === null ? "" : ` · Published ${text(release.publishedAt)}`}.</p>`;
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
	return `${renderHero(base)}${renderPrinciples()}${renderSimple()}<section class="section" id="downloads"><div class="section-heading"><div><p class="eyebrow">Take the data with you</p><h2>One release. Three formats.</h2></div><a class="text-link" href="${base}/reports/index.html">Version archive <span aria-hidden="true">→</span></a></div>${liveStart}${downloads}${finePrint(`Metadata checked ${text(selection.checkedAt)}. This page is a snapshot from that build. Verify downloaded bytes against their SHA-256; database files are not downloaded by the website builder.`)}${liveEnd}</section>${renderEvidence(base)}${renderThanks(base)}${renderStart(base)}`;
}
