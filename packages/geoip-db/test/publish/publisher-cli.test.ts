import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const run = vi.hoisted(() => vi.fn());
vi.mock("../../src/publish/command.js", () => ({ runPublisherCommand: run }));
let directory: string, args: string[], code: typeof process.exitCode;
beforeEach(() => {
	vi.resetModules();
	vi.resetAllMocks();
	directory = mkdtempSync(join(tmpdir(), "publisher-cli-"));
	args = process.argv;
	code = process.exitCode;
	process.exitCode = undefined;
	process.argv = ["node", "publish-release.ts", join(directory, "config.json")];
	writeFileSync(process.argv[2], JSON.stringify({ config: "fixture" }));
	vi.spyOn(console, "log").mockImplementation(() => {});
	vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
	process.argv = args;
	process.exitCode = code;
	vi.restoreAllMocks();
	rmSync(directory, { recursive: true, force: true });
});
it.each([{ args: [] }, { args: ["a", "b"] }])(
	"rejects invalid arguments %#",
	async ({ args }) => {
		process.argv = ["node", "publish-release.ts", ...args];
		await expect(import("../../scripts/publish-release.js")).rejects.toThrow(
			"Usage:",
		);
	},
);
it.each([
	null,
	{ state: "cancelled" },
	{ outcome: "published" },
	{ outcome: "archived" },
])(
	"prints the durable result and distinguishes archived conflicts: %j",
	async (result) => {
		run.mockResolvedValue(result);
		await import("../../scripts/publish-release.js");
		expect(run).toHaveBeenCalledWith({ config: "fixture" }, process.env);
		expect(console.log).toHaveBeenCalledWith(JSON.stringify(result));
		expect(process.exitCode).toBe(result?.outcome === "archived" ? 2 : 0);
	},
);
it("returns failure on a publication error", async () => {
	run.mockRejectedValue(new Error("failed"));
	await import("../../scripts/publish-release.js");
	expect(process.exitCode).toBe(1);
	expect(console.error).toHaveBeenCalledWith("failed");
});
it("rejects malformed local JSON without running the publisher", async () => {
	writeFileSync(process.argv[2], "{");
	await import("../../scripts/publish-release.js");
	expect(process.exitCode).toBe(1);
	expect(run).not.toHaveBeenCalled();
});
