import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const run = vi.hoisted(() => vi.fn());
vi.mock("../../src/reporting/build.js", () => ({ buildReleaseReports: run }));
let directory: string,
	originalArgs: string[],
	originalCode: typeof process.exitCode;
const config = {
	origin: "https://releases.example/",
	releases: [],
	featuredReleaseId: null,
	outputDirectory: "/trusted/output",
};
beforeEach(() => {
	vi.resetModules();
	vi.clearAllMocks();
	directory = mkdtempSync(join(tmpdir(), "report-cli-"));
	originalArgs = process.argv;
	originalCode = process.exitCode;
	process.argv = ["node", "report-release.ts", join(directory, "config.json")];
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
it.each([[], ["one", "extra"]])(
	"rejects invalid argument list %j",
	async (...args) => {
		process.argv = ["node", "report-release.ts", ...args];
		await expect(import("../../scripts/report-release.js")).rejects.toThrow(
			"Usage:",
		);
		expect(run).not.toHaveBeenCalled();
	},
);
it("routes validated configuration to the read-only report builder", async () => {
	const result = {
		path: "/trusted/output/reports.hash",
		snapshotSha256: "a".repeat(64),
		releases: 0,
	};
	run.mockResolvedValue(result);
	await import("../../scripts/report-release.js");
	expect(run).toHaveBeenCalledWith(
		expect.objectContaining({ get: expect.any(Function) }),
		config,
	);
	expect(console.log).toHaveBeenCalledWith(JSON.stringify(result));
	expect(process.exitCode).toBe(0);
});
it("fails without a success message when report verification fails", async () => {
	run.mockRejectedValue(new Error("bad pin"));
	await import("../../scripts/report-release.js");
	expect(console.log).not.toHaveBeenCalled();
	expect(process.exitCode).toBe(1);
});
it.each(["{", "{}"])("rejects malformed config %s", async (value) => {
	writeFileSync(process.argv[2], value);
	await import("../../scripts/report-release.js");
	expect(run).not.toHaveBeenCalled();
	expect(process.exitCode).toBe(1);
});
