import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { limits } from "./fixture.js";

const run = vi.hoisted(() => vi.fn());
vi.mock("../../src/publish/download.js", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../src/publish/download.js")>()),
	fetchRelease: run,
}));
let directory: string,
	originalArgs: string[],
	originalCode: typeof process.exitCode;
const config = {
	origin: "https://releases.example/",
	pin: { releaseId: "2026-09-20.123.1", manifestSha256: "a".repeat(64) },
	outputDirectory: "/trusted/output",
	limits,
};
beforeEach(() => {
	vi.resetModules();
	vi.clearAllMocks();
	directory = mkdtempSync(join(tmpdir(), "release-fetch-cli-"));
	originalArgs = process.argv;
	originalCode = process.exitCode;
	process.exitCode = undefined;
	process.argv = ["node", "fetch-release.ts", join(directory, "config.json")];
	writeFileSync(process.argv[2], JSON.stringify(config));
	vi.spyOn(console, "log").mockImplementation(() => {});
	vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
	process.argv = originalArgs;
	process.exitCode = originalCode;
	vi.restoreAllMocks();
	rmSync(directory, { recursive: true, force: true });
});
it.each([{ args: [] }, { args: ["one", "extra"] }])(
	"rejects invalid arguments %#",
	async ({ args }) => {
		process.argv = ["node", "fetch-release.ts", ...args];
		await expect(import("../../scripts/fetch-release.js")).rejects.toThrow(
			"Usage:",
		);
		expect(run).not.toHaveBeenCalled();
	},
);
it("passes pinned configuration to the downloader and reports the installed path", async () => {
	run.mockResolvedValue({ path: "/trusted/output/version" });
	await import("../../scripts/fetch-release.js");
	expect(run).toHaveBeenCalledWith(
		expect.objectContaining({ get: expect.any(Function) }),
		{ pin: config.pin, outputDirectory: config.outputDirectory, limits },
	);
	expect(process.exitCode).toBe(0);
	expect(console.log).toHaveBeenCalledWith(
		"Verified release installed at /trusted/output/version",
	);
});
it("returns failure and no success message when verification fails", async () => {
	run.mockRejectedValue(new Error("verification failed"));
	await import("../../scripts/fetch-release.js");
	expect(process.exitCode).toBe(1);
	expect(console.error).toHaveBeenCalledWith(
		expect.objectContaining({ message: "verification failed" }),
	);
	expect(console.log).not.toHaveBeenCalled();
});
it.each(["{", "{}"])("rejects malformed configuration %s", async (text) => {
	writeFileSync(process.argv[2], text);
	await import("../../scripts/fetch-release.js");
	expect(process.exitCode).toBe(1);
	expect(run).not.toHaveBeenCalled();
});
