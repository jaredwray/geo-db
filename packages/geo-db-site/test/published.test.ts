import { afterEach, expect, it, vi } from "vitest";
import { encode, sha256 } from "../src/files.js";
import { readPublishedSite } from "../src/published.js";

afterEach(() => vi.unstubAllGlobals());
const pin = { releaseId: "2026-09-20.1.1", manifestSha256: "a".repeat(64) };
const releases = encode({
	schemaVersion: "1",
	kind: "geo-db-site-discovery",
	state: "latest",
	checkedAt: "2026-09-22T17:00:00Z",
	publishedAt: "2026-09-22T16:00:00Z",
	origin: "https://download.example/",
	current: pin,
	releases: [
		{
			...pin,
			path: `reports/releases/${pin.releaseId}.${pin.manifestSha256}/`,
		},
	],
});
const files = (index = releases) => [
	{ path: "docs/updates/index.html", sha256: "b".repeat(64), bytes: 1 },
	{ path: "index.html", sha256: "c".repeat(64), bytes: 1 },
	{ path: "releases.json", sha256: sha256(index), bytes: index.length },
	{
		path: `reports/releases/${pin.releaseId}.${pin.manifestSha256}/index.html`,
		sha256: "d".repeat(64),
		bytes: 1,
	},
	{ path: "sitemap.xml", sha256: "e".repeat(64), bytes: 1 },
];
/** Serve `published` by file name, as a deployed site would. */
function serve(published: Record<string, string | Response>) {
	const fetch = vi.fn(async (url: URL, _init?: RequestInit) => {
		const body = published[url.pathname.slice(1)];
		return body instanceof Response
			? body
			: new Response(body ?? "missing", { status: body ? 200 : 404 });
	});
	vi.stubGlobal("fetch", fetch);
	return fetch;
}

it("reads the release pins and page paths of one published snapshot, uncached and unredirected", async () => {
	const fetch = serve({
		"snapshot.json": encode({ schemaVersion: "1", files: files() }),
		"releases.json": releases,
	});
	await expect(readPublishedSite("https://geo-db.org/")).resolves.toEqual({
		releases: [pin],
		pages: [
			"docs/updates/index.html",
			"index.html",
			`reports/releases/${pin.releaseId}.${pin.manifestSha256}/index.html`,
		],
	});
	expect(fetch.mock.calls.map(([url]) => url.href)).toEqual([
		"https://geo-db.org/snapshot.json",
		"https://geo-db.org/releases.json",
	]);
	expect(fetch).toHaveBeenCalledWith(
		expect.any(URL),
		expect.objectContaining({
			redirect: "manual",
			cache: "no-store",
			signal: expect.any(AbortSignal),
			headers: {
				"accept-encoding": "identity",
				"cache-control": "no-cache, no-store",
			},
		}),
	);
});

it("reads a published site served below its host's root", async () => {
	const index = encode({
		schemaVersion: "1",
		kind: "geo-db-site-discovery",
		releases: [],
	});
	const fetch = serve({
		"preview/snapshot.json": encode({
			schemaVersion: "1",
			files: files(index).slice(1, 3),
		}),
		"preview/releases.json": index,
	});
	await expect(
		readPublishedSite("https://geo-db.org/preview/"),
	).resolves.toEqual({ releases: [], pages: ["index.html"] });
	expect(fetch.mock.calls.map(([url]) => url.href)).toEqual([
		"https://geo-db.org/preview/snapshot.json",
		"https://geo-db.org/preview/releases.json",
	]);
});

it.each([
	["a different releases.json", { "releases.json": encode({}) }],
	[
		"a snapshot without releases.json",
		{
			"snapshot.json": encode({
				schemaVersion: "1",
				files: files().filter((file) => file.path !== "releases.json"),
			}),
		},
	],
])(
	"refuses %s, which another deployment may have served",
	async (_, change) => {
		serve({
			"snapshot.json": encode({ schemaVersion: "1", files: files() }),
			"releases.json": releases,
			...change,
		});
		await expect(readPublishedSite("https://geo-db.org/")).rejects.toThrow(
			"The published releases.json is not the one its snapshot.json lists; build again once the deployment is complete",
		);
	},
);

it.each([
	["snapshot.json", {}, "Published snapshot.json unavailable (HTTP 404)"],
	[
		"releases.json",
		{ "snapshot.json": encode({ schemaVersion: "1", files: files() }) },
		"Published releases.json unavailable (HTTP 404)",
	],
	[
		"snapshot.json",
		{ "snapshot.json": new Response("x".repeat(8 * 1024 ** 2 + 1)) },
		"Published snapshot.json exceeds 8388608 bytes",
	],
])("fails when the published %s cannot be read", async (_, site, message) => {
	serve(site);
	await expect(readPublishedSite("https://geo-db.org/")).rejects.toThrow(
		message,
	);
});

it.each([
	[
		"a snapshot from another schema",
		{ schemaVersion: "2", files: [] },
		releases,
	],
	["a snapshot that is not JSON", "{", releases],
	[
		"a release index of another kind",
		{
			schemaVersion: "1",
			files: files(
				encode({ schemaVersion: "1", kind: "report", releases: [] }),
			),
		},
		encode({ schemaVersion: "1", kind: "report", releases: [] }),
	],
	[
		"a release without a valid pin",
		{
			schemaVersion: "1",
			files: files(
				encode({
					schemaVersion: "1",
					kind: "geo-db-site-discovery",
					releases: [{ releaseId: pin.releaseId, manifestSha256: "short" }],
				}),
			),
		},
		encode({
			schemaVersion: "1",
			kind: "geo-db-site-discovery",
			releases: [{ releaseId: pin.releaseId, manifestSha256: "short" }],
		}),
	],
])("rejects %s", async (_, snapshot, index) => {
	serve({
		"snapshot.json": typeof snapshot === "string" ? snapshot : encode(snapshot),
		"releases.json": index,
	});
	await expect(readPublishedSite("https://geo-db.org/")).rejects.toThrow();
});

it("rejects an unsafe published site before fetching", async () => {
	const fetch = serve({});
	await expect(readPublishedSite("http://geo-db.org/")).rejects.toThrow(
		"HTTPS",
	);
	expect(fetch).not.toHaveBeenCalled();
});
