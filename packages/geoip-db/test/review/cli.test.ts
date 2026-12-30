import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const run = vi.hoisted(() => vi.fn());
vi.mock("../../src/review/command.js", () => ({ runPlaceReview: run }));
let directory: string;
let originalArgs: string[];
let originalCode: typeof process.exitCode;
beforeEach(() => {
	vi.resetModules();
	vi.clearAllMocks();
	directory = mkdtempSync(join(tmpdir(), "review-cli-"));
	writeFileSync(
		join(directory, "config.json"),
		JSON.stringify({ fixture: true }),
	);
	writeFileSync(join(directory, "packets.jsonl"), "packet lines\n");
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
const args = (...extra: string[]) => [
	...extra,
	join(directory, "config.json"),
	join(directory, "packets.jsonl"),
	join(directory, "results.jsonl"),
];

it.each([
	[[]],
	[["config.json", "packets.jsonl"]],
	[["--replay", "config.json", "packets.jsonl"]],
	[["config.json", "packets.jsonl", "out.jsonl", "extra"]],
])("rejects invalid arguments %j", async (given) => {
	process.argv = ["node", "review-places.ts", ...given];
	await expect(import("../../scripts/review-places.js")).rejects.toThrow(
		"Usage: pnpm review:places",
	);
	expect(run).not.toHaveBeenCalled();
});

it.each([
	[false, []],
	[true, ["--replay"]],
])("runs a review (replay %s) and prints its summary", async (replay, flag) => {
	process.argv = ["node", "review-places.ts", ...args(...flag)];
	run.mockResolvedValue({ packets: 1 });
	await import("../../scripts/review-places.js");
	expect(run).toHaveBeenCalledWith({
		config: { fixture: true },
		packets: "packet lines\n",
		output: join(directory, "results.jsonl"),
		replay,
	});
	expect(console.log).toHaveBeenCalledWith('{"packets":1}');
	expect(process.exitCode).toBe(0);
});

it("reports a failed review with a failing exit status", async () => {
	process.argv = ["node", "review-places.ts", ...args()];
	run.mockRejectedValue(new Error("Set OPENAI_API_KEY to call openai"));
	await import("../../scripts/review-places.js");
	expect(console.error).toHaveBeenCalledWith(
		new Error("Set OPENAI_API_KEY to call openai"),
	);
	expect(console.log).not.toHaveBeenCalled();
	expect(process.exitCode).toBe(1);
});
