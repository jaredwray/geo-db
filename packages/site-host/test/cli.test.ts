import { afterEach, beforeEach, expect, it, vi } from "vitest";

const error = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", () => ({
	spawnSync: vi.fn(() => ({ status: 0 })),
}));

let argv: string[];
let exitCode: typeof process.exitCode;

beforeEach(() => {
	vi.resetModules();
	argv = process.argv;
	exitCode = process.exitCode;
	process.exitCode = undefined;
	vi.spyOn(console, "log").mockImplementation(() => {});
	vi.spyOn(console, "error").mockImplementation(error);
});

afterEach(() => {
	process.argv = argv;
	process.exitCode = exitCode;
	vi.restoreAllMocks();
});

it("runs a command from the process arguments", async () => {
	process.argv = ["node", "cli.ts", "hostname", "production"];
	await import("../src/cli.js");
	expect(console.log).toHaveBeenCalledWith("geo-db.org");
	expect(process.exitCode).toBeUndefined();
});

it("reports a command error and continues the process", async () => {
	process.argv = ["node", "cli.ts", "publish"];
	await import("../src/cli.js");
	expect(error).toHaveBeenCalled();
	expect(process.exitCode).toBe(1);
});
