import * as fs from "node:fs";
import { cpus, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { defaultReleaseSources } from "../../src/sources/archive.js";

const calls = vi.hoisted(() => ({ sqlite: vi.fn(), exporter: vi.fn() }));
vi.mock("../../src/release/sqlite.js", () => ({
	buildPublicSQLite: calls.sqlite,
}));
vi.mock("../../src/export/build.js", () => ({
	exportPublicDatabase: calls.exporter,
}));
vi.mock("node:fs", async (original) => {
	const actual = await original<typeof import("node:fs")>();
	return {
		...actual,
		readFileSync: vi.fn(actual.readFileSync),
		statSync: vi.fn(actual.statSync),
	};
});
vi.mock("node:os", async (original) => ({
	...(await original<typeof import("node:os")>()),
	cpus: vi.fn(() => [{ model: "test CPU" }]),
}));
const actualFs = await vi.importActual<typeof import("node:fs")>("node:fs");
const argv = process.argv;
const exitCode = process.exitCode;
let directory: string;
let sample: () => void;
const fetchMock = vi.fn();
beforeEach(() => {
	vi.resetModules();
	vi.clearAllMocks();
	directory = fs.mkdtempSync(join(tmpdir(), "profile-cli-"));
	process.exitCode = undefined;
	process.argv = ["node", "profile-export.ts", "acquire", directory];
	vi.spyOn(console, "log").mockImplementation(() => {});
	vi.spyOn(console, "error").mockImplementation(() => {});
	vi.spyOn(globalThis, "setInterval").mockImplementation((callback) => {
		sample = callback as () => void;
		return 1 as unknown as NodeJS.Timeout;
	});
	vi.spyOn(globalThis, "clearInterval").mockImplementation(() => {});
	vi.mocked(cpus).mockReturnValue([{ model: "test CPU" }] as ReturnType<
		typeof cpus
	>);
	vi.mocked(fs.statSync).mockImplementation(actualFs.statSync);
	vi.mocked(fs.readFileSync).mockImplementation(((path, options) => {
		const name = String(path);
		if (!name.startsWith("/proc/")) return actualFs.readFileSync(path, options);
		if (name.includes("/456/")) throw new Error("process ended");
		if (name.endsWith("/status"))
			return name.includes("/123/") ? "no RSS" : "VmRSS: 100 kB\n";
		return name.includes("/123/") ? "" : "123 456";
	}) as typeof fs.readFileSync);
	calls.sqlite.mockResolvedValue({
		sha256: "a".repeat(64),
		bytes: 123,
		path: "candidate.sqlite",
	});
	calls.exporter.mockResolvedValue({ verified: true });
	fetchMock.mockReset().mockImplementation(async () => {
		sample();
		return new Response("raw", {
			headers:
				fetchMock.mock.calls.length % 2
					? {
							"content-length": "3",
							"last-modified": "Sat, 19 Sep 2026 00:00:00 GMT",
							etag: "snapshot",
						}
					: {},
		});
	});
	vi.stubGlobal("fetch", fetchMock);
	vi.stubEnv("GOMEMLIMIT", undefined);
});
afterEach(() => {
	process.argv = argv;
	process.exitCode = exitCode;
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	vi.unstubAllEnvs();
	fs.rmSync(directory, { recursive: true, force: true });
});
function report() {
	const file = fs
		.readdirSync(directory)
		.find((name) => /-profile-\d+\.json$/.test(name)) as string;
	return JSON.parse(actualFs.readFileSync(join(directory, file), "utf8"));
}
function archive() {
	const sourceArchive = {
		schemaVersion: "1",
		releaseId: "test-profile",
		definitionSha256: "a".repeat(64),
		createdAt: "2026-09-19T00:00:00Z",
		sources: defaultReleaseSources(new Date("2026-09-19")).map(
			({ format, ...source }) => ({
				format,
				key: `sources/${source.id}/${"a".repeat(64)}/original`,
				source: {
					...source,
					sha256: "a".repeat(64),
					bytes: 3,
					retrievedAt: "2026-09-19T00:00:00Z",
					checkedAt: "2026-09-19T00:00:00Z",
					lastModified: null,
					httpEtag: null,
				},
			}),
		),
	};
	fs.writeFileSync(
		join(directory, "sources.json"),
		JSON.stringify(sourceArchive),
	);
	return sourceArchive;
}
it.each([["acquire"], ["invalid", "directory"]])(
	"rejects invalid profile arguments %j",
	async (...args) => {
		process.argv = ["node", "profile-export.ts", ...args];
		await expect(import("../../scripts/profile-export.ts")).rejects.toThrow(
			"Usage:",
		);
		expect(fetchMock).not.toHaveBeenCalled();
	},
);
it("seals fresh source bytes and reports sampled RSS and nested scratch usage", async () => {
	fs.mkdirSync(join(directory, "nested"));
	fs.writeFileSync(join(directory, "nested", "scratch"), "scratch");
	await import("../../scripts/profile-export.ts");
	const saved = JSON.parse(
		actualFs.readFileSync(join(directory, "sources.json"), "utf8"),
	);
	expect(saved.sources).toHaveLength(5);
	expect(saved.sources[0].source).toMatchObject({
		bytes: 3,
		lastModified: "2026-09-19T00:00:00.000Z",
		httpEtag: "snapshot",
	});
	expect(saved.sources[1].source).toMatchObject({
		lastModified: null,
		httpEtag: null,
	});
	expect(report()).toMatchObject({
		stage: "acquire",
		failure: null,
		peakProcessTreeRssBytes: 102400,
		samples: 6,
		cpu: "test CPU",
		goMemoryLimit: null,
	});
	expect(report().peakScratchBytes).toBeGreaterThan(19);
	expect(process.exitCode).toBeUndefined();
});
it("does not reacquire an already sealed archive", async () => {
	archive();
	await import("../../scripts/profile-export.ts");
	expect(fetchMock).not.toHaveBeenCalled();
	expect(report().failure).toContain("already sealed");
	expect(process.exitCode).toBe(1);
});
it.each([
	[new Response("unavailable", { status: 503 }), "HTTP 503"],
	[new Response(null), "HTTP 200"],
	[new Response("raw", { headers: { "content-length": "4" } }), "Truncated"],
])("retains failed intake evidence %j", async (response, message) => {
	fetchMock.mockResolvedValue(response);
	await import("../../scripts/profile-export.ts");
	expect(report().failure).toContain(message);
	expect(process.exitCode).toBe(1);
	expect(fs.existsSync(join(directory, "sources.json"))).toBe(false);
});
it("handles non-Error failures, missing CPU metadata, and files removed during sampling", async () => {
	fs.writeFileSync(join(directory, "vanishes"), "x");
	vi.mocked(fs.statSync).mockImplementation(() => {
		throw new Error("file gone");
	});
	vi.mocked(cpus).mockReturnValue([]);
	fetchMock.mockRejectedValue("network unavailable");
	await import("../../scripts/profile-export.ts");
	expect(report()).toMatchObject({
		failure: "network unavailable",
		peakScratchBytes: 0,
	});
	expect(report()).not.toHaveProperty("cpu");
});
it("builds SQLite from frozen local source paths and seals the candidate result", async () => {
	const frozen = archive();
	process.argv[2] = "sqlite";
	await import("../../scripts/profile-export.ts");
	expect(calls.sqlite).toHaveBeenCalledWith({
		releaseId: frozen.releaseId,
		archive: frozen,
		files: Object.fromEntries(
			frozen.sources.map(({ source }) => [
				source.id,
				join(directory, source.id),
			]),
		),
		outputPath: join(directory, "canonical.sqlite"),
	});
	expect(
		JSON.parse(
			actualFs.readFileSync(join(directory, "candidate.json"), "utf8"),
		),
	).toMatchObject({ sha256: "a".repeat(64), bytes: 123 });
	expect(report().failure).toBeNull();
	expect(fetchMock).not.toHaveBeenCalled();
});
it("exports the frozen candidate with a frozen epoch into a fresh directory", async () => {
	vi.stubEnv("GOMEMLIMIT", "2GiB");
	const frozen = archive();
	const candidate = {
		path: "canonical.sqlite",
		sha256: "a".repeat(64),
		bytes: 123,
	};
	fs.writeFileSync(
		join(directory, "candidate.json"),
		JSON.stringify(candidate),
	);
	process.argv[2] = "export";
	await import("../../scripts/profile-export.ts");
	expect(calls.exporter).toHaveBeenCalledWith({
		releaseId: frozen.releaseId,
		buildEpoch: Date.parse(frozen.createdAt) / 1000,
		sqlite: candidate,
		outputDirectory: expect.stringContaining(join(directory, "export-")),
	});
	expect(console.log).toHaveBeenCalledWith(
		expect.stringContaining('"verified": true'),
	);
	expect(report().failure).toBeNull();
	expect(report().goMemoryLimit).toBe("2GiB");
	expect(fetchMock).not.toHaveBeenCalled();
});
