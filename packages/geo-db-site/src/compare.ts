import type {
	ComparedDatabase,
	Comparison,
	ComparisonSegment,
} from "@geo-db/contracts";
import { escapeHtml, releaseDate } from "@geo-db/geoip-db/reporting";

interface Provider {
	name: string;
	url: string;
	license: string;
	licenseUrl: string;
	/** The text that the license requires. */
	credit?: string;
}
const shareAlike = {
	license: "CC BY-SA 4.0",
	licenseUrl: "https://creativecommons.org/licenses/by-sa/4.0/",
};
const providers: Record<ComparedDatabase, Provider> = {
	"geo-db": {
		name: "Geo DB",
		url: "https://geo-db.org/",
		license: "CC BY 4.0",
		licenseUrl: "https://creativecommons.org/licenses/by/4.0/",
	},
	geolite2: {
		name: "MaxMind GeoLite2 City",
		url: "https://www.maxmind.com",
		license: "GeoLite EULA",
		licenseUrl: "https://www.maxmind.com/en/geolite/eula",
		credit:
			'This product includes GeoLite Data created by MaxMind, available from <a href="https://www.maxmind.com">https://www.maxmind.com</a>.',
	},
	ip2location: {
		name: "IP2Location LITE DB11",
		url: "https://lite.ip2location.com",
		...shareAlike,
		credit:
			'Geo DB uses the IP2Location LITE database for <a href="https://lite.ip2location.com">IP geolocation</a> tests.',
	},
	ipapi: {
		name: "ipapi.is free",
		url: "https://ipapi.is/geolocation.html",
		...shareAlike,
	},
};
// An object would move the keys "4" and "6" to the start.
const moreGroups = [
	["all", "All tested addresses"],
	["4", "IPv4"],
	["6", "IPv6"],
	["institutional", "Offices and universities"],
	["mobile", "Mobile networks"],
];
const number = (value: number) => value.toLocaleString("en-US");

function metricCell({
	correct,
	eligible,
}: ComparisonSegment["metrics"]["country"]) {
	const percent = ((100 * correct) / eligible).toFixed(1);
	// The content policy refuses inline styles. The attributes of an SVG image are not styles.
	return `<td>${percent}%<svg viewBox="0 0 100 6" preserveAspectRatio="none" aria-hidden="true"><rect width="100" height="6"></rect><rect class="fill" width="${percent}" height="6"></rect></svg></td>`;
}

/**
 * Put the results in the rendered guide. Each COMPARISON paragraph of compare.md is a position.
 * The comments around each result are also positions. Thus the Worker can replace the results.
 */
export function renderComparison(page: string, comparison: Comparison) {
	const [own, ...others] = comparison.databases;
	const databases = [
		own,
		...others.sort((a, b) =>
			providers[a.id].name.localeCompare(providers[b.id].name),
		),
	];
	// All databases have the same groups in the same order.
	const tables = Object.fromEntries(
		own.segments.map(({ scope, samples, networks }, index) => {
			const rows = databases
				.map(({ id, segments }) => {
					const { country, within50km, within100km } = segments[index].metrics;
					return `<tr${id === "geo-db" ? ' class="own"' : ""}><th scope="row">${providers[id].name}</th>${[country, within50km, within100km].map(metricCell).join("")}</tr>`;
				})
				.join("");
			return [
				scope.value,
				`<table class="compare"><caption>${number(samples)} addresses on ${number(networks)} networks</caption><thead><tr><th scope="col">Database</th><th scope="col">Correct country</th><th scope="col">Within 50 km</th><th scope="col">Within 100 km</th></tr></thead><tbody>${rows}</tbody></table>`,
			];
		}),
	);
	const more = moreGroups
		.filter(([value]) => value in tables)
		.map(([value, title]) => `<h3>${title}</h3>${tables[value]}`)
		.join("");
	const versions = databases
		.map(({ id, version }) => {
			const { name, url, license, licenseUrl } = providers[id];
			return `<tr><td><a href="${url}">${name}</a></td><td>${escapeHtml(version)}</td><td><a href="${licenseUrl}">${license}</a></td></tr>`;
		})
		.join("");
	const credits = databases
		.flatMap(({ id }) => providers[id].credit ?? [])
		.map((credit) => `<p>${credit}</p>`)
		.join("");
	const parts: Record<string, string> = {
		SUMMARY: `<p class="compare-facts">Tested ${releaseDate(comparison.assessedAt)}</p>`,
		RESIDENTIAL: tables.residential,
		HOSTING: tables.hosting,
		MORE: `<details class="compare-more"><summary>More groups: all addresses, IPv4, IPv6, offices and mobile networks</summary>${more}</details>`,
		VERSIONS: `<table><thead><tr><th scope="col">Database</th><th scope="col">Version</th><th scope="col">License</th></tr></thead><tbody>${versions}</tbody></table>${credits}`,
	};
	return page.replaceAll(
		/<p>COMPARISON-([A-Z]+)<\/p>|<!--comparison:([A-Z]+)-->.*?<!--\/comparison-->/gs,
		(_, source: string, rendered: string) => {
			const name = source ?? rendered;
			return `<!--comparison:${name}-->${parts[name]}<!--/comparison-->`;
		},
	);
}
