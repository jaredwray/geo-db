import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { r2ReleaseBundleSchema } from "@geo-db/contracts";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as gzip from "../../../src/export/gzip.js";
import * as readers from "../../../src/validate/quality/database.js";
import * as changes from "../../../src/validate/release/changes.js";
import { runReleaseValidation } from "../../../src/validate/release/command.js";
import * as database from "../../../src/validate/release/database.js";
import type { ReleaseValidationOptions } from "../../../src/validate/release/inputs.js";
import { toSchema2 } from "../../export/fixture.js";
import { pin, readJson, rebind, setup, writePin } from "./fixtures.js";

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
let directory: string, options: ReleaseValidationOptions;
const diagnostic = vi.fn();
beforeEach(async () => {
	vi.mocked(fs.mkdtempSync)
		.mockReset()
		.mockImplementation(actualFs.mkdtempSync);
	vi.mocked(fs.rmSync).mockReset().mockImplementation(actualFs.rmSync);
	vi.mocked(fs.writeFileSync)
		.mockReset()
		.mockImplementation(actualFs.writeFileSync);
	vi.spyOn(console, "log").mockImplementation(() => {});
	directory = fs.mkdtempSync(join(tmpdir(), "release-command-test-"));
	options = await setup(directory);
	vi.clearAllMocks();
});
afterEach(() => {
	const workspaces = vi
		.mocked(fs.mkdtempSync)
		.mock.results.filter((result) => result.type === "return")
		.map((result) => result.value as string);
	vi.restoreAllMocks();
	for (const path of workspaces)
		actualFs.rmSync(path, { recursive: true, force: true });
	actualFs.rmSync(directory, { recursive: true, force: true });
});
const saved = () => readJson(join(options.outputDirectory, "validation.json"));
const details = () =>
	readJson(join(options.outputDirectory, "validation-details.json"));

async function rewriteBaseline(
	change: (documents: {
		manifest: ReturnType<typeof readJson>;
		report: ReturnType<typeof readJson>;
		details: ReturnType<typeof readJson>;
	}) => void,
) {
	const pins = options.baseline as NonNullable<typeof options.baseline>;
	const documents = {
		manifest: readJson(pins.manifest.path),
		report: readJson(pins.report.path),
		details: readJson(pins.details.path),
	};
	change(documents);
	pins.details = await writePin(pins.details.path, documents.details);
	const reference = documents.report.checks.find(
		(check: { id: string }) => check.id === "details-sha256",
	);
	if (reference) reference.reason = pins.details.sha256;
	pins.report = await writePin(pins.report.path, documents.report);
	documents.manifest.verification.artifact.sha256 = pins.report.sha256;
	documents.manifest.verification.artifact.bytes = pins.report.bytes;
	pins.manifest = await writePin(pins.manifest.path, documents.manifest);
}
async function addBaseline(day = "2026-09-19") {
	const folder = join(directory, "previous");
	fs.mkdirSync(folder);
	const previous = await setup(folder, day);
	const report = await runReleaseValidation(previous, diagnostic);
	if (report.verdict !== "pass")
		throw new Error(
			`Baseline fixture failed: ${JSON.stringify(diagnostic.mock.calls)}`,
		);
	const request = readJson(previous.request.path),
		archive = readJson(previous.archive.path);
	const reportPin = await pin(
		join(previous.outputDirectory, "validation.json"),
	);
	const detailsPin = await pin(
		join(previous.outputDirectory, "validation-details.json"),
	);
	const artifact = (
		name: string,
		value: { sha256: string; bytes: number },
	) => ({
		storage: "r2",
		objectKey: `releases/${request.releaseId}/${name}`,
		url: `https://example.invalid/${name}`,
		etag: "synthetic-etag",
		sha256: value.sha256,
		bytes: value.bytes,
	});
	const manifest = {
		schemaVersion: "2",
		releaseId: request.releaseId,
		order: request.order,
		build: request.build,
		requestSha256: previous.request.sha256,
		sourceSetSha256: readJson(reportPin.path).sourceSetSha256,
		candidateSha256: previous.candidate.sha256,
		sources: archive.sources.map((entry: { source: unknown }) => entry.source),
		state: "published",
		artifacts: Object.fromEntries(
			Object.entries(previous.artifacts).map(([name, value]) => [
				name,
				artifact(`${name}.bin`, value),
			]),
		),
		sourceManifest: artifact(
			"sources.json",
			await pin(join(previous.outputDirectory, "sources.json")),
		),
		notices: artifact(
			"notices.txt",
			await pin(join(previous.outputDirectory, "notices.txt")),
		),
		verification: {
			artifact: artifact("validation.json", reportPin),
			policyVersion: readJson(reportPin.path).policyVersion,
			policySha256: previous.policy.sha256,
			benchmarkSha256: previous.benchmark.sha256,
			verdict: "pass",
		},
	};
	r2ReleaseBundleSchema.parse({ manifest, report });
	options.baseline = {
		manifest: await writePin(join(folder, "manifest.json"), manifest),
		report: reportPin,
		details: detailsPin,
		candidate: previous.candidate,
	};
	const policy = readJson(options.policy.path);
	policy.quality.requireBaseline = true;
	options.policy = await writePin(options.policy.path, policy);
	await rebind(options);
	vi.clearAllMocks();
	return previous;
}

describe("release validation orchestration", () => {
	it.each([
		"configuration",
		"sourceDefinitionSha256",
		"benchmarkSha256",
		"validationPolicySha256",
	])("rejects a frozen %s configuration mismatch", async (field) => {
		const request = readJson(options.request.path);
		if (field === "configuration") request.build.configSha256 = "0".repeat(64);
		else {
			const config = readJson(options.configuration.path);
			config[field] = "0".repeat(64);
			options.configuration = await writePin(
				options.configuration.path,
				config,
			);
			request.build.configSha256 = options.configuration.sha256;
		}
		options.request = await writePin(options.request.path, request);
		expect((await runReleaseValidation(options, diagnostic)).verdict).toBe(
			"fail",
		);
		expect(diagnostic).toHaveBeenCalledWith(
			"Frozen request configuration mismatch",
		);
	});
	it.each([
		"future",
		"sqliteSchemaVersion",
		"mmdbSchemaVersion",
		"exporterVersion",
	])("rejects unsupported/future request: %s", async (field) => {
		if (field === "future") options.assessedAt = "2026-09-19T00:00:00Z";
		else {
			const request = readJson(options.request.path);
			request.build[field] = "99";
			options.request = await writePin(options.request.path, request);
		}
		expect((await runReleaseValidation(options, diagnostic)).verdict).toBe(
			"fail",
		);
		expect(diagnostic).toHaveBeenCalledWith(
			"Unsupported or future release request",
		);
	});
	it.each([
		"releaseId",
		"requestSha256",
		"candidateSha256",
		"artifactDigests",
		"future",
		"before-request",
	])("rejects build measurements for the wrong %s", async (field) => {
		const pin = options.buildMetrics as NonNullable<
				typeof options.buildMetrics
			>,
			metrics = readJson(pin.path);
		if (field === "releaseId") metrics.releaseId = "wrong";
		else if (field === "artifactDigests")
			metrics.artifactDigests.cityMmdb = "0".repeat(64);
		else if (field === "future" || field === "before-request")
			metrics.completedAt =
				field === "future" ? "2026-09-21T00:00:00Z" : "2026-09-19T00:00:00Z";
		else metrics[field] = "0".repeat(64);
		options.buildMetrics = await writePin(pin.path, metrics);
		expect((await runReleaseValidation(options, diagnostic)).verdict).toBe(
			"fail",
		);
		expect(diagnostic).toHaveBeenCalledWith("Build metrics binding mismatch");
	});
	it("never includes an uncleared source's private notice in public files", async () => {
		const archive = readJson(options.archive.path);
		archive.sources[0].source.attribution = "private source notice";
		options.archive = await writePin(options.archive.path, archive);
		expect((await runReleaseValidation(options, diagnostic)).verdict).toBe(
			"fail",
		);
		expect(readJson(join(options.outputDirectory, "sources.json")).state).toBe(
			"unavailable",
		);
		expect(
			fs.readFileSync(join(options.outputDirectory, "notices.txt"), "utf8"),
		).not.toContain("private source notice");
	});
	it.each(["manifest", "report", "details", "candidate"] as const)(
		"rejects tampered baseline %s bytes before using the claim",
		async (field) => {
			await addBaseline();
			const baseline = options.baseline as NonNullable<typeof options.baseline>;
			fs.appendFileSync(baseline[field].path, "changed");
			expect(await runReleaseValidation(options, diagnostic)).toMatchObject({
				kind: "release-validation-error",
				verdict: "fail",
			});
		},
	);
	it.each([
		"report-sha",
		"report-size",
		"same-release",
		"future-report",
		"missing-reference",
		"optional-reference",
		"details-version",
		"details-kind",
		"details-release",
		"details-time",
		"details-input",
		"details-artifact",
	])("rejects inconsistent published baseline evidence: %s", async (field) => {
		await addBaseline(field === "same-release" ? "2026-09-20" : "2026-09-19");
		const baseline = options.baseline as NonNullable<typeof options.baseline>;
		if (field === "report-sha" || field === "report-size") {
			const manifest = readJson(baseline.manifest.path);
			if (field === "report-sha")
				manifest.verification.artifact.sha256 = "0".repeat(64);
			else manifest.verification.artifact.bytes++;
			baseline.manifest = await writePin(baseline.manifest.path, manifest);
		} else if (field !== "same-release")
			await rewriteBaseline((data) => {
				if (field === "future-report")
					data.report.createdAt = "2026-09-21T02:00:00Z";
				else if (field === "missing-reference")
					data.report.checks = data.report.checks.filter(
						(check: { id: string }) => check.id !== "details-sha256",
					);
				else if (field === "optional-reference")
					data.report.checks.find(
						(check: { id: string }) => check.id === "details-sha256",
					).required = false;
				else if (field === "details-version") data.details.schemaVersion = "2";
				else if (field === "details-kind") data.details.kind = "wrong";
				else if (field === "details-release") data.details.releaseId = "wrong";
				else if (field === "details-time")
					data.details.assessedAt = "2026-09-18T00:00:00Z";
				else if (field === "details-input")
					data.details.inputs.candidate = "0".repeat(64);
				else data.details.artifacts.cityMmdb.bytes++;
			});
		expect((await runReleaseValidation(options, diagnostic)).verdict).toBe(
			"fail",
		);
		expect(diagnostic).toHaveBeenCalledWith(
			"Published baseline binding mismatch",
		);
	});
	it.each([
		"releaseId",
		"requestSha256",
		"candidateSha256",
		"artifactDigests",
		"future",
		"before-request",
	])("rejects mismatched baseline measurements: %s", async (field) => {
		await addBaseline();
		await rewriteBaseline((data) => {
			const metrics = data.details.buildMetrics;
			if (field === "releaseId") metrics.releaseId = "wrong";
			else if (field === "artifactDigests")
				metrics.artifactDigests.asnMmdb = "0".repeat(64);
			else if (field === "future" || field === "before-request")
				metrics.completedAt =
					field === "future" ? "2026-09-20T00:00:00Z" : "2026-09-18T00:00:00Z";
			else metrics[field] = "0".repeat(64);
		});
		expect((await runReleaseValidation(options, diagnostic)).verdict).toBe(
			"fail",
		);
		expect(diagnostic).toHaveBeenCalledWith(
			"Baseline metrics binding mismatch",
		);
	});
	it.each(["missing-limits", "failed-churn"])(
		"cannot pass with a baseline and %s",
		async (field) => {
			await addBaseline();
			if (field === "missing-limits") {
				const policy = readJson(options.policy.path);
				policy.review.state = "pending";
				policy.changes = null;
				options.policy = await writePin(options.policy.path, policy);
				await rebind(options);
			} else
				vi.spyOn(changes, "rangeChurn").mockRejectedValueOnce(
					new Error("private iterator failure"),
				);
			expect((await runReleaseValidation(options, diagnostic)).verdict).toBe(
				field === "missing-limits" ? "incomplete" : "fail",
			);
		},
	);
	it("recalculates complete artifact/quality evidence and writes a bound V2 report last", async () => {
		const report = await runReleaseValidation(options, diagnostic);
		expect(diagnostic.mock.calls).toEqual([]);
		expect(report.verdict).toBe("pass");
		expect(saved()).toEqual(report);
		expect(saved().schemaVersion).toBe("2");
		expect(saved().coverage).toEqual({ eligible: 4, found: 4 });
		expect(
			saved().checks.find(
				(check: { id: string }) => check.id === "details-sha256",
			).reason,
		).toBe(
			(await pin(join(options.outputDirectory, "validation-details.json")))
				.sha256,
		);
		expect(details().verification.parity.city.readers).toHaveLength(2);
		expect(details().statistics.locations4.rows).toBe(5);
		expect(details().publicFiles["notices.txt"].sha256).toBe(
			(await pin(join(options.outputDirectory, "notices.txt"))).sha256,
		);
		expect(
			readJson(join(options.outputDirectory, "sources.json")).sources,
		).toHaveLength(5);
		const writes = vi
			.mocked(fs.writeFileSync)
			.mock.calls.map((call) => String(call[0]));
		expect(writes.at(-1)).toBe(
			join(options.outputDirectory, "validation.json"),
		);
		expect(fs.existsSync(vi.mocked(fs.mkdtempSync).mock.results[0].value)).toBe(
			false,
		);
		const html = fs.readFileSync(
			join(options.outputDirectory, "validation.html"),
			"utf8",
		);
		for (const secret of [
			directory,
			"synthetic-reviewer",
			"1.0.0.1",
			"Los Angeles",
			"34.05223",
		])
			expect(html).not.toContain(secret);
		expect(html).toContain("Release validation: pass");
	});
	it("verifies an older published bundle, rescans its SQLite, and compares the identical benchmark cohort", async () => {
		await addBaseline();
		expect((await runReleaseValidation(options, diagnostic)).verdict).toBe(
			"pass",
		);
		expect(diagnostic.mock.calls).toEqual([]);
		expect(details().baselineReleaseId).toBe("2026-09-19.123456789.1");
		expect(details().churn.locations4).toEqual({
			added: 0,
			removed: 0,
			changed: 0,
			unchanged: 4,
		});
		expect(details().quality.segments[0].baseline).toEqual(
			details().quality.segments[0].current,
		);
		expect(
			saved().checks.find(
				(check: { id: string }) => check.id === "locations6-address-loss",
			).status,
		).toBe("pass");
	});
	it("accepts the first schema 3 release after a schema 2 baseline", async () => {
		await addBaseline();
		const baseline = options.baseline as NonNullable<typeof options.baseline>;
		await toSchema2(baseline.candidate.path);
		baseline.candidate = await pin(baseline.candidate.path);
		await rewriteBaseline(({ manifest, report, details }) => {
			const { sha256 } = baseline.candidate;
			manifest.build.sqliteSchemaVersion = "2";
			manifest.candidateSha256 = sha256;
			report.candidateSha256 = sha256;
			details.inputs.candidate = sha256;
			details.buildMetrics.candidateSha256 = sha256;
		});
		const result = await runReleaseValidation(options, diagnostic);
		expect(diagnostic.mock.calls).toEqual([]);
		expect(result.verdict).toBe("pass");
		expect(details().churn.locations4.changed).toBe(0);
		expect(details().baselineStatistics.locations4.unknown.timezone.rows).toBe(
			5,
		);
	});
	it("cannot observe caller mutations after its inputs have been copied", async () => {
		const original = database.inspectDatabase;
		vi.spyOn(database, "inspectDatabase").mockImplementationOnce(
			(path, expected) => {
				fs.writeFileSync(options.candidate.path, "changed");
				fs.writeFileSync(options.artifacts.cityMmdb.path, "changed");
				fs.writeFileSync(options.benchmark.path, "changed");
				return original(path, expected);
			},
		);
		expect((await runReleaseValidation(options, diagnostic)).verdict).toBe(
			"pass",
		);
	});
	it.each([
		"request",
		"configuration",
		"archive",
		"policy",
		"benchmark",
		"candidate",
		"buildMetrics",
		"cityMmdb",
		"asnMmdb",
		"sqliteGzip",
	])(
		"rejects changed pinned %s bytes and produces a private-safe failure",
		async (name) => {
			const target =
				name in options.artifacts
					? options.artifacts[name as keyof typeof options.artifacts]
					: options[name as "candidate"];
			fs.appendFileSync(target.path, "private-corruption");
			const result = await runReleaseValidation(options, diagnostic);
			expect(result).toMatchObject({
				kind: "release-validation-error",
				verdict: "fail",
			});
			expect(saved()).toEqual(result);
			expect(JSON.stringify(result)).not.toContain("private-corruption");
		},
	);
	it("checks size even when the digest is correct", async () => {
		options.candidate.bytes++;
		expect((await runReleaseValidation(options, diagnostic)).verdict).toBe(
			"fail",
		);
		expect(diagnostic).toHaveBeenCalledWith(
			"Pinned candidate digest or size mismatch",
		);
	});
	it.each([
		"source-set",
		"source-bytes",
		"source-size",
		"source-missing",
		"stale",
	])(
		"fails %s evidence without publishing private diagnostics",
		async (variant) => {
			if (variant === "source-set") options.sourceFiles.extra = "private path";
			else if (variant === "source-bytes")
				fs.appendFileSync(options.sourceFiles.dbip, "changed");
			else if (variant === "source-missing")
				options.sourceFiles.dbip = join(directory, "private-missing");
			else if (variant === "stale") options.assessedAt = "2026-09-23T02:00:00Z";
			else {
				const archive = readJson(options.archive.path);
				archive.sources[0].source.bytes++;
				options.archive = await writePin(options.archive.path, archive);
			}
			expect((await runReleaseValidation(options, diagnostic)).verdict).toBe(
				"fail",
			);
			expect(
				saved().checks.some(
					(check: { id: string; status: string }) =>
						check.id.startsWith("source-") && check.status === "fail",
				),
			).toBe(true);
			expect(JSON.stringify(saved())).not.toContain("private-missing");
		},
	);
	it("produces incomplete reports for a draft policy, missing metrics, and a required baseline", async () => {
		const value = readJson(options.policy.path);
		value.review = { state: "pending", reviewerId: null, reviewedAt: null };
		value.changes = null;
		value.limits = null;
		value.quality.requireBaseline = true;
		options.policy = await writePin(options.policy.path, value);
		options.buildMetrics = null;
		await rebind(options);
		expect((await runReleaseValidation(options, diagnostic)).verdict).toBe(
			"incomplete",
		);
		expect(
			saved().checks.find(
				(check: { id: string }) => check.id === "build-measurements",
			).status,
		).toBe("incomplete");
	});
	it.each(["rejected", "future"])(
		"fails a %s release policy",
		async (variant) => {
			const value = readJson(options.policy.path);
			if (variant === "rejected") value.review.state = "rejected";
			else value.review.reviewedAt = "2026-09-21T00:00:00Z";
			options.policy = await writePin(options.policy.path, value);
			await rebind(options);
			expect((await runReleaseValidation(options, diagnostic)).verdict).toBe(
				"fail",
			);
		},
	);
	it.each(["cityMmdb", "asnMmdb", "sqliteGzip"] as const)(
		"reopens corrupt %s even if its supplied pin matches",
		async (name) => {
			fs.writeFileSync(
				options.artifacts[name].path,
				name === "sqliteGzip"
					? gzipSync("wrong SQLite")
					: Buffer.from("invalid MMDB"),
			);
			options.artifacts[name] = await pin(options.artifacts[name].path);
			await rebind(options);
			expect((await runReleaseValidation(options, diagnostic)).verdict).toBe(
				"fail",
			);
			expect(saved().schemaVersion).toBe("2");
		},
	);
	it("rejects a gzip with extra members even if decompressed bytes match", async () => {
		fs.appendFileSync(options.artifacts.sqliteGzip.path, gzipSync(""));
		options.artifacts.sqliteGzip = await pin(options.artifacts.sqliteGzip.path);
		await rebind(options);
		expect((await runReleaseValidation(options, diagnostic)).verdict).toBe(
			"fail",
		);
		expect(diagnostic).toHaveBeenCalledWith(
			"SQLite gzip bytes or canonical compression mismatch",
		);
	});
	it("checks sizes independently on gzip verification and canonical compression", async () => {
		vi.spyOn(gzip, "verifyGzip").mockResolvedValueOnce({
			sha256: options.candidate.sha256,
			bytes: options.candidate.bytes + 1,
		});
		expect((await runReleaseValidation(options, diagnostic)).verdict).toBe(
			"fail",
		);
		options.outputDirectory = join(directory, "second");
		vi.spyOn(gzip, "gzipSQLite").mockResolvedValueOnce({
			sha256: options.artifacts.sqliteGzip.sha256,
			bytes: options.artifacts.sqliteGzip.bytes + 1,
		});
		expect((await runReleaseValidation(options, diagnostic)).verdict).toBe(
			"fail",
		);
	});
	it("rejects a candidate whose internal archive date disagrees with its frozen archive", async () => {
		const db = new Database(options.candidate.path);
		db.exec(
			"UPDATE release_metadata SET value='2026-09-19T00:00:00Z' WHERE key='sourceArchiveCreatedAt'",
		);
		db.close();
		options.candidate = await pin(options.candidate.path);
		await rebind(options);
		expect((await runReleaseValidation(options, diagnostic)).verdict).toBe(
			"fail",
		);
		expect(
			saved().checks.find(
				(check: { id: string }) => check.id === "canonical-sqlite",
			).status,
		).toBe("fail");
	});
	it("fails when the pinned verifier executable cannot be used", async () => {
		const config = readJson(options.configuration.path);
		config.exporterSha256 = "0".repeat(64);
		options.configuration = await writePin(options.configuration.path, config);
		await rebind(options);
		expect((await runReleaseValidation(options, diagnostic)).verdict).toBe(
			"fail",
		);
		expect(
			saved().checks.find((check: { id: string }) => check.id === "mmdb-parity")
				.status,
		).toBe("incomplete");
	});
	it("does not turn lookup failures into missing observations", async () => {
		vi.spyOn(readers, "openQualityDatabase").mockImplementationOnce(() => {
			throw Error("private lookup failure");
		});
		expect((await runReleaseValidation(options, diagnostic)).verdict).toBe(
			"fail",
		);
		expect(saved().coverage.eligible).toBe(0);
	});
	it("fails a validly bound benchmark whose country predictions are wrong", async () => {
		const benchmark = readJson(options.benchmark.path);
		for (const row of benchmark.observations) row.expected.country = "AU";
		options.benchmark = await writePin(options.benchmark.path, benchmark);
		await rebind(options);
		expect((await runReleaseValidation(options, diagnostic)).verdict).toBe(
			"fail",
		);
		expect(details().quality.verdict).toBe("fail");
	});
	it("closes all readers and blocks success when close or workspace cleanup fails", async () => {
		const original = readers.openQualityDatabase;
		vi.spyOn(readers, "openQualityDatabase").mockImplementationOnce((path) => {
			const reader = original(path);
			return {
				...reader,
				close: () => {
					reader.close();
					throw Error("private close error");
				},
			};
		});
		vi.mocked(fs.rmSync).mockImplementationOnce(() => {
			throw Error("private cleanup error");
		});
		expect((await runReleaseValidation(options, diagnostic)).verdict).toBe(
			"fail",
		);
		expect(
			saved().checks.filter(
				(check: { status: string }) => check.status === "fail",
			),
		).toHaveLength(2);
		expect(JSON.stringify(saved())).not.toContain("private close error");
	});
	it("saves a generic failure if workspace creation fails", async () => {
		vi.mocked(fs.mkdtempSync).mockImplementationOnce(() => {
			throw Error("allocation failed");
		});
		expect((await runReleaseValidation(options, diagnostic)).verdict).toBe(
			"fail",
		);
		expect(diagnostic).toHaveBeenCalledWith("allocation failed");
	});
	it.each(["validation-details.json", "validation.html", "validation.json"])(
		"cannot complete when %s cannot be written",
		async (target) => {
			vi.mocked(fs.writeFileSync).mockImplementation((path, ...args) => {
				if (String(path).endsWith(target)) throw Error("write denied");
				return actualFs.writeFileSync(path, ...args);
			});
			await expect(runReleaseValidation(options, diagnostic)).rejects.toThrow(
				"write denied",
			);
			expect(
				fs.existsSync(join(options.outputDirectory, "validation.json")),
			).toBe(false);
		},
	);
	it("does not replace an existing output or accept malformed configuration", async () => {
		fs.mkdirSync(options.outputDirectory);
		await expect(runReleaseValidation(options, diagnostic)).rejects.toThrow(
			"EEXIST",
		);
		await expect(runReleaseValidation({}, diagnostic)).rejects.toThrow();
	});
});
