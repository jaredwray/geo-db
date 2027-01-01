import type { PublicReport } from "@geo-db/geoip-db/reporting";
import { expect, it } from "vitest";
import { renderHome, replaceDownloads } from "../src/home.js";
import { selectReleases } from "../src/releases.js";
import { checkedAt, empty, fixtures, pointer } from "./fixtures.js";

const data = fixtures();
it.each(["empty", "archive"] as const)(
	"renders %s without pretending downloads are available",
	(state) => {
		const html = renderHome(empty, {
			state,
			checkedAt,
			current: null,
			publishedAt: null,
			reports: [],
		});
		expect(html).toContain(
			state === "empty"
				? "No releases yet"
				: "You can still download earlier releases",
		);
		expect(html).not.toContain("Download City MMDB");
	},
);
it.each(["latest", "pinned", "fallback"] as const)(
	"renders %s with exact pinned artifacts and honest status",
	async (state) => {
		const selection = await selectReleases(
			data.config,
			data.current.store,
			data.directory,
			checkedAt,
			async () => pointer(data.current),
		);
		const html = renderHome(data.config, {
			...selection,
			state,
			publishedAt: state === "latest" ? selection.publishedAt : null,
		});
		expect(html).toContain("Download City MMDB");
		expect(html).toContain("Download ASN MMDB");
		expect(html).toContain("Download SQLite");
		// The downloads come first. The release details are below them.
		expect(html.indexOf("View release report")).toBeGreaterThan(
			html.indexOf("Download SQLite"),
		);
		expect(html.includes("Published Sep 22, 2026 UTC")).toBe(
			state === "latest",
		);
		expect(html.includes("an earlier release that passed our checks")).toBe(
			state === "fallback",
		);
		expect(html.includes("always shows this version")).toBe(state === "pinned");
		for (const artifact of Object.values(data.current.manifest.artifacts))
			expect(html).toContain(artifact.sha256);
	},
);
it.each([
	["measured", "We tested this release against known locations."],
	["not-measured", "We did not measure location accuracy for this release."],
] as const)(
	"states next to the downloads if the accuracy is %s",
	async (accuracyStatus, statement) => {
		const selection = await selectReleases(
			data.config,
			data.current.store,
			data.directory,
			checkedAt,
			async () => pointer(data.current),
		);
		const report = selection.current as PublicReport;
		report.report.accuracyStatus = accuracyStatus;
		const html = renderHome(data.config, selection);
		expect(
			[...html.matchAll(/<p class="notice"><strong>(.*?)<\/strong>/g)].map(
				([, text]) => text,
			),
		).toEqual([statement]);
		// The link must open the accuracy section of the report for this release.
		expect(
			html.includes(
				`/reports/releases/${report.pin.releaseId}.${report.pin.manifestSha256}/index.html#accuracy"`,
			),
		).toBe(accuracyStatus === "measured");
		expect(html.includes('href="/docs/compare/"')).toBe(
			accuracyStatus === "measured",
		);
	},
);
it("shows the size of each download in MB, or in GB from one gigabyte", async () => {
	const selection = await selectReleases(
		data.config,
		data.current.store,
		data.directory,
		checkedAt,
		async () => pointer(data.current),
	);
	const { artifacts } = (selection.current as PublicReport).manifest;
	artifacts.cityMmdb.bytes = 137_513_489;
	artifacts.asnMmdb.bytes = 14_095_793;
	artifacts.sqliteGzip.bytes = 1_834_618_880;
	const html = renderHome(data.config, selection);
	expect(
		[...html.matchAll(/<p class="file-size">([\d.]+ .B)</g)].map(
			([, size]) => size,
		),
	).toEqual(["138 MB", "14.1 MB", "1.83 GB"]);
	expect(html).toContain("137,513,489 bytes");
});
it("credits and links each data source and its license before a release exists", () => {
	const html = renderHome(empty, {
		state: "empty",
		checkedAt,
		current: null,
		publishedAt: null,
		reports: [],
	});
	// DB-IP requires this link text on a site that shows its data.
	expect(html).toContain('href="https://db-ip.com">IP Geolocation by DB-IP');
	for (const link of [
		"https://www.geonames.org/",
		"https://iptoasn.com/",
		"https://creativecommons.org/licenses/by/4.0/",
		"https://opendatacommons.org/licenses/pddl/1-0/",
	])
		expect(html).toContain(`href="${link}"`);
});
it("escapes HTML and Handlebars delimiters in the release ID", async () => {
	const selection = await selectReleases(
		data.config,
		data.current.store,
		data.directory,
		checkedAt,
		async () => pointer(data.current),
	);
	(selection.current as PublicReport).pin.releaseId =
		'<img src=x> {{secret}} & "quoted"';
	const html = renderHome(data.config, selection);
	expect(html).toContain(
		"&lt;img src=x&gt; &#123;&#123;secret&#125;&#125; &amp; &quot;quoted&quot;",
	);
	expect(html).not.toContain("{{secret}}");
});
it("refuses a home page that has no place for the current release", () => {
	expect(() => replaceDownloads("<html></html>", "")).toThrow("no place");
});
