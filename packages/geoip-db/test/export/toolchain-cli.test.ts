import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("node:child_process", () => ({ execFileSync: vi.fn() }));
vi.mock("node:fs", () => ({ mkdirSync: vi.fn(), readFileSync: vi.fn() }));
const argv = process.argv;
beforeEach(() => {
	vi.resetModules();
	vi.clearAllMocks();
	vi.mocked(execFileSync).mockImplementation((command, args) => {
		if (command === "go" && args?.[0] === "version")
			return "go version go1.26.12 linux/amd64";
		if (command === "gofmt") return "";
		return Buffer.alloc(0);
	});
	vi.mocked(readFileSync).mockReturnValue("mode: set\nmain.go:1.1,2.1 1 1\n");
	process.argv = ["node", "exporter-toolchain.mjs", "test"];
});
afterEach(() => {
	process.argv = argv;
});
it("checks formatting, vet, complete Go coverage, and builds with the pinned environment", async () => {
	await import("../../scripts/exporter-toolchain.mjs");
	expect(execFileSync).toHaveBeenCalledWith(
		"go",
		["vet", "./..."],
		expect.objectContaining({
			env: expect.objectContaining({ GOTOOLCHAIN: "local", CGO_ENABLED: "0" }),
		}),
	);
	expect(execFileSync).toHaveBeenLastCalledWith(
		"go",
		expect.arrayContaining(["build", "-mod=readonly", "-trimpath"]),
		expect.any(Object),
	);
	expect(mkdirSync).toHaveBeenCalled();
});
it("build mode skips test-only commands", async () => {
	process.argv[2] = "build";
	await import("../../scripts/exporter-toolchain.mjs");
	expect(execFileSync).toHaveBeenCalledTimes(2);
	expect(readFileSync).not.toHaveBeenCalled();
});
it("rejects an unpinned Go version before building", async () => {
	vi.mocked(execFileSync).mockReturnValueOnce(
		"go version go1.25.0 linux/amd64",
	);
	await expect(import("../../scripts/exporter-toolchain.mjs")).rejects.toThrow(
		"requires Go 1.26.12",
	);
	expect(mkdirSync).not.toHaveBeenCalled();
});
it("rejects unformatted Go source", async () => {
	vi.mocked(execFileSync)
		.mockReturnValueOnce("go version go1.26.12 linux/amd64")
		.mockReturnValueOnce("main.go\n");
	await expect(import("../../scripts/exporter-toolchain.mjs")).rejects.toThrow(
		"Run gofmt on: main.go",
	);
	expect(execFileSync).toHaveBeenCalledTimes(2);
});
it("rejects any uncovered Go block before building", async () => {
	vi.mocked(readFileSync).mockReturnValue(
		"mode: set\nmain.go:1.1,2.1 1 0\nmain.go:3.1,4.1 1 1\n",
	);
	await expect(import("../../scripts/exporter-toolchain.mjs")).rejects.toThrow(
		"coverage is below 100%",
	);
	expect(execFileSync).not.toHaveBeenCalledWith(
		"go",
		expect.arrayContaining(["build"]),
		expect.anything(),
	);
});
