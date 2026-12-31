import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const commands = vi.hoisted(() => ({
	runAtlasImport: vi.fn(),
	runBenchmarkApproval: vi.fn(),
	runIndependenceTest: vi.fn(),
}));
vi.mock("../../../src/validate/quality/atlas-command.js", () => commands);
let directory: string;
let originalArgs: string[];
let originalCode: typeof process.exitCode;
const run = (...args: string[]) => {
	process.argv = ["node", "atlas-benchmark.ts", ...args];
	return import("../../../scripts/atlas-benchmark.js");
};
beforeEach(() => {
	vi.resetModules();
	vi.resetAllMocks();
	directory = mkdtempSync(join(tmpdir(), "atlas-cli-test-"));
	originalArgs = process.argv;
	originalCode = process.exitCode;
	process.exitCode = undefined;
	writeFileSync(join(directory, "config.json"), '{"fixture":true}');
	vi.spyOn(console, "log").mockImplementation(() => {});
	vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
	process.argv = originalArgs;
	process.exitCode = originalCode;
	vi.restoreAllMocks();
	rmSync(directory, { recursive: true, force: true });
});

it.each([[], ["import"], ["toString", "a"], ["import", "a", "extra"]])(
	"rejects invalid arguments %#",
	async (...args) => {
		await expect(run(...args)).rejects.toThrow("Usage:");
	},
);
it.each([
	["import", "runAtlasImport"],
	["approve", "runBenchmarkApproval"],
	["independence", "runIndependenceTest"],
] as const)(
	"runs only the command %s and shows its result",
	async (name, key) => {
		commands[key].mockResolvedValue({ kept: 3 });
		await run(name, join(directory, "config.json"));
		expect(commands[key]).toHaveBeenCalledWith({ fixture: true });
		const calls = Object.values(commands).flatMap((mock) => mock.mock.calls);
		expect(calls).toHaveLength(1);
		expect(console.log).toHaveBeenCalledWith('{\n  "kept": 3\n}');
		expect(process.exitCode).toBeUndefined();
	},
);
it("gives a failing exit status if the command fails", async () => {
	commands.runAtlasImport.mockRejectedValue(new Error("HTTP 503"));
	await run("import", join(directory, "config.json"));
	expect(process.exitCode).toBe(1);
	expect(console.error).toHaveBeenCalledWith(
		expect.objectContaining({ message: "HTTP 503" }),
	);
});
