import type { IndexedRelease, ReleaseIndex } from "@geo-db/contracts";
import {
	type ArchivedRelease,
	accuracyMeasured,
	accuracyNotMeasured,
	archivedRelease,
	escapeHtml,
	fileSize,
	type PublicReport,
	releaseDate,
	reportPath,
} from "@geo-db/geoip-db/reporting";
import type { SiteConfig } from "./config.js";
import { renderGlobe } from "./globe.js";
import type { Selection } from "./releases.js";

// The generated partial is compiled by Handlebars; neutralize template delimiters too.
const text = (value: string) =>
	escapeHtml(value).replaceAll("{", "&#123;").replaceAll("}", "&#125;");
const downloadCards = {
	cityMmdb: {
		title: "Location · City MMDB",
		label: "City MMDB",
		extension: ".mmdb",
		description:
			"Estimate the country, region and city for an IP address. Some results include coordinates.",
	},
	asnMmdb: {
		title: "Network · ASN MMDB",
		label: "ASN MMDB",
		extension: ".mmdb",
		description:
			"Find the network’s autonomous system number (ASN) and the organization behind it, when available.",
	},
	sqliteGzip: {
		title: "Location and network · SQLite",
		label: "SQLite (.gz)",
		extension: ".sqlite.gz",
		description:
			"Query both datasets with SQL. Decompress the file to explore IP ranges and sources.",
	},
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
		thanks: "DB-IP City Lite provides IP ranges and location estimates.",
		...ccBy,
	},
	{
		role: "Places",
		name: "GeoNames",
		url: "https://www.geonames.org/",
		credit: "Visit GeoNames",
		thanks: "The GeoNames community maintains place names and IDs.",
		...ccBy,
	},
	{
		role: "Networks",
		name: "IPtoASN",
		url: "https://iptoasn.com/",
		credit: "Visit IPtoASN",
		thanks:
			"Frank Denis maintains the list of IP ranges and the networks that announce them.",
		license: "PDDL 1.0",
		licenseUrl: "https://opendatacommons.org/licenses/pddl/1-0/",
	},
];

/** The globe and the credits use the same color for each source. */
const tone = (index: number) => `tone-${index + 1}`;

function renderThanks(base: string) {
	const cards = sources
		.map(
			(source, index) =>
				`<article class="cell source ${tone(index)}"><p class="eyebrow">${source.role}</p><h3>${source.name}</h3><p>${source.thanks}</p><a class="text-link" href="${source.url}">${source.credit} <span aria-hidden="true">↗</span></a><p class="file-size">License: <a href="${source.licenseUrl}">${source.license}</a></p></article>`,
		)
		.join("");
	return `<section class="section" id="thanks">
	<div class="section-heading">
		<div><h2>Where the data comes from</h2><p>Thanks to the people behind these three projects for their work.</p></div>
		<a class="text-link" href="${base}/docs/sources/">How to credit the data <span aria-hidden="true">→</span></a>
	</div><div class="cells">${cards}</div></section>`;
}

function renderHero(base: string) {
	return `<section class="hero">
	<div class="hero-text">
		<h1><span>IP geolocation.</span> <em>Open by design.</em></h1>
		<p class="lede">Look up IP addresses in your own app. Find the network behind an address or estimate its city and country.</p>
		<p class="benefits"><a href="${base}/docs/sources/">Free with attribution</a> · Works offline · IPv4 and IPv6</p>
		<div class="actions">
			<a class="button" href="#downloads">Choose a database <span aria-hidden="true">↓</span></a>
			<a class="button secondary" href="${base}/docs/getting-started/">Get started</a>
		</div>
	</div>
	<div class="stage">${renderGlobe()}</div>
	<div class="stage-bar"><p>The lines illustrate connections. They do not show live traffic.</p><label class="motion"><input type="checkbox" id="pause-motion"> Pause animation</label></div>
</section>`;
}

const renderStart = (base: string) =>
	`<section class="section start">
	<div>
		<h2>Look up your first IP address</h2>
		<p>Save the City file as <code>city.mmdb</code>. Install <code>maxmind</code> in your Node.js project. Save this example as <code>lookup.mjs</code> in the same folder.</p>
		<p>Run <code>node lookup.mjs</code> to see the location fields for this address. Some addresses have no match.</p>
		<a class="button" href="${base}/docs/getting-started/">Follow the setup guide <span aria-hidden="true">→</span></a>
	</div>
	<figure class="terminal"><figcaption>lookup.mjs</figcaption><pre><code><b>import</b> maxmind <b>from</b> <q>'maxmind'</q>;

<b>const</b> city = <b>await</b> maxmind.open(<q>'./city.mmdb'</q>);
console.log(city.get(<q>'8.8.8.8'</q>));</code></pre></figure>
</section>`;

const renderLocation = (base: string) =>
	`<section class="section" id="evidence">
	<div class="section-heading">
		<h2 id="simple">What can an IP address tell you?</h2>
		<div class="section-detail">
			<p>Suppose you’re in Boise and connect to your company’s VPN in Seattle. A lookup may show Seattle because that’s where your traffic leaves the VPN.</p>
			<p>That estimate can help you understand traffic by region. It can’t tell you which house someone lives in.</p>
			<a class="text-link" href="${base}/docs/methodology/">How we check the data <span aria-hidden="true">→</span></a>
		</div>
	</div>
</section>`;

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
		.map(([name, file]) => {
			const { title, label, extension, description } =
				downloadCards[name as keyof typeof downloadCards];
			return `<article class="cell download">
				<p class="eyebrow">IPv4 + IPv6 <span aria-hidden="true">${extension}</span></p>
				<h3>${title}</h3><p>${description}</p>
				<a class="button" href="${text(file.url)}">Download ${label} <span aria-hidden="true">↓</span></a>
				<p class="file-size">${fileSize(file.bytes)}</p>
				<details><summary>SHA-256 checksum</summary><code>${text(file.sha256)}</code><p>${file.bytes.toLocaleString("en-US")} bytes</p></details>
			</article>`;
		})
		.join("");
	const report = `${base}/reports/${text(reportPath(release))}index.html`;
	const accuracy =
		release.accuracyStatus === "measured"
			? `<p class="notice"><strong>${accuracyMeasured}</strong> <a href="${report}#accuracy">See the results and their limits</a> or <a href="${base}/docs/compare/">compare it with other free databases</a>.</p>`
			: `<p class="notice"><strong>${accuracyNotMeasured}</strong> We checked the sources, file formats and file integrity.</p>`;
	const published =
		release.publishedAt === null
			? ""
			: ` · Published ${releaseDate(release.publishedAt)}`;
	return `${notice}${accuracy}<div class="cells">${cards}</div>
	<div class="release-summary">
		<div><p class="eyebrow"><span>${status}</span>${published}</p><h3>${text(release.releaseId)}</h3></div>
		<a class="text-link" href="${report}">View release report <span aria-hidden="true">→</span></a>
	</div>
	<p class="fine-print">Compare the SHA-256 checksum of your file with the one above. <a href="${base}/docs/getting-started/#verify-the-download">See how to check a file</a>.</p>`;
}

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

export function renderLiveDownloads(index: ReleaseIndex) {
	const current = index.releases.find(
		(release) => release.releaseId === index.currentReleaseId,
	) as IndexedRelease;
	return renderRelease("", current, "Current release");
}

export function renderUnavailableDownloads() {
	return renderEmpty(
		"We couldn’t load the downloads",
		"Please try again in a few minutes.",
	);
}

export function renderHome(config: SiteConfig, selection: Selection) {
	const base = new URL(config.siteUrl).pathname.replace(/\/$/, "");
	const current = selection.current;
	const status = {
		latest: "Current release",
		fallback: "Earlier release",
		pinned: "Pinned release",
		archive: "No current release",
		empty: "No releases yet",
	}[selection.state];
	const notice =
		selection.state === "fallback"
			? '<p class="notice" role="status">We couldn’t verify the newest release. These files are from an earlier release that passed our checks.</p>'
			: selection.state === "pinned"
				? '<p class="notice">This page always shows this version, even when we publish a new one.</p>'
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
						? "You can still download earlier releases."
						: "Our first database will appear here after it passes our checks.",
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
	return `${renderHero(base)}
<section class="section" id="downloads">
	<div class="section-heading">
		<div><h2>Which file do I need?</h2><p>Start with City for a location estimate. Choose ASN for network details or SQLite to query both with SQL.</p></div>
		<a class="text-link" href="${base}/reports/index.html">All releases <span aria-hidden="true">→</span></a>
	</div>
	${liveStart}${downloads}${liveEnd}
</section>
${renderStart(base)}${renderLocation(base)}${renderThanks(base)}`;
}
