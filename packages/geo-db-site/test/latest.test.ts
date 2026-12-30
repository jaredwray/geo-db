import { afterEach, expect, it, vi } from "vitest";
import { fetchLatest } from "../src/latest.js";

afterEach(() => vi.unstubAllGlobals());
const value = {
	schemaVersion: "2",
	publicationId: "test",
	releaseId: "2026-09-20.1.1",
	publishedAt: "2026-09-21T00:00:00Z",
	order: { createdAt: "2026-09-20T00:00:00Z", runId: "1", runAttempt: "1" },
	manifestKey: "releases/2026-09-20.1.1/manifest.json",
	manifestSha256: "a".repeat(64),
	previousReleaseId: null,
	action: "publish",
	reason: null,
};
it("fetches uncached same-origin bounded discovery without redirects", async () => {
	const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify(value)));
	vi.stubGlobal("fetch", fetch);
	await expect(
		fetchLatest("https://download.example/prefix/"),
	).resolves.toEqual(value);
	expect(fetch).toHaveBeenCalledWith(
		new URL("https://download.example/prefix/latest.json"),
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
it.each([404, 503, 204])(
	"rejects unavailable/bodyless discovery (HTTP %s)",
	async (status) => {
		vi.stubGlobal(
			"fetch",
			vi
				.fn()
				.mockResolvedValue(
					new Response(status === 204 ? null : "missing", { status }),
				),
		);
		await expect(fetchLatest("https://download.example/")).rejects.toThrow(
			"unavailable",
		);
	},
);
it.each(["{", "{}", "x".repeat(16385), new Uint8Array([255])])(
	"rejects malformed or excessive discovery bytes",
	async (body) => {
		vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(body)));
		await expect(fetchLatest("https://download.example/")).rejects.toThrow();
	},
);
it("propagates transport failures and rejects unsafe origins before fetching", async () => {
	const fetch = vi.fn().mockRejectedValue(new Error("timeout"));
	vi.stubGlobal("fetch", fetch);
	await expect(fetchLatest("http://download.example/")).rejects.toThrow(
		"HTTPS",
	);
	expect(fetch).not.toHaveBeenCalled();
	await expect(fetchLatest("https://download.example/")).rejects.toThrow(
		"timeout",
	);
});
it.each(["not-a-date", "2026-02-30T00:00:00Z"])(
	"rejects an invalid publication timestamp at the discovery boundary: %s",
	async (publishedAt) => {
		vi.stubGlobal(
			"fetch",
			vi
				.fn()
				.mockResolvedValue(
					new Response(JSON.stringify({ ...value, publishedAt })),
				),
		);
		await expect(fetchLatest("https://download.example/")).rejects.toThrow(
			"Invalid ISO datetime",
		);
	},
);
