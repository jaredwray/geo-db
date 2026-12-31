import type { PublicReport } from "@geo-db/geoip-db/reporting";
import { expect, it } from "vitest";
import { renderHome, replaceDownloads } from "../src/home.js";
import { type Selection, selectReleases } from "../src/releases.js";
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
				? "Downloads are not available yet"
				: "No current release has been selected",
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
		expect(html.includes("Published ")).toBe(state === "latest");
		expect(html.includes("pinned fallback")).toBe(state === "fallback");
		expect(html.includes("discovery is disabled")).toBe(state === "pinned");
		for (const artifact of Object.values(data.current.manifest.artifacts))
			expect(html).toContain(artifact.sha256);
	},
);
it.each([
	["measured", false],
	["not-measured", true],
] as const)(
	"states next to the downloads if the accuracy is %s",
	async (accuracyStatus, labelled) => {
		const selection = await selectReleases(
			data.config,
			data.current.store,
			data.directory,
			checkedAt,
			async () => pointer(data.current),
		);
		if (selection.current)
			selection.current.report.accuracyStatus = accuracyStatus;
		expect(
			renderHome(data.config, selection).includes("Accuracy not measured."),
		).toBe(labelled);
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
it("escapes HTML and Handlebars delimiters in data before compiling the partial", () => {
	const selection: Selection = {
		state: "empty",
		checkedAt: '<img src=x> {{secret}} & "quoted"',
		current: null,
		publishedAt: null,
		reports: [],
	};
	const html = renderHome(empty, selection);
	expect(html).toContain(
		"&lt;img src=x&gt; &#123;&#123;secret&#125;&#125; &amp; &quot;quoted&quot;",
	);
	expect(html).not.toContain("{{secret}}");
});
it("refuses a home page that has no place for the current release", () => {
	expect(() => replaceDownloads("<html></html>", "")).toThrow("no place");
});
