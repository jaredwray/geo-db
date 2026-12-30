import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cacheOriginPath, downloadToFile } from "../src/download.js";

const TEST_DIR = path.resolve(import.meta.dirname, "../.test-data");

describe("downloadToFile", () => {
	it("keeps the old destination visible until the replacement stream completes", async () => {
		const destPath = path.join(TEST_DIR, "atomic.txt");
		writeFileSync(destPath, "old complete content");
		let finish!: () => void;
		const stream = new ReadableStream({
			start(controller) {
				controller.enqueue(new TextEncoder().encode("new complete content"));
				finish = () => controller.close();
			},
		});
		vi.stubGlobal(
			"fetch",
			vi.fn().mockResolvedValue({ ok: true, body: stream }),
		);
		const pending = downloadToFile("https://example.com/data", destPath, {
			force: true,
		});
		await vi.waitFor(() => expect(readdirSync(TEST_DIR).length).toBe(2));
		expect(readFileSync(destPath, "utf8")).toBe("old complete content");
		finish();
		await pending;
		expect(readFileSync(destPath, "utf8")).toBe("new complete content");
		expect(readdirSync(TEST_DIR)).toEqual(["atomic.txt", "atomic.txt.url"]);
		expect(readFileSync(cacheOriginPath(destPath), "utf8")).toBe(
			"https://example.com/data\n",
		);
	});
	it("downloads again instead of relabelling a cached file from another URL", async () => {
		const destPath = path.join(TEST_DIR, "allCountries.zip");
		writeFileSync(destPath, "mirror content");
		writeFileSync(
			cacheOriginPath(destPath),
			"https://mirror.example.com/allCountries.zip\n",
		);
		const stream = new ReadableStream({
			start(controller) {
				controller.enqueue(new TextEncoder().encode("upstream content"));
				controller.close();
			},
		});
		const mockFetch = vi.fn().mockResolvedValue({ ok: true, body: stream });
		vi.stubGlobal("fetch", mockFetch);
		await downloadToFile(
			"https://user:secret@example.com/allCountries.zip?token=abc",
			destPath,
		);
		expect(mockFetch).toHaveBeenCalledWith(
			"https://user:secret@example.com/allCountries.zip?token=abc",
		);
		expect(readFileSync(destPath, "utf8")).toBe("upstream content");
		// Credentials are never written beside the cache or printed.
		expect(readFileSync(cacheOriginPath(destPath), "utf8")).toBe(
			"https://example.com/allCountries.zip\n",
		);
	});
	it("reuses a cached file that came from the same URL", async () => {
		const destPath = path.join(TEST_DIR, "allCountries.zip");
		writeFileSync(destPath, "cached content");
		writeFileSync(
			cacheOriginPath(destPath),
			"https://example.com/allCountries.zip\n",
		);
		const mockFetch = vi.fn();
		vi.stubGlobal("fetch", mockFetch);
		await downloadToFile(
			"https://example.com/allCountries.zip?token=other",
			destPath,
		);
		expect(mockFetch).not.toHaveBeenCalled();
		expect(readFileSync(destPath, "utf8")).toBe("cached content");
	});
	it("preserves a cached file and cleans staging after a failed replacement stream", async () => {
		const destPath = path.join(TEST_DIR, "preserved.txt");
		writeFileSync(destPath, "old complete content");
		const stream = new ReadableStream({
			start(controller) {
				controller.enqueue(new TextEncoder().encode("partial"));
				controller.error(new Error("broken stream"));
			},
		});
		vi.stubGlobal(
			"fetch",
			vi.fn().mockResolvedValue({ ok: true, body: stream }),
		);
		await expect(
			downloadToFile("https://example.com/data", destPath, {
				force: true,
				retries: 1,
			}),
		).rejects.toThrow("broken stream");
		expect(readFileSync(destPath, "utf8")).toBe("old complete content");
		expect(readdirSync(TEST_DIR)).toEqual(["preserved.txt"]);
	});
	it("preserves a cached file when the server rejects a forced refresh", async () => {
		const destPath = path.join(TEST_DIR, "cached.txt");
		writeFileSync(destPath, "cached content");
		vi.stubGlobal(
			"fetch",
			vi.fn().mockResolvedValue({ ok: false, status: 503 }),
		);
		await expect(
			downloadToFile("https://example.com/data", destPath, {
				force: true,
				retries: 1,
			}),
		).rejects.toThrow("HTTP 503");
		expect(readFileSync(destPath, "utf8")).toBe("cached content");
		expect(readdirSync(TEST_DIR)).toEqual(["cached.txt"]);
	});
	beforeEach(() => {
		mkdirSync(TEST_DIR, { recursive: true });
		vi.clearAllMocks();
	});

	afterEach(() => {
		rmSync(TEST_DIR, { recursive: true, force: true });
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
	});

	it("should download a file to disk", async () => {
		const content = "hello world";
		const encoder = new TextEncoder();
		const webStream = new ReadableStream({
			start(controller) {
				controller.enqueue(encoder.encode(content));
				controller.close();
			},
		});

		vi.stubGlobal(
			"fetch",
			vi.fn().mockResolvedValue({
				ok: true,
				body: webStream,
			}),
		);

		const destPath = path.join(TEST_DIR, "test.txt");
		const result = await downloadToFile(
			"https://example.com/test.txt",
			destPath,
		);

		expect(result).toBe(destPath);
		expect(existsSync(destPath)).toBe(true);
		expect(readFileSync(destPath, "utf-8")).toBe(content);
	});

	it("should skip download when file already exists", async () => {
		const destPath = path.join(TEST_DIR, "existing.txt");
		const { writeFileSync } = await import("node:fs");
		writeFileSync(destPath, "cached content");

		const mockFetch = vi.fn();
		vi.stubGlobal("fetch", mockFetch);

		const result = await downloadToFile(
			"https://example.com/existing.txt",
			destPath,
		);

		expect(result).toBe(destPath);
		expect(mockFetch).not.toHaveBeenCalled();
		expect(readFileSync(destPath, "utf-8")).toBe("cached content");
		// A file placed in the cache by hand is adopted for the URL that first uses it.
		expect(readFileSync(cacheOriginPath(destPath), "utf-8")).toBe(
			"https://example.com/existing.txt\n",
		);
	});

	it("should re-download when force is true", async () => {
		const destPath = path.join(TEST_DIR, "forced.txt");
		const { writeFileSync } = await import("node:fs");
		writeFileSync(destPath, "old content");

		const newContent = "new content";
		const encoder = new TextEncoder();
		const webStream = new ReadableStream({
			start(controller) {
				controller.enqueue(encoder.encode(newContent));
				controller.close();
			},
		});

		vi.stubGlobal(
			"fetch",
			vi.fn().mockResolvedValue({
				ok: true,
				body: webStream,
			}),
		);

		const result = await downloadToFile(
			"https://example.com/forced.txt",
			destPath,
			{ force: true },
		);

		expect(result).toBe(destPath);
		expect(readFileSync(destPath, "utf-8")).toBe(newContent);
	});

	it("should create parent directories", async () => {
		const content = "nested";
		const encoder = new TextEncoder();
		const webStream = new ReadableStream({
			start(controller) {
				controller.enqueue(encoder.encode(content));
				controller.close();
			},
		});

		vi.stubGlobal(
			"fetch",
			vi.fn().mockResolvedValue({
				ok: true,
				body: webStream,
			}),
		);

		const destPath = path.join(TEST_DIR, "a", "b", "c", "nested.txt");
		await downloadToFile("https://example.com/nested.txt", destPath);

		expect(existsSync(destPath)).toBe(true);
		expect(readFileSync(destPath, "utf-8")).toBe(content);
	});

	it("should retry on fetch failure", async () => {
		vi.useFakeTimers();
		const content = "retry success";
		const encoder = new TextEncoder();

		const mockFetch = vi
			.fn()
			.mockRejectedValueOnce(new Error("Connection reset"))
			.mockResolvedValueOnce({
				ok: true,
				body: new ReadableStream({
					start(controller) {
						controller.enqueue(encoder.encode(content));
						controller.close();
					},
				}),
			});
		vi.stubGlobal("fetch", mockFetch);

		const destPath = path.join(TEST_DIR, "retry.txt");
		const promise = downloadToFile("https://example.com/retry.txt", destPath);
		await vi.advanceTimersByTimeAsync(5000);
		const result = await promise;

		expect(result).toBe(destPath);
		expect(mockFetch).toHaveBeenCalledTimes(2);
		expect(readFileSync(destPath, "utf-8")).toBe(content);
		vi.useRealTimers();
	});

	it("should throw after all retries exhausted", async () => {
		vi.useFakeTimers();
		vi.stubGlobal(
			"fetch",
			vi.fn().mockRejectedValue(new Error("Network error")),
		);

		const destPath = path.join(TEST_DIR, "fail.txt");
		const promise = downloadToFile("https://example.com/fail.txt", destPath);
		promise.catch(() => {});
		await vi.advanceTimersByTimeAsync(10_000);

		await expect(promise).rejects.toThrow("Network error");
		expect(existsSync(destPath)).toBe(false);
		vi.useRealTimers();
	});

	it("should throw on HTTP error status", async () => {
		vi.useFakeTimers();
		vi.stubGlobal(
			"fetch",
			vi.fn().mockResolvedValue({
				ok: false,
				status: 404,
			}),
		);

		const destPath = path.join(TEST_DIR, "notfound.txt");
		const promise = downloadToFile(
			"https://example.com/notfound.txt",
			destPath,
		);
		promise.catch(() => {});
		await vi.advanceTimersByTimeAsync(10_000);

		await expect(promise).rejects.toThrow("HTTP 404");
		vi.useRealTimers();
	});

	it("should throw on null response body", async () => {
		vi.useFakeTimers();
		vi.stubGlobal(
			"fetch",
			vi.fn().mockResolvedValue({
				ok: true,
				body: null,
			}),
		);

		const destPath = path.join(TEST_DIR, "nobody.txt");
		const promise = downloadToFile("https://example.com/nobody.txt", destPath);
		promise.catch(() => {});
		await vi.advanceTimersByTimeAsync(10_000);

		await expect(promise).rejects.toThrow("null");
		vi.useRealTimers();
	});

	it("should clean up partial file on failure", async () => {
		vi.useFakeTimers();
		const webStream = new ReadableStream({
			start(controller) {
				controller.enqueue(new TextEncoder().encode("partial"));
				controller.error(new Error("Stream error"));
			},
		});

		vi.stubGlobal(
			"fetch",
			vi.fn().mockResolvedValue({
				ok: true,
				body: webStream,
			}),
		);

		const destPath = path.join(TEST_DIR, "partial.txt");
		const promise = downloadToFile(
			"https://example.com/partial.txt",
			destPath,
			{ retries: 1 },
		);
		promise.catch(() => {});
		await vi.advanceTimersByTimeAsync(10_000);

		await expect(promise).rejects.toThrow();
		expect(existsSync(destPath)).toBe(false);
		vi.useRealTimers();
	});

	it("should handle non-Error throws", async () => {
		vi.useFakeTimers();
		vi.stubGlobal("fetch", vi.fn().mockRejectedValue("string error"));

		const destPath = path.join(TEST_DIR, "strerr.txt");
		const promise = downloadToFile("https://example.com/strerr.txt", destPath, {
			retries: 1,
		});
		promise.catch(() => {});
		await vi.advanceTimersByTimeAsync(10_000);

		await expect(promise).rejects.toBe("string error");
		vi.useRealTimers();
	});
});
