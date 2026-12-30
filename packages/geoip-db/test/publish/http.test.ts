import { afterEach, expect, it, vi } from "vitest";
import { HttpReleaseReader } from "../../src/publish/http.js";

afterEach(() => vi.unstubAllGlobals());
const key = "releases/2026-09-20.123.1/manifest.json";
it.each([
	"http://example.com/",
	"https://user@example.com/",
	"https://:secret@example.com/",
	"https://example.com/?query=1",
	"https://example.com/#fragment",
	"https://example.com/prefix",
	"not a URL",
])("rejects an unsafe or ambiguous origin: %s", (origin) => {
	expect(() => new HttpReleaseReader(origin)).toThrow();
});
it.each([
	"../private",
	"https://other.example/data",
	"releases/id/../data",
	"latest.json",
])("rejects non-release key %s", async (key) => {
	const fetch = vi.fn();
	vi.stubGlobal("fetch", fetch);
	await expect(
		new HttpReleaseReader("https://example.com/").get(key),
	).rejects.toThrow();
	expect(fetch).not.toHaveBeenCalled();
});
it("streams exact bytes from the configured prefix, disabling redirects and requesting uncached identity encoding", async () => {
	const bytes = Buffer.from([0, 255, 128]);
	const fetch = vi
		.fn()
		.mockResolvedValue(new Response(bytes, { headers: { etag: '"opaque"' } }));
	vi.stubGlobal("fetch", fetch);
	const object = await new HttpReleaseReader(
		"https://example.com/downloads/",
	).get(key);
	const chunks: Buffer[] = [];
	if (object) for await (const chunk of object.body) chunks.push(chunk);
	expect(Buffer.concat(chunks)).toEqual(bytes);
	expect(object?.etag).toBe('"opaque"');
	expect(fetch).toHaveBeenCalledWith(
		new URL(`https://example.com/downloads/${key}`),
		{
			redirect: "manual",
			cache: "no-store",
			headers: {
				"accept-encoding": "identity",
				"cache-control": "no-cache, no-store",
			},
			signal: expect.any(AbortSignal),
		},
	);
});
it.each([404, 302, 403, 500])(
	"cancels failed HTTP %s response bodies",
	async (status) => {
		const response = new Response("failure", { status });
		const cancel = vi.spyOn(response.body as ReadableStream, "cancel");
		vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response));
		const result = new HttpReleaseReader("https://example.com/").get(key);
		if (status === 404) await expect(result).resolves.toBeUndefined();
		else await expect(result).rejects.toThrow(`HTTP ${status}`);
		expect(cancel).toHaveBeenCalled();
	},
);
it("handles a failed response with no body", async () => {
	vi.stubGlobal(
		"fetch",
		vi.fn().mockResolvedValue(new Response(null, { status: 404 })),
	);
	await expect(
		new HttpReleaseReader("https://example.com/").get(key),
	).resolves.toBeUndefined();
});
it.each(["body", "etag"])(
	"rejects a successful response missing its %s",
	async (missing) => {
		const response = new Response(missing === "body" ? null : "data", {
			headers: missing === "etag" ? {} : { etag: "opaque" },
		});
		vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response));
		await expect(
			new HttpReleaseReader("https://example.com/").get(key),
		).rejects.toThrow("body or ETag");
		expect(response.body?.locked ?? false).toBe(false);
	},
);
it("propagates redirects, timeouts, and network errors from fetch", async () => {
	vi.stubGlobal(
		"fetch",
		vi.fn().mockRejectedValue(new Error("redirect refused")),
	);
	await expect(
		new HttpReleaseReader("https://example.com/").get(key),
	).rejects.toThrow("redirect refused");
});
