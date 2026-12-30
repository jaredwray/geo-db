import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
	BuildObserver,
	processTreeRss,
	scratchBytes,
} from "../../src/orchestrate/observe.js";

vi.mock("node:fs", async (original) => ({
	...(await original<typeof import("node:fs")>()),
}));
let directory: string;
const budgets = {
	maxDurationMs: 10000,
	maxRssBytes: 8 * 1024 ** 3,
	maxScratchBytes: 1024 ** 3,
};
beforeEach(() => {
	directory = fs.mkdtempSync(join(tmpdir(), "build-observe-"));
});
afterEach(() => {
	vi.restoreAllMocks();
	vi.useRealTimers();
	fs.rmSync(directory, { recursive: true, force: true });
});
it("counts files recursively, skips symlinks, and tolerates disappeared files", () => {
	fs.mkdirSync(join(directory, "nested"));
	fs.writeFileSync(join(directory, "nested/file"), "12345");
	fs.symlinkSync("nested", join(directory, "link"));
	expect(scratchBytes(directory)).toBe(5);
	expect(scratchBytes(join(directory, "gone"))).toBe(0);
});
it("fails on unreadable scratch instead of reporting zero usage", () => {
	vi.spyOn(fs, "lstatSync").mockImplementation(() => {
		throw Object.assign(new Error("unreadable"), { code: "EACCES" });
	});
	expect(() => scratchBytes(directory)).toThrow("unreadable");
});
it("sums process descendants and tolerates exited children and missing zombie RSS", () => {
	const files: Record<string, string> = {
		"/proc/1/status": "VmRSS: 10 kB",
		"/proc/1/task/1/children": "2 3 4",
		"/proc/2/status": "VmRSS: 20 kB",
		"/proc/2/task/2/children": "",
		"/proc/4/status": "State: Z",
		"/proc/4/task/4/children": "",
	};
	vi.spyOn(fs, "readFileSync").mockImplementation((path) => {
		if (!(String(path) in files))
			throw Object.assign(new Error("gone"), { code: "ENOENT" });
		return files[String(path)];
	});
	expect(processTreeRss(1)).toBe(30 * 1024);
});
it("propagates process observation permission errors", () => {
	vi.spyOn(fs, "readFileSync").mockImplementation(() => {
		throw Object.assign(new Error("denied"), { code: "EACCES" });
	});
	expect(() => processTreeRss(1)).toThrow("denied");
});
it.each([null, undefined, "read failed", 7])(
	"preserves non-Error observation failures: %s",
	(thrown) => {
		vi.spyOn(fs, "lstatSync").mockImplementation(() => {
			throw thrown;
		});
		vi.spyOn(fs, "readFileSync").mockImplementation(() => {
			throw thrown;
		});
		for (const observe of [
			() => scratchBytes(directory),
			() => processTreeRss(1),
		]) {
			try {
				observe();
			} catch (error) {
				expect(error).toBe(thrown);
				continue;
			}
			throw new Error("Observation unexpectedly succeeded");
		}
	},
);
it("samples while work runs, keeps peaks, and stops its timer", async () => {
	vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "performance"] });
	const observer = new BuildObserver(directory, budgets);
	fs.writeFileSync(join(directory, "large"), Buffer.alloc(100));
	await vi.advanceTimersByTimeAsync(250);
	fs.rmSync(join(directory, "large"));
	const result = observer.snapshot();
	observer.close();
	expect(result.peakScratchBytes).toBe(100);
	expect(result.peakRssBytes).toBeGreaterThan(0);
	expect(result.samples).toBe(3);
	expect(result.durationMs).toBe(250);
	expect(vi.getTimerCount()).toBe(0);
});
it.each([
	["maxDurationMs", /budget: duration 2 of 1 ms$/],
	["maxRssBytes", /budget: memory \d+ of 1 bytes$/],
	["maxScratchBytes", /budget: scratch 5 of 1 bytes$/],
] as const)(
	"fails when %s is exceeded and names only that limit",
	async (key, message) => {
		vi.useFakeTimers({
			toFake: ["setInterval", "clearInterval", "performance"],
		});
		fs.writeFileSync(join(directory, "file"), "bytes");
		const observer = new BuildObserver(directory, { ...budgets, [key]: 1 });
		await vi.advanceTimersByTimeAsync(2);
		try {
			expect(() => observer.snapshot()).toThrow(message);
		} finally {
			observer.close();
		}
	},
);
it.each(["error", "missing-rss"])(
	"fails closed when resource sampling has %s",
	(mode) => {
		const spy = vi.spyOn(fs, "readFileSync").mockImplementation(() => {
			if (mode === "error") throw new Error("read failed");
			return "";
		});
		const observer = new BuildObserver(directory, budgets);
		spy.mockRestore();
		try {
			expect(() => observer.snapshot()).toThrow("observation failed");
		} finally {
			observer.close();
		}
	},
);
