import { readFileSync } from "node:fs";
import type { Comparison } from "@geo-db/contracts";
import { expect, it } from "vitest";
import { renderComparison } from "../src/compare.js";

const guide = readFileSync(
	new URL("../content/docs/compare.md", import.meta.url),
	"utf8",
);
/** Docula makes a paragraph of each position in the guide. */
const page = guide.replaceAll(/^COMPARISON-.+$/gm, "<p>$&</p>");
const segment = (
	kind: "all" | "family" | "network",
	value: string,
	correct: number,
): Comparison["databases"][number]["segments"][number] => {
	const metric = (correct: number) => ({
		eligible: 1200,
		correct,
		interval95: null,
	});
	return {
		scope: { kind, value } as never,
		samples: 1200,
		networks: 40,
		metrics: {
			country: metric(correct),
			within50km: metric(correct - 100),
			within100km: metric(correct - 50),
		},
	};
};
const database = (
	id: Comparison["databases"][number]["id"],
	correct: number,
	version = "2027-01-01",
) => ({
	id,
	version,
	files: ["a".repeat(64)],
	segments: [
		segment("all", "all", correct),
		segment("family", "4", correct),
		segment("network", "residential", correct),
		segment("network", "hosting", correct),
	],
});
const comparison = (): Comparison => ({
	schemaVersion: "1",
	kind: "database-comparison",
	assessedAt: "2027-01-02T12:00:00Z",
	benchmark: { version: "atlas-2027-01-02", sha256: "b".repeat(64) },
	policyVersion: "3",
	databases: [
		database("geo-db", 600),
		database("geolite2", 1200),
		database("ip2location", 900),
		database("ipapi", 300, "<script>"),
	],
});
const text = (html: string) =>
	html
		.replaceAll(/<[^>]+>/g, " ")
		.replaceAll(/\s+/g, " ")
		.trim();

it("shows the results of each database, in an order that is not a ranking", () => {
	const html = renderComparison(page, comparison());
	expect(html).not.toContain("COMPARISON-");
	expect(text(html)).toContain("Tested Jan 2, 2027 UTC");
	const [, home] = html.split("## Home networks");
	const rows = [
		...home
			.split("</table>")[0]
			.matchAll(/<tr( class="own")?>(<th scope="row">.+?)<\/tr>/g),
	].map(([, own, row]) => [Boolean(own), text(row)]);
	expect(text(home)).toMatch(/^1,200 addresses on 40 networks/);
	expect(rows).toEqual([
		[true, "Geo DB 50.0% 41.7% 45.8%"],
		[false, "IP2Location LITE DB11 75.0% 66.7% 70.8%"],
		[false, "ipapi.is free 25.0% 16.7% 20.8%"],
		[false, "MaxMind GeoLite2 City 100.0% 91.7% 95.8%"],
	]);
	// The bars must agree with the numbers.
	expect(
		[...home.matchAll(/class="fill" width="([\d.]+)"/g)]
			.slice(0, 3)
			.map(([, width]) => width),
	).toEqual(["50.0", "41.7", "45.8"]);
	// The content policy of the site refuses inline styles.
	expect(html).not.toContain("style=");
});
it("replaces the results of an earlier comparison", () => {
	const earlier = comparison();
	earlier.assessedAt = "2026-12-01T12:00:00Z";
	earlier.databases = [database("geo-db", 700), database("ipapi", 800)];
	expect(renderComparison(renderComparison(page, earlier), comparison())).toBe(
		renderComparison(page, comparison()),
	);
});
it("shows only the groups and the databases that have results", () => {
	const value = comparison();
	value.databases = value.databases.filter(({ id }) =>
		["geo-db", "ipapi"].includes(id),
	);
	const html = renderComparison(page, value);
	const [details] = html.match(/<details.+<\/details>/) as RegExpMatchArray;
	expect(details.match(/<h3>.+?<\/h3>/g)).toEqual([
		"<h3>All tested addresses</h3>",
		"<h3>IPv4</h3>",
	]);
	expect(html).not.toMatch(/MaxMind|IP2Location/);
});
it("gives each version and the credit that each license requires", () => {
	const [, versions] = renderComparison(page, comparison()).split(
		"## Versions we tested",
	);
	expect(text(versions)).toContain(
		"This product includes GeoLite Data created by MaxMind, available from https://www.maxmind.com",
	);
	expect(text(versions)).toContain(
		"Geo DB uses the IP2Location LITE database for IP geolocation tests.",
	);
	for (const link of [
		"https://www.maxmind.com",
		"https://lite.ip2location.com",
		"https://ipapi.is/geolocation.html",
		"https://creativecommons.org/licenses/by-sa/4.0/",
	])
		expect(versions).toContain(`href="${link}"`);
	expect(versions).toContain("&lt;script&gt;");
});
