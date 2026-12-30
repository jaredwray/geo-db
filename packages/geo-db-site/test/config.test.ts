import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { siteConfigSchema } from "../src/config.js";
import { empty } from "./fixtures.js";

const pin = { releaseId: "release", manifestSha256: "a".repeat(64) };
it("accepts empty, prefixed and explicitly pinned configurations", () => {
	expect(siteConfigSchema.parse(empty)).toEqual(empty);
	expect(
		siteConfigSchema.parse({
			...empty,
			siteUrl: "https://example.com/preview/site/",
			origin: "https://download.example/",
			fallback: pin,
			archive: [pin],
		}).fallback,
	).toEqual(pin);
});
it.each(["empty", "development", "production"])(
	"commits a valid %s configuration",
	(name) => {
		const file = new URL(`../config/${name}.json`, import.meta.url);
		const config = JSON.parse(readFileSync(file, "utf8"));
		expect(siteConfigSchema.parse(config)).toEqual(config);
	},
);
it.each([
	"not a URL",
	"http://site.test/",
	"https://u:p@site.test/",
	"https://site.test/?q=1",
	"https://site.test/#fragment",
	"https://site.test/prefix",
	"https://site.test/encoded%20path/",
	"https://site.test/a.b/",
])("rejects unsafe site URL %s", (siteUrl) => {
	expect(siteConfigSchema.safeParse({ ...empty, siteUrl }).success).toBe(false);
});
it.each([
	{ discoverLatest: true },
	{ fallback: pin },
	{ archive: [pin] },
	{ origin: "http://download.example/" },
	{ origin: "https://download.example/", archive: [pin, pin] },
	{
		origin: "https://download.example/",
		archive: [pin],
		fallback: { ...pin, manifestSha256: "b".repeat(64) },
	},
	{ privateToken: "not-allowed" },
	{ publishedSite: "http://geo-db.org/" },
	{ publishedSite: "https://geo-db.org/site" },
	{
		origin: "https://download.example/",
		publishedSite: "https://geo-db.org/",
		discoverLatest: true,
		fallback: pin,
	},
])("rejects inconsistent configuration %j", (change) => {
	expect(siteConfigSchema.safeParse({ ...empty, ...change }).success).toBe(
		false,
	);
});
it("permits a fallback that is not in the curated archive", () => {
	expect(
		siteConfigSchema.parse({
			...empty,
			origin: "https://download.example/",
			archive: [pin],
			fallback: { ...pin, releaseId: "prior" },
		}).fallback?.releaseId,
	).toBe("prior");
});
it("requires an explicit published site, which may be null before the first deployment", () => {
	const { publishedSite: _, ...unstated } = empty;
	expect(siteConfigSchema.safeParse(unstated).success).toBe(false);
	for (const change of [
		{ publishedSite: "https://geo-db.org/" },
		{
			origin: "https://download.example/",
			publishedSite: "https://geo-db.org/",
			discoverLatest: true,
		},
		// A pinned release is an explicit choice, not a fallback.
		{
			origin: "https://download.example/",
			publishedSite: "https://geo-db.org/",
			fallback: pin,
		},
	])
		expect(siteConfigSchema.parse({ ...empty, ...change })).toEqual({
			...empty,
			...change,
		});
});
it("retains any number of archived releases", () => {
	const archive = Array.from({ length: 250 }, (_, i) => ({
		...pin,
		releaseId: `release-${i}`,
	}));
	expect(
		siteConfigSchema.parse({
			...empty,
			origin: "https://download.example/",
			archive,
		}).archive,
	).toHaveLength(250);
});
