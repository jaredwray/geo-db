import { describe, expect, it } from "vitest";
import {
	keepPublishedPages,
	type PageRegister,
	pageRegisterSchema,
	servedPath,
} from "../src/pages";

const register: PageRegister = {
	pages: ["/", "/docs/", "/docs/limits/", "/feed.html"],
	redirects: { "/docs/errors/": "/docs/limits/", "/old.html": "/" },
};
const generated = ["/", "/docs/", "/docs/limits/", "/feed.html"];

describe("page register", () => {
	it.each([
		["index.html", "/"],
		["docs/index.html", "/docs/"],
		["docs/limits/index.html", "/docs/limits/"],
		["404.html", "/404.html"],
		["docs/reindex.html", "/docs/reindex.html"],
		["docs\\limits\\index.html", "/docs/limits/"],
		["docs\\reindex.html", "/docs/reindex.html"],
	])("serves %s at %s", (file, path) => {
		expect(servedPath(file)).toBe(path);
	});

	it.each([
		["a path without a leading /", { pages: ["docs/"] }],
		["a path that is not a page", { pages: ["/docs"] }],
		["a parent segment", { pages: ["/docs/../"] }],
		["a hidden segment", { pages: ["/.well-known/"] }],
		["a query", { pages: ["/docs/?a=1"] }],
		["an index file", { pages: ["/docs/index.html"] }],
		["the root index file", { pages: ["/index.html"] }],
		["a page twice", { pages: ["/", "/"] }],
		["a redirect from a page", { pages: ["/"], redirects: { "/": "/" } }],
		["a redirect to nowhere", { redirects: { "/old/": "/new/" } }],
		[
			"a redirect to a redirect",
			{ pages: ["/"], redirects: { "/a/": "/", "/b/": "/a/" } },
		],
		[
			"a redirect from an unsafe path",
			{ pages: ["/"], redirects: { "/../": "/" } },
		],
		["an unknown field", { pages: [], removed: ["/docs/"] }],
	])("rejects %s", (_, change) => {
		expect(
			pageRegisterSchema.safeParse({ pages: [], redirects: {}, ...change })
				.success,
		).toBe(false);
	});

	it("returns a redirect page for each retired path once every page is generated", () => {
		const pages = keepPublishedPages(register, generated, "https://net.info");
		expect(pages.map((page) => page.file)).toEqual([
			"docs/errors/index.html",
			"old.html",
		]);
		const [errors, old] = pages.map((page) => page.html);
		expect(errors).toContain(
			'<meta http-equiv="refresh" content="0; url=/docs/limits/">',
		);
		expect(errors).toContain(
			'<link rel="canonical" href="https://net.info/docs/limits/">',
		);
		expect(errors).toContain(
			'<a href="/docs/limits/">https://net.info/docs/limits/</a>',
		);
		expect(errors).toMatch(/^<!doctype html><html lang="en">.*<\/html>\n$/);
		expect(old).toContain('content="0; url=/"');
		expect(old).toContain('<link rel="canonical" href="https://net.info/">');
	});

	it("redirects within a site served below its host's root", () => {
		const [page] = keepPublishedPages(
			register,
			generated,
			"https://example.com/site&preview/",
		);
		expect(page.html).toContain(
			'content="0; url=/site&amp;preview/docs/limits/"',
		);
		expect(page.html).toContain(
			'href="https://example.com/site&amp;preview/docs/limits/"',
		);
	});

	it("returns nothing to add when no page has been retired", () => {
		expect(
			keepPublishedPages(
				{ pages: generated, redirects: {} },
				[...generated].reverse(),
				"https://geo-db.org/",
			),
		).toEqual([]);
	});

	it("refuses a build that drops a registered page", () => {
		expect(() =>
			keepPublishedPages(
				register,
				generated.filter((page) => page !== "/docs/limits/"),
				"https://net.info",
			),
		).toThrow(
			"Registered pages were not generated: /docs/limits/. A published page stays published: restore each one, or redirect it to the page that replaces it.",
		);
	});

	it("refuses a build that adds a page without registering it", () => {
		expect(() =>
			keepPublishedPages(
				register,
				[...generated, "/docs/new/", "/docs/errors/"],
				"https://net.info",
			),
		).toThrow(
			"Generated pages are not registered: /docs/new/, /docs/errors/. Register each one, so it stays published.",
		);
	});

	it("names both problems when a page is renamed without a redirect", () => {
		expect(() =>
			keepPublishedPages(
				register,
				["/", "/docs/", "/docs/errors-and-limits/", "/feed.html"],
				"https://net.info",
			),
		).toThrow(
			/^Registered pages were not generated: \/docs\/limits\/\..* Generated pages are not registered: \/docs\/errors-and-limits\/\./,
		);
	});

	it("checks the register and the site URL before the build", () => {
		expect(() =>
			keepPublishedPages(
				{ pages: ["/"], redirects: { "/old/": "/new/" } },
				["/"],
				"https://net.info",
			),
		).toThrow("A redirect must lead to a registered page");
		expect(() =>
			keepPublishedPages(register, generated, "https://geo-db.org/site"),
		).toThrow("A site URL must end in /");
	});
});
