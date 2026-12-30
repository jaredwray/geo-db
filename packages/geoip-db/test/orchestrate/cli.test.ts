import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ build: vi.fn(), stage: vi.fn() }));
vi.mock("../../src/orchestrate/command.js", () => ({
	runBuildCommand: mocks.build,
}));
vi.mock("../../src/orchestrate/stage.js", async (original) => ({
	...(await original<typeof import("../../src/orchestrate/stage.js")>()),
	executeBuildStage: mocks.stage,
}));
let directory: string, args: string[], exitCode: typeof process.exitCode;
beforeEach(() => {
	vi.resetModules();
	vi.resetAllMocks();
	directory = mkdtempSync(join(tmpdir(), "build-cli-"));
	args = process.argv;
	exitCode = process.exitCode;
	process.exitCode = undefined;
	writeFileSync(join(directory, "input.json"), '{"fixture":true}');
	vi.spyOn(console, "log").mockImplementation(() => {});
	vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
	process.argv = args;
	process.exitCode = exitCode;
	vi.restoreAllMocks();
	rmSync(directory, { recursive: true, force: true });
});
it.each([[], ["a", "b"]])(
	"rejects build CLI arguments %j",
	async (...extra) => {
		process.argv = ["node", "build-release.ts", ...extra];
		await expect(import("../../scripts/build-release.js")).rejects.toThrow(
			"Usage:",
		);
	},
);
it.each(["ready", "failed"])(
	"prints build outcomes and returns the %s status",
	async (status) => {
		process.argv = ["node", "build-release.ts", join(directory, "input.json")];
		mocks.build.mockImplementation(async (_, __, diagnostic) => {
			diagnostic("private diagnostic");
			return { status };
		});
		await import("../../scripts/build-release.js");
		expect(process.exitCode).toBe(status === "ready" ? 0 : 1);
		expect(console.log).toHaveBeenCalledWith(JSON.stringify({ status }));
		expect(console.error).toHaveBeenCalledWith("private diagnostic");
	},
);
it("reports a build command rejection", async () => {
	process.argv = ["node", "build-release.ts", join(directory, "input.json")];
	mocks.build.mockRejectedValue(new Error("failed"));
	await import("../../scripts/build-release.js");
	expect(process.exitCode).toBe(1);
	expect(console.error).toHaveBeenCalledWith("failed");
});
it.each([
	{ args: [] },
	{ args: ["sqlite"] },
	{ args: ["sqlite", "input"] },
	{ args: ["sqlite", "input", "output", "extra"] },
])("rejects stage arguments %#", async ({ args }) => {
	process.argv = ["node", "build-stage.ts", ...args];
	await expect(import("../../scripts/build-stage.js")).rejects.toThrow(
		"Usage:",
	);
});
it("writes a child result only after successful completion", async () => {
	process.argv = [
		"node",
		"build-stage.ts",
		"sqlite",
		join(directory, "input.json"),
		join(directory, "result.json"),
	];
	mocks.stage.mockResolvedValue({ completed: true });
	await import("../../scripts/build-stage.js");
	expect(
		JSON.parse(readFileSync(join(directory, "result.json"), "utf8")),
	).toEqual({ completed: true });
	expect(mocks.stage).toHaveBeenCalledWith("sqlite", { fixture: true });
});
it.each(["stage", "json", "worker", "existing-result"])(
	"fails closed on child %s failure",
	async (failure) => {
		process.argv = [
			"node",
			"build-stage.ts",
			failure === "stage" ? "unknown" : "sqlite",
			join(directory, "input.json"),
			join(directory, "result.json"),
		];
		if (failure === "json") writeFileSync(join(directory, "input.json"), "{");
		if (failure === "worker")
			mocks.stage.mockRejectedValue(new Error("worker failed"));
		else mocks.stage.mockResolvedValue({ completed: true });
		if (failure === "existing-result")
			writeFileSync(join(directory, "result.json"), "original");
		await import("../../scripts/build-stage.js");
		expect(process.exitCode).toBe(1);
	},
);
