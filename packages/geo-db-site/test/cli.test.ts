import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { empty } from "./fixtures.js";

const run = vi.hoisted(() => vi.fn());
vi.mock("../src/build.js", () => ({ buildSite: run }));
let directory: string,
	originalArgs: string[],
	originalCode: typeof process.exitCode;
beforeEach(() => {
	vi.resetModules();
	vi.clearAllMocks();
	directory = mkdtempSync(join(tmpdir(), "site-cli-"));
	originalArgs = process.argv;
	originalCode = process.exitCode;
	process.argv = [
		"node",
		"cli.ts",
		join(directory, "config.json"),
		join(directory, "output"),
	];
	writeFileSync(process.argv[2], JSON.stringify(empty));
	vi.spyOn(console, "log").mockImplementation(() => {});
	vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
	process.argv = originalArgs;
	process.exitCode = originalCode;
	vi.restoreAllMocks();
	rmSync(directory, { recursive: true, force: true });
});
it.each(["default", "explicit"])(
	"builds the %s config and logs only completed output",
	async (mode) => {
		if (mode === "default") process.argv = process.argv.slice(0, 2);
		run.mockResolvedValue({ path: "/trusted/snapshot", state: "empty" });
		await import("../src/cli.js");
		expect(run).toHaveBeenCalledWith(
			empty,
			expect.any(String),
			expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
		);
		expect(console.log).toHaveBeenCalledWith(
			'{"path":"/trusted/snapshot","state":"empty"}',
		);
		expect(process.exitCode).toBe(0);
	},
);
it.each(["extra", "json", "build"])(
	"fails on %s errors without a success record",
	async (kind) => {
		if (kind === "extra") process.argv.push("extra");
		if (kind === "json") writeFileSync(process.argv[2], "{");
		if (kind === "build") run.mockRejectedValue(new Error("bad pin"));
		await import("../src/cli.js");
		expect(console.log).not.toHaveBeenCalled();
		expect(console.error).toHaveBeenCalled();
		expect(process.exitCode).toBe(1);
		if (kind !== "build") expect(run).not.toHaveBeenCalled();
	},
);
