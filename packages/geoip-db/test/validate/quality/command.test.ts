import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { snapshotFile } from "../../../src/sources/snapshot.js";
import { runQualityReport } from "../../../src/validate/quality/command.js";
import * as readers from "../../../src/validate/quality/database.js";
import { fixture } from "../../export/fixture.js";
import { benchmark, policy } from "./fixtures.js";

vi.mock("node:fs", async (importOriginal) => {
	const actual = await importOriginal<typeof import("node:fs")>();
	return {
		...actual,
		mkdtempSync: vi.fn(actual.mkdtempSync),
		rmSync: vi.fn(actual.rmSync),
		writeFileSync: vi.fn(actual.writeFileSync),
	};
});
const actualFs = await vi.importActual<typeof import("node:fs")>("node:fs");
let directory: string;
let options: {
	releaseId: string;
	assessedAt: string;
	outputDirectory: string;
	candidate: { path: string; sha256: string; bytes: number };
	benchmark: { path: string; sha256: string; bytes: number };
	policy: { path: string; sha256: string; bytes: number };
	baseline: { path: string; sha256: string; bytes: number } | null;
};
const diagnostic = vi.fn();
async function pin(path: string) {
	const { sha256, bytes } = await snapshotFile(path);
	return { path, sha256, bytes };
}
beforeEach(async () => {
	vi.mocked(fs.mkdtempSync)
		.mockReset()
		.mockImplementation(actualFs.mkdtempSync);
	vi.mocked(fs.rmSync).mockReset().mockImplementation(actualFs.rmSync);
	vi.mocked(fs.writeFileSync)
		.mockReset()
		.mockImplementation(actualFs.writeFileSync);
	directory = fs.mkdtempSync(join(tmpdir(), "quality-command-test-"));
	const candidate = await fixture(directory);
	const baseline = join(directory, "baseline.sqlite");
	fs.copyFileSync(candidate.path, baseline);
	const db = new Database(baseline);
	db.prepare(
		"UPDATE release_metadata SET value='previous-release' WHERE key='releaseId'",
	).run();
	db.close();
	const benchmarkPath = join(directory, "benchmark.json"),
		policyPath = join(directory, "policy.json");
	fs.writeFileSync(benchmarkPath, JSON.stringify(benchmark()));
	fs.writeFileSync(policyPath, JSON.stringify(policy()));
	options = {
		releaseId: "test-export",
		assessedAt: "2026-09-20T00:00:00Z",
		candidate: await pin(candidate.path),
		baseline: await pin(baseline),
		benchmark: await pin(benchmarkPath),
		policy: await pin(policyPath),
		outputDirectory: join(directory, "report"),
	};
	vi.clearAllMocks();
});
afterEach(() => {
	const workspaces = vi
		.mocked(fs.mkdtempSync)
		.mock.results.filter((result) => result.type === "return")
		.map((result) => result.value as string);
	vi.restoreAllMocks();
	for (const workspace of workspaces)
		actualFs.rmSync(workspace, { recursive: true, force: true });
	actualFs.rmSync(directory, { recursive: true, force: true });
});
const saved = () =>
	JSON.parse(
		fs.readFileSync(join(options.outputDirectory, "quality.json"), "utf8"),
	);

describe("frozen benchmark report command", () => {
	it("scores real fixture SQLite, binds every input, removes private copies, and saves JSON last", async () => {
		const result = await runQualityReport(options, diagnostic);
		expect(result.verdict).toBe("pass");
		expect(saved()).toEqual(result);
		expect(saved().inputs).toEqual({
			candidateSha256: options.candidate.sha256,
			benchmarkSha256: options.benchmark.sha256,
			policySha256: options.policy.sha256,
			baselineSha256: options.baseline?.sha256,
		});
		expect(diagnostic).not.toHaveBeenCalled();
		expect(
			vi.mocked(fs.writeFileSync).mock.calls.map((call) => String(call[0])),
		).toEqual([
			join(options.outputDirectory, "quality.html"),
			join(options.outputDirectory, "quality.json"),
		]);
		const workspace = vi.mocked(fs.mkdtempSync).mock.results[0].value;
		expect(fs.existsSync(workspace)).toBe(false);
		const output = fs.readFileSync(
			join(options.outputDirectory, "quality.html"),
			"utf8",
		);
		for (const secret of [directory, "fixture-reviewer", "1.0.0.1", "34.05223"])
			expect(output).not.toContain(secret);
	});
	it("reproduces the report from identical pinned bytes and assessment time", async () => {
		await runQualityReport(options, diagnostic);
		const first = fs.readFileSync(
			join(options.outputDirectory, "quality.json"),
		);
		options.outputDirectory = join(directory, "repeat");
		await runQualityReport(options, diagnostic);
		expect(
			fs.readFileSync(join(options.outputDirectory, "quality.json")),
		).toEqual(first);
	});
	it("uses frozen copies even if original files are changed after snapshotting", async () => {
		const original = readers.openQualityDatabase;
		vi.spyOn(readers, "openQualityDatabase").mockImplementationOnce((path) => {
			fs.writeFileSync(options.candidate.path, "changed");
			fs.writeFileSync(options.benchmark.path, "changed");
			fs.writeFileSync(options.policy.path, "changed");
			return original(path);
		});
		expect((await runQualityReport(options, diagnostic)).verdict).toBe("pass");
	});
	it.each(["candidate", "benchmark", "policy", "baseline"] as const)(
		"fails a changed %s pin and saves a public error without private diagnostics",
		async (name) => {
			const input = options[name] as NonNullable<typeof options.baseline>;
			input.sha256 = "0".repeat(64);
			const result = await runQualityReport(options, diagnostic);
			expect(result).toMatchObject({
				kind: "benchmark-quality-error",
				verdict: "fail",
			});
			expect(diagnostic).toHaveBeenCalledWith(
				`Pinned ${name} digest or size mismatch`,
			);
			expect(saved()).toEqual(result);
			expect(JSON.stringify(result)).not.toContain(directory);
		},
	);
	it("checks byte size independently of a correct hash", async () => {
		options.candidate.bytes++;
		expect((await runQualityReport(options, diagnostic)).verdict).toBe("fail");
		expect(diagnostic).toHaveBeenCalledWith(
			"Pinned candidate digest or size mismatch",
		);
	});
	it("persists incomplete results for a missing required baseline", async () => {
		options.baseline = null;
		expect((await runQualityReport(options, diagnostic)).verdict).toBe(
			"incomplete",
		);
		expect(saved().inputs.baselineSha256).toBeNull();
	});
	it("persists failed quality gates as complete assessment reports", async () => {
		const db = new Database(options.candidate.path);
		db.exec("UPDATE locations SET city='Wrong city'");
		db.close();
		options.candidate = await pin(options.candidate.path);
		expect(await runQualityReport(options, diagnostic)).toMatchObject({
			kind: "benchmark-quality",
			verdict: "fail",
		});
		expect(diagnostic).not.toHaveBeenCalled();
	});
	it.each(["current", "baseline"])(
		"rejects the wrong %s release identity",
		async (which) => {
			if (which === "current") options.releaseId = "wrong-release";
			else {
				const path = (options.baseline as NonNullable<typeof options.baseline>)
					.path;
				fs.copyFileSync(options.candidate.path, path);
				options.baseline = await pin(path);
			}
			expect((await runQualityReport(options, diagnostic)).verdict).toBe(
				"fail",
			);
			expect(diagnostic).toHaveBeenCalledWith(
				which === "current"
					? "Candidate release identity mismatch"
					: "Baseline must be a different release",
			);
		},
	);
	it.each(["candidate", "benchmark", "policy", "baseline"] as const)(
		"rejects corrupt %s content with a matching pin",
		async (name) => {
			const input = options[name] as NonNullable<typeof options.baseline>;
			fs.writeFileSync(input.path, "invalid bytes");
			options[name] = await pin(input.path);
			expect(await runQualityReport(options, diagnostic)).toMatchObject({
				kind: "benchmark-quality-error",
				verdict: "fail",
			});
		},
	);
	it("rejects missing files and preserves diagnostics privately", async () => {
		options.candidate.path = join(directory, "private-missing");
		const result = await runQualityReport(options, diagnostic);
		expect(result.verdict).toBe("fail");
		expect(diagnostic.mock.calls[0][0]).toContain("private-missing");
		expect(JSON.stringify(result)).not.toContain("private-missing");
	});
	it("does not turn a failed lookup into a scored miss", async () => {
		const original = readers.openQualityDatabase;
		vi.spyOn(readers, "openQualityDatabase").mockImplementationOnce((path) => ({
			...original(path),
			lookup: () => {
				throw new Error("private row failure");
			},
		}));
		const result = await runQualityReport(options, diagnostic);
		expect(result).toMatchObject({
			kind: "benchmark-quality-error",
			verdict: "fail",
		});
		expect(JSON.stringify(result)).not.toContain("private row failure");
	});
	it("saves a failure if private workspace allocation fails", async () => {
		vi.mocked(fs.mkdtempSync).mockImplementationOnce(() => {
			throw new Error("private workspace unavailable");
		});
		expect((await runQualityReport(options, diagnostic)).verdict).toBe("fail");
		expect(diagnostic).toHaveBeenCalledWith("private workspace unavailable");
	});
	it("fails the command if closing a reader fails", async () => {
		const original = readers.openQualityDatabase;
		vi.spyOn(readers, "openQualityDatabase").mockImplementationOnce((path) => {
			const reader = original(path);
			return {
				...reader,
				close: () => {
					reader.close();
					throw new Error("private close error");
				},
			};
		});
		expect((await runQualityReport(options, diagnostic)).verdict).toBe("fail");
		expect(diagnostic).toHaveBeenCalledWith("private close error");
	});
	it("keeps cleanup failures private and blocks success", async () => {
		vi.mocked(fs.rmSync).mockImplementationOnce(() => {
			throw new Error("private cleanup error");
		});
		expect((await runQualityReport(options, diagnostic)).verdict).toBe("fail");
		expect(diagnostic).toHaveBeenCalledWith("private cleanup error");
		expect(JSON.stringify(saved())).not.toContain("private cleanup error");
	});
	it.each(["quality.html", "quality.json"])(
		"fails when %s cannot be written and leaves no JSON completion record",
		async (target) => {
			vi.mocked(fs.writeFileSync).mockImplementation((path, ...args) => {
				if (String(path).endsWith(target))
					throw new Error("report write denied");
				return actualFs.writeFileSync(path, ...args);
			});
			await expect(runQualityReport(options, diagnostic)).rejects.toThrow(
				"report write denied",
			);
			expect(fs.existsSync(join(options.outputDirectory, "quality.json"))).toBe(
				false,
			);
		},
	);
	it("refuses existing output directories and malformed pins", async () => {
		fs.mkdirSync(options.outputDirectory);
		await expect(runQualityReport(options, diagnostic)).rejects.toThrow(
			"EEXIST",
		);
		await expect(
			runQualityReport(
				{ ...options, policy: { ...options.policy, bytes: 1024 * 1024 + 1 } },
				diagnostic,
			),
		).rejects.toThrow();
	});
});
