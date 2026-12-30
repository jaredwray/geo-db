import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ run: vi.fn() }));
vi.mock("../../src/execution/command.js", () => ({
	runExecutionCommand: mocks.run,
}));
let args: string[], exitCode: typeof process.exitCode, root: string;
beforeEach(() => {
	vi.resetModules();
	root = mkdtempSync(join(tmpdir(), "execution-cli-"));
	args = process.argv;
	exitCode = process.exitCode;
	process.exitCode = undefined;
	vi.spyOn(console, "error").mockImplementation(() => {});
	vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
	process.argv = args;
	process.exitCode = exitCode;
	vi.restoreAllMocks();
	vi.unstubAllEnvs();
	vi.resetAllMocks();
	rmSync(root, { recursive: true, force: true });
});
it.each([[], ["build", "extra"]])("rejects arguments %j", async (...extra) => {
	process.argv = ["node", "run-execution.ts", ...extra];
	await expect(import("../../scripts/run-execution.js")).rejects.toThrow(
		"Usage:",
	);
});
it.each([true, false])(
	"prints completion and sets exit status for ok=%s",
	async (ok) => {
		process.argv = ["node", "run-execution.ts", "build"];
		if (ok) vi.stubEnv("GEO_DB_RESULT_PATH", join(root, "result.json"));
		mocks.run.mockImplementation(async (_, __, ___, diagnostic) => {
			diagnostic("private diagnostic");
			return { ok };
		});
		await import("../../scripts/run-execution.js");
		expect(process.exitCode).toBe(ok ? 0 : 1);
		expect(console.error).toHaveBeenCalledWith("private diagnostic");
		if (ok)
			expect(
				JSON.parse(readFileSync(join(root, "result.json"), "utf8")),
			).toEqual({ ok });
	},
);
it("reports command failure", async () => {
	process.argv = ["node", "run-execution.ts", "build"];
	mocks.run.mockRejectedValue(new Error("failed"));
	await import("../../scripts/run-execution.js");
	expect(process.exitCode).toBe(1);
	expect(console.error).toHaveBeenCalledWith("failed");
});
