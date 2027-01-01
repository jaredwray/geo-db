import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { releaseValidationPolicySchema } from "../../../contracts/src/index.js";

const command = vi.hoisted(() => ({ compareDatabases: vi.fn() }));
vi.mock("../../src/compare/command.js", () => command);
let directory: string;
let originalArgs: string[];
let originalCode: typeof process.exitCode;
const run = (...args: string[]) => {
	process.argv = ["node", "compare-databases.ts", ...args];
	return import("../../scripts/compare-databases.js");
};
beforeEach(() => {
	vi.resetModules();
	vi.resetAllMocks();
	directory = mkdtempSync(join(tmpdir(), "compare-cli-test-"));
	writeFileSync(join(directory, "config.json"), '{"fixture":true}');
	originalArgs = process.argv;
	originalCode = process.exitCode;
	process.exitCode = undefined;
	vi.spyOn(console, "log").mockImplementation(() => {});
	vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
	process.argv = originalArgs;
	process.exitCode = originalCode;
	vi.restoreAllMocks();
	rmSync(directory, { recursive: true, force: true });
});

it.each([[], ["a", "extra"]])(
	"rejects invalid arguments %#",
	async (...args) => {
		await expect(run(...args)).rejects.toThrow("Usage:");
	},
);
it("uses the approved policy and import rules of the weekly build", async () => {
	command.compareDatabases.mockResolvedValue({ databases: 2 });
	await run(join(directory, "config.json"));
	const [options, { settings, policy }] =
		command.compareDatabases.mock.calls[0];
	expect(options).toEqual({ fixture: true });
	expect(settings.benchmark.source).toBe("ripe-atlas");
	expect(releaseValidationPolicySchema.parse(policy).quality.review.state).toBe(
		"approved",
	);
	expect(console.log).toHaveBeenCalledWith('{\n  "databases": 2\n}');
	expect(process.exitCode).toBeUndefined();
});
it("gives a failing exit status if the comparison fails", async () => {
	command.compareDatabases.mockRejectedValue(new Error("HTTP 503"));
	await run(join(directory, "config.json"));
	expect(process.exitCode).toBe(1);
	expect(console.error).toHaveBeenCalledWith(new Error("HTTP 503"));
});
