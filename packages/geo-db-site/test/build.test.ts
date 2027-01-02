import { readdirSync, readFileSync, readlinkSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { Script } from "node:vm";
import { reportPath } from "@geo-db/geoip-db/reporting";
import { afterEach, expect, it, vi } from "vitest";
import { commit } from "../../geoip-db/test/publish/fixture.js";
import { siteScripts, themeScript } from "../../site-host/src/sites.js";
import { buildSite } from "../src/build.js";
import { encode, inventory, sha256 } from "../src/files.js";
import { publishedPages } from "../src/pages.js";
import { checkedAt, empty, fixtures, pointer, stubRender } from "./fixtures.js";

const data = fixtures();
afterEach(() => vi.restoreAllMocks());
it("builds real Docula guides offline with no releases and inventories only public files", async () => {
	const fetch = vi
		.spyOn(globalThis, "fetch")
		.mockRejectedValue(new Error("Network forbidden"));
	const result = await buildSite(empty, data.directory, checkedAt);
	expect(fetch).not.toHaveBeenCalled();
	expect(result).toMatchObject({ state: "empty", current: null, checkedAt });
	const html = readFileSync(join(result.path, "index.html"), "utf8");
	expect(html).toContain("No releases yet");
	const scripts = (page: string) => page.match(/<script.*?<\/script>/g);
	expect(new Set(scripts(html))).toEqual(new Set(siteScripts));
	// A browser cannot read types, and the script must start itself.
	const script = readFileSync(join(result.path, "site.js"), "utf8");
	expect(() => new Script(script.replace("export ", ""))).not.toThrow();
	expect(script.trimEnd()).toMatch(/\nstartMotion\(window\);$/);
	const theme = readFileSync(join(result.path, "theme.js"), "utf8");
	expect(() => new Script(theme)).not.toThrow();
	expect(theme.trimEnd()).toMatch(/\nstartTheme\(window\);$/);
	expect(html).not.toContain("Download City MMDB");
	expect(html).toContain('rel="canonical" href="https://geo-db.org/"');
	const guide = readFileSync(
		join(result.path, "docs/getting-started/index.html"),
		"utf8",
	);
	expect(guide).toContain("sha256sum");
	expect(guide).toContain('id="table-of-contents">On this page');
	expect(guide).toContain('id="make-a-first-lookup"');
	expect(guide).toContain(
		'name="description" content="Download the City database',
	);
	const firstLookup = guide.split('id="find-the-network-optional"')[0];
	expect(firstLookup).toContain("city.mmdb");
	expect(firstLookup).not.toContain("asn.mmdb");
	expect(guide).toContain("asn.mmdb");
	expect(html).toContain('href="/docs/sources/">Free with attribution');
	expect(html).toContain("city.mmdb");
	expect(html).not.toContain("asn.mmdb");
	const archive = readFileSync(join(result.path, "reports/index.html"), "utf8");
	for (const page of [guide, archive])
		expect(scripts(page)).toEqual([themeScript]);
	for (const page of [html, guide, archive])
		expect(page.match(/name="theme" value="\w+"/g)).toHaveLength(3);
	// Invalid front matter can leave a guide with an empty title and no active link.
	const descriptions = new Set<string>();
	for (const name of readdirSync(join(result.path, "docs"))) {
		const page = readFileSync(
			join(result.path, "docs", name, "index.html"),
			"utf8",
		);
		expect(page).toMatch(/<h1>[^<]+<\/h1>/);
		expect(page.match(/href="[^"]+" aria-current="page"/g)).toEqual([
			`href="/docs/${name}/" aria-current="page"`,
		]);
		const description = page.match(/name="description" content="([^"]+)"/);
		expect(description).not.toBeNull();
		const summary = (description as RegExpMatchArray)[1];
		expect(html).not.toContain(summary);
		expect(descriptions.has(summary)).toBe(false);
		descriptions.add(summary);
	}
	// Docula removes HTML from a guide. Thus the build adds the results to the rendered page.
	const comparison = join(result.path, "docs/compare");
	const comparePage = readFileSync(join(comparison, "index.html"), "utf8");
	expect(comparePage).not.toContain("COMPARISON-");
	expect(comparePage.match(/<table class="compare">/g)).toHaveLength(7);
	expect(comparePage).toContain('href="comparison.json"');
	expect(readFileSync(join(comparison, "comparison.json"), "utf8")).not.toMatch(
		/"(ip|coordinates)"/,
	);
	expect(readFileSync(join(result.path, "sitemap.xml"), "utf8")).toContain(
		"https://geo-db.org/docs/methodology/",
	);
	expect(readFileSync(join(result.path, "robots.txt"), "utf8")).toContain(
		"https://geo-db.org/sitemap.xml",
	);
	const snapshot = readFileSync(join(result.path, "snapshot.json"));
	expect(sha256(snapshot)).toBe(result.snapshotSha256);
	expect(JSON.parse(snapshot.toString()).files).toEqual(
		inventory(result.path).filter((file) => file.path !== "snapshot.json"),
	);
	expect(
		readdirSync(join(data.directory, readlinkSync(result.path), "..")),
	).toEqual(["public"]);
	expect(
		inventory(result.path).every(
			(file) => !/metadata|\.cache|\.hbs|config|README/.test(file.path),
		),
	).toBe(true);
});
it("integrates verified report assets, latest discovery and a site URL prefix", async () => {
	const result = await buildSite(
		{ ...data.config, siteUrl: "https://geo-db.org/database/" },
		data.directory,
		checkedAt,
		{
			reader: data.current.store,
			discover: async () => pointer(data.current),
		},
	);
	const index = JSON.parse(
		readFileSync(join(result.path, "releases.json"), "utf8"),
	);
	expect(result.state).toBe("latest");
	expect(index.releases).toHaveLength(2);
	const html = readFileSync(join(result.path, "index.html"), "utf8");
	expect(html).toContain("Current release");
	expect(html).toContain('href="/database/site.css"');
	expect(html).toContain('href="/database/docs/getting-started/"');
	for (const artifact of Object.values(data.current.manifest.artifacts)) {
		expect(html).toContain(`${data.config.origin}${artifact.objectKey}`);
		expect(html).toContain(artifact.sha256);
	}
	const reportIndex = JSON.parse(
		readFileSync(join(result.path, "reports/index.json"), "utf8"),
	);
	expect(
		readFileSync(join(result.path, "reports/index.html"), "utf8"),
	).toContain(`${index.current.releaseId}</a> · Selected`);
	for (const [i, entry] of index.releases.entries()) {
		const report = JSON.parse(
			readFileSync(join(result.path, entry.path, "report.json"), "utf8"),
		);
		expect(report.pin).toEqual({
			releaseId: entry.releaseId,
			manifestSha256: entry.manifestSha256,
		});
		expect(reportPath(report.pin)).toBe(reportIndex.releases[i].path);
		expect(
			readFileSync(join(result.path, entry.path, "index.html"), "utf8"),
		).toContain("Independent benchmark results");
		expect(
			readFileSync(join(result.path, entry.path, "index.html"), "utf8"),
		).toContain('<script src="/database/theme.js"></script>');
	}
	expect(readFileSync(join(result.path, "sitemap.xml"), "utf8")).toContain(
		`https://geo-db.org/database/${index.releases[0].path}`,
	);
	const files = inventory(result.path).map((file) => file.path);
	expect(
		files.some((file) =>
			/\.mmdb$|\.gz$|\.sqlite$|private|observations|benchmark\.json/.test(file),
		),
	).toBe(false);
	expect(html).not.toContain("{{");
});
it("uses the default HTTP discovery adapter and exposes fallback without a latest publication time", async () => {
	const fetch = vi
		.spyOn(globalThis, "fetch")
		.mockRejectedValue(new Error("Origin unavailable"));
	const result = await buildSite(data.config, data.directory, checkedAt, {
		reader: data.current.store,
		render: stubRender,
	});
	expect(fetch).toHaveBeenCalledWith(
		new URL("https://releases.example/latest.json"),
		expect.any(Object),
	);
	expect(result.state).toBe("fallback");
	expect(
		JSON.parse(readFileSync(join(result.path, "releases.json"), "utf8")),
	).toMatchObject({ publishedAt: null, current: data.config.fallback });
});
it("rejects invalid configuration before creating staging output", async () => {
	await expect(buildSite({}, data.directory, checkedAt)).rejects.toThrow();
	expect(readdirSync(data.directory)).toEqual([]);
});
it("leaves earlier snapshots unchanged after verification or rendering fails", async () => {
	const prior = await buildSite(empty, data.directory, checkedAt, {
		render: stubRender,
	});
	const before = inventory(prior.path),
		entries = readdirSync(data.directory);
	await expect(
		buildSite(
			{ ...data.config, fallback: null, archive: [] },
			data.directory,
			checkedAt,
			{
				reader: data.current.store,
				discover: async () => {
					throw new Error("offline");
				},
				render: stubRender,
			},
		),
	).rejects.toThrow("no fallback");
	await expect(
		buildSite(empty, data.directory, checkedAt, {
			render: async () => {
				throw new Error("Docula failed");
			},
		}),
	).rejects.toThrow("Docula failed");
	expect(readdirSync(data.directory)).toEqual(entries);
	expect(inventory(prior.path)).toEqual(before);
});
it("never replaces a completed snapshot, including competing identical builds", async () => {
	const outcomes = await Promise.allSettled(
		[1, 2].map(() =>
			buildSite(empty, data.directory, checkedAt, { render: stubRender }),
		),
	);
	const successes = outcomes.filter((result) => result.status === "fulfilled");
	expect(successes).toHaveLength(1);
	expect(
		outcomes.filter((result) => result.status === "rejected"),
	).toHaveLength(1);
	const winner = successes[0].value;
	expect(readFileSync(join(winner.path, "releases.json"), "utf8")).toBe(
		encode({
			schemaVersion: "1",
			kind: "geo-db-site-discovery",
			state: "empty",
			checkedAt,
			publishedAt: null,
			origin: null,
			current: null,
			releases: [],
		}),
	);
	expect(readdirSync(data.directory)).toHaveLength(2);
	expect(realpathSync(winner.path)).toContain(".site-");
});
/** Serve a completed snapshot over HTTPS, as its deployment would. */
const deploy = (site: string) =>
	vi
		.spyOn(globalThis, "fetch")
		.mockImplementation(
			async (url) =>
				new Response(
					readFileSync(join(site, new URL(String(url)).pathname.slice(1))),
				),
		);
it("continues the published site, keeping every release page it published", async () => {
	const first = await buildSite(
		{ ...data.config, archive: [], fallback: null },
		data.directory,
		checkedAt,
		{
			reader: data.current.store,
			discover: async () => pointer(data.prior),
			render: stubRender,
		},
	);
	const fetch = deploy(first.path);
	const continuing = {
		...data.config,
		publishedSite: "https://geo-db.org/",
		archive: [],
		fallback: null,
	};
	const second = await buildSite(continuing, data.directory, checkedAt, {
		reader: data.current.store,
		discover: async () => pointer(data.current),
		render: stubRender,
	});
	expect(fetch.mock.calls.map(([url]) => String(url))).toEqual([
		"https://geo-db.org/snapshot.json",
		"https://geo-db.org/releases.json",
	]);
	const index = JSON.parse(
		readFileSync(join(second.path, "releases.json"), "utf8"),
	);
	expect(index.current).toEqual(commit(data.current));
	expect(
		index.releases.map(
			({ releaseId, manifestSha256 }: Record<string, string>) => ({
				releaseId,
				manifestSha256,
			}),
		),
	).toEqual([commit(data.current), commit(data.prior)]);
	const kept = inventory(second.path).map((file) => file.path);
	const pages = inventory(first.path)
		.map((file) => file.path)
		.filter((path) => path.endsWith(".html"));
	expect(pages).toContain(`${index.releases[1].path}index.html`);
	for (const page of pages) expect(kept).toContain(page);
	expect(
		readFileSync(join(first.path, "reports/index.html"), "utf8"),
	).toContain("This page shows selected releases.");
	expect(
		readFileSync(join(second.path, "reports/index.html"), "utf8"),
	).toContain("all releases available when we built this page");
	// A failed latest check keeps the published site, rather than replacing
	// its current release with an older one.
	const entries = readdirSync(data.directory);
	await expect(
		buildSite(continuing, data.directory, checkedAt, {
			reader: data.current.store,
			discover: async () => {
				throw new Error("offline");
			},
			render: stubRender,
		}),
	).rejects.toThrow(
		"Latest release could not be verified, so the published site is kept as it is",
	);
	expect(readdirSync(data.directory)).toEqual(entries);
});
it("refuses to drop a page the published site serves, unless a redirect page answers it", async () => {
	const config = {
		...empty,
		siteUrl: "https://geo-db.org/database/",
		publishedSite: "https://geo-db.org/database/",
	};
	const published = async () => ({
		releases: [],
		pages: ["index.html", "docs/install/index.html"],
	});
	await expect(
		buildSite(config, data.directory, checkedAt, {
			published: async () => {
				throw new Error("Published snapshot.json unavailable (HTTP 503)");
			},
			render: stubRender,
		}),
	).rejects.toThrow("HTTP 503");
	await expect(
		buildSite(config, data.directory, checkedAt, {
			published,
			render: stubRender,
		}),
	).rejects.toThrow(
		"This build would remove 1 page(s) the published site serves: docs/install/index.html",
	);
	expect(readdirSync(data.directory)).toEqual([]);
	const result = await buildSite(config, data.directory, checkedAt, {
		published,
		render: stubRender,
		register: {
			...publishedPages,
			redirects: { "/docs/install/": "/docs/getting-started/" },
		},
	});
	const redirect = readFileSync(
		join(result.path, "docs/install/index.html"),
		"utf8",
	);
	expect(redirect).toContain(
		'<meta http-equiv="refresh" content="0; url=/database/docs/getting-started/">',
	);
	expect(redirect).toContain(
		'<link rel="canonical" href="https://geo-db.org/database/docs/getting-started/">',
	);
	const sitemap = readFileSync(join(result.path, "sitemap.xml"), "utf8");
	expect(sitemap).toContain(
		"<loc>https://geo-db.org/database/docs/getting-started/</loc>",
	);
	expect(sitemap).not.toContain("install");
	expect(
		JSON.parse(readFileSync(join(result.path, "snapshot.json"), "utf8")).files,
	).toContainEqual(
		expect.objectContaining({ path: "docs/install/index.html" }),
	);
});
it("refuses to install a build that drops a registered page or adds an unregistered one", async () => {
	await expect(
		buildSite(empty, data.directory, checkedAt, {
			render: stubRender,
			register: {
				...publishedPages,
				pages: [...publishedPages.pages, "/docs/faq/"],
			},
		}),
	).rejects.toThrow("Registered pages were not generated: /docs/faq/.");
	await expect(
		buildSite(empty, data.directory, checkedAt, {
			render: stubRender,
			register: {
				...publishedPages,
				pages: publishedPages.pages.filter((page) => page !== "/docs/privacy/"),
			},
		}),
	).rejects.toThrow("Generated pages are not registered: /docs/privacy/.");
	expect(readdirSync(data.directory)).toEqual([]);
});
