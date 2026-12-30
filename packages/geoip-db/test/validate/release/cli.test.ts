import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const run = vi.hoisted(() => vi.fn());
vi.mock("../../../src/validate/release/command.js", () => ({
	runReleaseValidation: run,
}));
let directory: string;
let originalArgs: string[];
let originalCode: typeof process.exitCode;
beforeEach(() => {
	vi.resetModules();
	vi.clearAllMocks();
	directory = mkdtempSync(join(tmpdir(), "release-cli-test-"));
	originalArgs = process.argv;
	originalCode = process.exitCode;
	process.exitCode = undefined;
	process.argv = [
		"node",
		"validate-release.ts",
		join(directory, "config.json"),
	];
	writeFileSync(process.argv[2], JSON.stringify({ fixture: true }));
	vi.spyOn(console, "log").mockImplementation(() => {});
	vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
	process.argv = originalArgs;
	process.exitCode = originalCode;
	vi.restoreAllMocks();
	rmSync(directory, { recursive: true, force: true });
});

it.each([{ args: [] }, { args: ["a", "extra"] }])(
	"rejects invalid arguments %#",
	async ({ args }) => {
		process.argv = ["node", "validate-release.ts", ...args];
		await expect(
			import("../../../scripts/validate-release.js"),
		).rejects.toThrow("Usage:");
		expect(run).not.toHaveBeenCalled();
	},
);
it.each(["pass", "fail", "incomplete"])(
	"returns a failing exit status unless the report passes (%s)",
	async (verdict) => {
		run.mockImplementation(async (input, diagnostic) => {
			expect(input).toEqual({ fixture: true });
			diagnostic("private diagnostic");
			return { verdict };
		});
		await import("../../../scripts/validate-release.js");
		expect(process.exitCode).toBe(verdict === "pass" ? 0 : 1);
		expect(console.log).toHaveBeenCalledWith(`Release validation: ${verdict}`);
		expect(console.error).toHaveBeenCalledWith("private diagnostic");
	},
);
it("fails on command/report-write errors", async () => {
	run.mockRejectedValue(new Error("write failed"));
	await import("../../../scripts/validate-release.js");
	expect(process.exitCode).toBe(1);
	expect(console.error).toHaveBeenCalledWith(
		expect.objectContaining({ message: "write failed" }),
	);
});
it("fails on malformed configuration", async () => {
	writeFileSync(process.argv[2], "bad json");
	await import("../../../scripts/validate-release.js");
	expect(process.exitCode).toBe(1);
	expect(run).not.toHaveBeenCalled();
});
