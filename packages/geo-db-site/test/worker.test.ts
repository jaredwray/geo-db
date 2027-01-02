import { comparisonSchema } from "@geo-db/contracts";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { encode } from "../../geoip-db/src/publish/records.js";
import { updateReleaseIndex } from "../../geoip-db/src/publish/release-index.js";
import results from "../results/comparison.json";
import { renderComparison } from "../src/compare.js";
import { renderHome } from "../src/home.js";
import worker from "../src/worker/index.js";
import { checkedAt, empty, fixtures, pointer } from "./fixtures.js";

const data = fixtures();
const origin = "https://releases.example/";
const staticHome = `<html><h1>Home</h1>${renderHome(empty, { state: "empty", checkedAt, current: null, publishedAt: null, reports: [] })}</html>`;
const committed = comparisonSchema.parse(results);
const staticCompare = renderComparison("<p>COMPARISON-SUMMARY</p>", committed);
let saved: Map<string, { body: string; expires: number }>;
let fetched: string[];
let failure: number | undefined;

/** Publish the prior release and then the current release, as the publisher does. */
async function publish(name: "prior" | "current") {
	const { store } = data.current;
	const value = { ...pointer(data[name]), publicationId: name };
	store.set("latest.json", encode(value));
	await updateReleaseIndex(store, value);
	return value;
}
const folder = (pin: { releaseId: string; manifestSha256: string }) =>
	`/reports/releases/${pin.releaseId}.${pin.manifestSha256}/`;
async function get(path: string, init?: RequestInit) {
	const work: Promise<unknown>[] = [];
	const response = await worker.fetch(
		new Request(`https://geo-db.org${path}`, init),
		{
			RELEASE_ORIGIN: origin,
			ASSETS: {
				fetch: async (request) => {
					const { pathname } = new URL(request.url);
					if (pathname === "/docs/compare/") return new Response(staticCompare);
					return pathname === "/"
						? new Response(staticHome, {
								headers: {
									"content-type": "text/html; charset=utf-8",
									"content-security-policy": "default-src 'none'",
									etag: '"static"',
								},
							})
						: new Response("static file", { status: 404 });
				},
			},
		},
		{ waitUntil: (item) => work.push(item) },
	);
	await Promise.all(work);
	return response;
}

beforeEach(() => {
	vi.useFakeTimers({ toFake: ["Date"] });
	saved = new Map();
	fetched = [];
	failure = undefined;
	vi.stubGlobal("caches", {
		default: {
			match: async (key: string) => {
				const copy = saved.get(key);
				return copy && copy.expires > Date.now()
					? new Response(copy.body)
					: undefined;
			},
			put: async (key: string, response: Response) => {
				const age = response.headers
					.get("cache-control")
					?.replace("max-age=", "");
				saved.set(key, {
					body: await response.text(),
					expires: Date.now() + Number(age) * 1000,
				});
			},
		},
	});
	vi.stubGlobal("fetch", async (url: URL) => {
		const key = url.href.replace(origin, "");
		fetched.push(key);
		if (failure) return new Response("failure", { status: failure });
		const object = data.current.store.objects.get(key);
		return object
			? new Response(new Uint8Array(object.bytes), {
					headers: { etag: object.etag },
				})
			: new Response("missing", { status: 404 });
	});
	vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

it("shows the static pages before the first release", async () => {
	expect(await (await get("/")).text()).toBe(staticHome);
	expect((await get("/reports/")).status).toBe(404);
	expect(console.error).not.toHaveBeenCalled();
});
it("shows a new release on the home page as soon as the list changes", async () => {
	const first = await publish("prior");
	expect(await (await get("/")).text()).toContain(first.releaseId);
	const second = await publish("current");
	const response = await get("/");
	const page = await response.text();
	expect(page).toContain("<h1>Home</h1>");
	expect(page).toContain("Current release");
	expect(page).toContain(`${folder(second)}index.html`);
	expect(page).not.toContain("No releases yet");
	for (const artifact of Object.values(data.current.manifest.artifacts)) {
		expect(page).toContain(`href="${origin}${artifact.objectKey}"`);
		expect(page).toContain(artifact.sha256);
	}
	// The page keeps the policy of the static page, but not its validator.
	expect(response.headers.get("content-security-policy")).toBe(
		"default-src 'none'",
	);
	expect(response.headers.get("etag")).toBeNull();
});
it("lists each release and names the current one", async () => {
	const first = await publish("prior");
	const second = await publish("current");
	const page = await (await get("/reports/")).text();
	expect(page).toContain(`${second.releaseId}</a> · Current`);
	expect(page).toContain(`${first.releaseId}</a></th>`);
});
it("verifies the release before it shows the report, and then uses its copy", async () => {
	const path = folder(await publish("current"));
	const page = await (await get(path)).text();
	expect(page).toContain("Technical details");
	fetched = [];
	expect(await (await get(path)).text()).toBe(page);
	expect(fetched).toEqual(["index.json"]);
	const json = await get(`${path}report.json`);
	expect(json.headers.get("content-type")).toBe("application/json");
	expect((await json.json()).manifest.releaseId).toBe(
		data.current.manifest.releaseId,
	);
});
it("does not show or save a report that does not match its hash", async () => {
	const path = folder(await publish("current"));
	const { objectKey } = data.current.manifest.verification.artifact;
	const report = data.current.store.objects.get(objectKey)?.bytes as Buffer;
	data.current.store.set(objectKey, "{}");
	const response = await get(path);
	expect(response.status).toBe(503);
	expect(response.headers.get("retry-after")).toBe("60");
	data.current.store.set(objectKey, report);
	expect((await get(path)).status).toBe(200);
});
it("uses the last good list while a read fails, for seven days", async () => {
	const { releaseId } = await publish("current");
	await get("/");
	failure = 500;
	expect(await (await get("/")).text()).toContain(releaseId);
	vi.advanceTimersByTime(7 * 24 * 60 * 60 * 1000);
	expect(await (await get("/")).text()).toContain(
		"We couldn’t load the downloads",
	);
});
it.each(["failure", "redirect", "other server"])(
	"says that the list is not available after a %s, if it has no good copy",
	async (problem) => {
		await publish("current");
		if (problem === "failure") failure = 500;
		if (problem === "redirect") failure = 302;
		if (problem === "other server") {
			const text = data.current.store.objects
				.get("index.json")
				?.bytes.toString() as string;
			data.current.store.set(
				"index.json",
				text.replaceAll(origin, "https://other.example/"),
			);
		}
		const home = await get("/");
		expect(home.status).toBe(200);
		const page = await home.text();
		expect(page).toContain("We couldn’t load the downloads");
		expect(page).not.toContain("other.example");
		expect((await get("/reports/")).status).toBe(503);
	},
);
const comparePage = "/docs/compare/";
/** Save a comparison with a release, as the weekly build does. */
function compare(name: "prior" | "current", assessedAt: string) {
	const key = `releases/${data[name].manifest.releaseId}/comparison.json`;
	data.current.store.set(key, encode({ ...committed, assessedAt }));
	return key;
}
it("shows the comparison of the current release, or of the newest release before it", async () => {
	compare("prior", "2030-01-08T12:00:00Z");
	await publish("prior");
	await publish("current");
	expect(await (await get(comparePage)).text()).toContain("Jan 8, 2030");

	// A rollback must not show the comparison of the release that it removed.
	const current = compare("current", "2030-01-15T12:00:00Z");
	saved.clear();
	fetched = [];
	expect(await (await get(comparePage)).text()).toContain("Jan 15, 2030");
	const file = await get(`${comparePage}comparison.json`);
	expect(file.headers.get("content-type")).toBe("application/json");
	expect((await file.json()).assessedAt).toBe("2030-01-15T12:00:00Z");
	expect(fetched.filter((key) => key === current)).toHaveLength(1);
	await publish("prior");
	expect(await (await get(comparePage)).text()).toContain("Jan 8, 2030");
});
it.each(["no comparison", "a damaged comparison", "a failure"])(
	"shows the static comparison after %s",
	async (problem) => {
		await publish("current");
		const key = compare("current", "2030-01-15T12:00:00Z");
		if (problem === "no comparison") data.current.store.objects.delete(key);
		if (problem === "a damaged comparison") data.current.store.set(key, "{}");
		if (problem === "a failure") failure = 500;
		expect(await (await get(comparePage)).text()).toBe(staticCompare);
	},
);
it("sends the file address of a report to its page", async () => {
	const path = folder(await publish("current"));
	expect((await get(`${path}index.html`)).headers.get("location")).toBe(
		`https://geo-db.org${path}`,
	);
});
it("gives all other requests to the static files", async () => {
	const path = folder(await publish("current"));
	const other = path.replace(/[a-f0-9]{64}/, "0".repeat(64));
	for (const missing of [other, `${path}private.json`]) {
		const response = await get(missing);
		expect([response.status, await response.text()]).toEqual([
			404,
			"static file",
		]);
	}
	const post = await get("/", { method: "POST" });
	expect(await post.text()).toBe(staticHome);
	const head = await get("/", { method: "HEAD" });
	expect([head.status, await head.text()]).toEqual([200, ""]);
});
