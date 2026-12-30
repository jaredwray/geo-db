import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { encode } from "../../geoip-db/src/publish/records.js";
import { updateReleaseIndex } from "../../geoip-db/src/publish/release-index.js";
import { renderHome } from "../src/home.js";
import worker from "../src/worker/index.js";
import { checkedAt, empty, fixtures, pointer } from "./fixtures.js";

const data = fixtures();
const origin = "https://releases.example/";
const staticHome = `<html><h1>Home</h1>${renderHome(empty, { state: "empty", checkedAt, current: null, publishedAt: null, reports: [] })}</html>`;
let saved: Map<string, { body: string; expires: number }>;
let fetched: string[];
let failure: number | undefined;

/** Publish the prior release and then the current release, as the publisher does. */
async function publish(name: "prior" | "current") {
	const { store } = data.current;
	const value = { ...pointer(data[name]), publicationId: name };
	store.set("latest.json", encode(value));
	await updateReleaseIndex(store, value, null);
	return value;
}
const folder = (pin: { releaseId: string; manifestSha256: string }) =>
	`/reports/releases/${pin.releaseId}.${pin.manifestSha256}/`;
const get = (path: string, init?: RequestInit) =>
	worker.fetch(new Request(`https://geo-db.org${path}`, init), {
		RELEASE_ORIGIN: origin,
		ASSETS: {
			fetch: async (request) =>
				new URL(request.url).pathname === "/"
					? new Response(staticHome, {
							headers: {
								"content-type": "text/html; charset=utf-8",
								"content-security-policy": "default-src 'none'",
								etag: '"static"',
							},
						})
					: new Response("static file", { status: 404 }),
		},
	});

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
it("shows a new release on the home page without a deployment, within five minutes", async () => {
	const first = await publish("prior");
	expect(await (await get("/")).text()).toContain(first.releaseId);
	const second = await publish("current");
	expect(await (await get("/")).text()).not.toContain(second.releaseId);
	vi.advanceTimersByTime(300_000);
	const response = await get("/");
	const page = await response.text();
	expect(page).toContain("<h1>Home</h1>");
	expect(page).toContain("Latest verified release");
	expect(page).toContain(`${folder(second)}index.html`);
	expect(page).not.toContain("Downloads are not available yet");
	for (const artifact of Object.values(data.current.manifest.artifacts)) {
		expect(page).toContain(`href="${origin}${artifact.objectKey}"`);
		expect(page).toContain(artifact.sha256);
	}
	// The page keeps the policy of the static page, but not its validator.
	expect(response.headers.get("content-security-policy")).toBe(
		"default-src 'none'",
	);
	expect(response.headers.get("etag")).toBeNull();
	expect(fetched).toEqual(["index.json", "index.json"]);
});
it("lists each release and names the current one", async () => {
	const first = await publish("prior");
	const second = await publish("current");
	const page = await (await get("/reports/")).text();
	expect(page).toContain(`${second.releaseId}</a> · Featured`);
	expect(page).toContain(`${first.releaseId}</a></th>`);
});
it("verifies the release before it shows the report, and then uses its copy", async () => {
	const path = folder(await publish("current"));
	const page = await (await get(path)).text();
	expect(page).toContain("Release verification");
	const count = fetched.length;
	expect(await (await get(path)).text()).toBe(page);
	expect(fetched).toHaveLength(count);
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
it("keeps the last good list if a read fails, and tries again after one minute", async () => {
	const { releaseId } = await publish("current");
	await get("/");
	vi.advanceTimersByTime(300_000);
	failure = 500;
	expect(await (await get("/")).text()).toContain(releaseId);
	await get("/");
	expect(fetched).toHaveLength(2);
	vi.advanceTimersByTime(60_000);
	await get("/");
	expect(fetched).toHaveLength(3);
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
		expect(page).toContain("The release list is not available now");
		expect(page).not.toContain("other.example");
		expect((await get("/reports/")).status).toBe(503);
	},
);
it("sends old addresses to the page or list that replaces them", async () => {
	const path = folder(await publish("current"));
	for (const [from, to] of [
		["/releases.json", `${origin}index.json`],
		["/reports/index.json", `${origin}index.json`],
		[`${path}index.html`, `https://geo-db.org${path}`],
	])
		expect((await get(from)).headers.get("location")).toBe(to);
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
