import {
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	expect,
	it,
	vi,
} from "vitest";
import { restoreHandoff } from "../../src/execution/handoff.js";
import { runReleaseBuild } from "../../src/orchestrate/build.js";
import type { BuildOptions } from "../../src/orchestrate/inputs.js";
import * as runner from "../../src/orchestrate/process.js";
import { executeBuildStage } from "../../src/orchestrate/stage.js";
import { publisherCommandSchema } from "../../src/publish/command.js";
import { publishRelease } from "../../src/publish/publisher.js";
import { hash } from "../../src/publish/records.js";
import {
	cancelPublication,
	readState,
	requestStateKey,
} from "../../src/publish/state.js";
import { fixture as executionFixture } from "../execution/fixture.js";
import { commit, releaseFixture } from "../publish/fixture.js";
import { stores } from "../publish/publisher-fixture.js";
import { MemoryStore } from "../release/memory-store.js";
import { unmeasured } from "../validate/quality/fixtures.js";
import {
	readJson,
	rebind,
	setup,
	writePin,
} from "../validate/release/fixtures.js";

vi.mock("../../src/orchestrate/process.js", async (original) => ({
	...(await original<typeof import("../../src/orchestrate/process.js")>()),
}));
let root: string, directory: string, input: BuildOptions, store: MemoryStore;
let fixture: Awaited<ReturnType<typeof setup>>;
let diagnostics: string[], fetch: ReturnType<typeof vi.fn>;
beforeAll(async () => {
	root = mkdtempSync(join(tmpdir(), "release-build-test-"));
	const seed = join(root, "seed");
	mkdirSync(seed);
	fixture = await setup(seed);
});
beforeEach(async () => {
	vi.useFakeTimers({ toFake: ["Date"] });
	vi.setSystemTime(new Date("2026-09-20T02:30:00Z"));
	directory = mkdtempSync(join(root, "case-"));
	const options = structuredClone(fixture);
	for (const name of ["request", "configuration", "policy"] as const)
		options[name] = await writePin(
			join(directory, `${name}.json`),
			readJson(fixture[name].path),
		);
	options.buildMetrics = null;
	const policy = readJson(options.policy.path);
	policy.limits.maxPeakRssBytes = 4 * 1024 ** 3;
	policy.limits.maxPeakScratchBytes = 1024 ** 3;
	options.policy = await writePin(options.policy.path, policy);
	await rebind(options);
	input = {
		request: options.request,
		configuration: options.configuration,
		policy: options.policy,
		benchmark: options.benchmark,
		replayArchive: null,
		baseline: null,
		origin: "https://releases.example/",
		outputDirectory: join(directory, "build"),
		limits: {
			metadataBytes: 5 * 1024 ** 2,
			artifactBytes: 1024 ** 2,
			sqliteBytes: 1024 ** 2,
		},
		intake: { attempts: 1, timeoutMs: 1000 },
		budgets: {
			maxDurationMs: 120000,
			maxRssBytes: 4 * 1024 ** 3,
			maxScratchBytes: 1024 ** 3,
		},
		maxAssessmentAgeMs: 3600000,
	};
	store = new MemoryStore();
	diagnostics = [];
	const archive = readJson(fixture.archive.path);
	fetch = vi.fn(async (url: string | URL) => {
		const source = archive.sources.find(
			(entry: { source: { url: string } }) => entry.source.url === String(url),
		);
		if (!source) throw new Error(`Unexpected fetch ${url}`);
		return new Response(readFileSync(fixture.sourceFiles[source.source.id]));
	});
	vi.stubGlobal("fetch", fetch);
	vi.spyOn(runner, "runBuildStage").mockImplementation((stage, input) =>
		executeBuildStage(stage, input),
	);
	vi.spyOn(console, "log").mockImplementation(() => {});
	vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	rmSync(directory, { recursive: true, force: true });
});
afterAll(() => rmSync(root, { recursive: true, force: true }));
const run = () =>
	runReleaseBuild(store, input, (message) => diagnostics.push(message));

it("builds real SQLite/MMDB files in child processes, retains verified private evidence, and hands off to the existing publisher", async () => {
	vi.mocked(runner.runBuildStage).mockRestore();
	const outcome = await run();
	expect(diagnostics).toEqual([]);
	expect(outcome.status).toBe("ready");
	expect(outcome.verdict).toBe("pass");
	expect(fetch).toHaveBeenCalledTimes(5);
	expect(Object.keys(outcome.timingsMs)).toEqual([
		"inputs",
		"intake",
		"sqlite",
		"export",
		"baseline",
		"validate",
		"evidence",
		"handoff",
	]);
	expect(
		[...store.objects.keys()].every(
			(key) => key.startsWith("runs/") || key.startsWith("sources/"),
		),
	).toBe(true);
	expect(
		[...store.objects.keys()].filter((key) => key.endsWith("/outcome.json")),
	).toHaveLength(1);
	const env = stores();
	env.control = store;
	const publication = readJson(join(input.outputDirectory, "publication.json"));
	const { origin, ...operation } = publication;
	const command = publisherCommandSchema.parse({
		storage: {
			endpoint: `https://${"a".repeat(32)}.r2.cloudflarestorage.com`,
			bucket: "geo-db",
			origin,
		},
		operation: { action: "publish", ...operation },
	});
	expect(() =>
		publisherCommandSchema.parse({
			...command,
			operation: { action: "publish", ...publication },
		}),
	).toThrow();
	const state = await readState(
		store,
		requestStateKey(outcome.releaseId),
		input.request.sha256,
	);
	expect(state.value.readyBuild).toEqual({
		attemptId: outcome.attemptId,
		handoffSha256: hash(
			store.objects.get(
				`runs/${outcome.releaseId}/builds/${outcome.attemptId}/handoff.json`,
			)?.bytes as Buffer,
		),
	});
	const { action: _action, ...options } = command.operation;
	const execution = executionFixture();
	execution.execution.request = readJson(input.request.path);
	execution.execution.settings.limits = input.limits;
	execution.execution.settings.maxAssessmentAgeMs = input.maxAssessmentAgeMs;
	execution.ticket.requestSha256 = input.request.sha256;
	const restored = await restoreHandoff(
		store,
		execution.ticket,
		execution.execution,
		join(directory, "remote-publisher"),
	);
	expect(restored.artifacts.cityMmdb.sha256).toBe(
		options.artifacts.cityMmdb.sha256,
	);
	expect((await publishRelease(env, restored)).outcome).toBe("published");
	expect(
		readdirSync(join(input.outputDirectory, "tmp")).filter((name) =>
			name.startsWith("geo-db-validation-"),
		),
	).toEqual([]);
}, 20000);
it("builds and validates with the previous DB-IP edition on the first day of a month", async () => {
	vi.setSystemTime(new Date("2026-10-01T02:30:00Z"));
	const request = readJson(input.request.path);
	request.releaseId = "2026-10-01.123456789.1";
	request.order.createdAt = "2026-10-01T00:23:00Z";
	const { policy: quality, benchmark } = unmeasured();
	const policy = readJson(input.policy.path);
	policy.quality = quality;
	policy.freshness.allowPreviousDbipEdition = true;
	input.policy = await writePin(input.policy.path, policy);
	input.benchmark = await writePin(
		join(directory, "benchmark.json"),
		benchmark,
	);
	const configuration = readJson(input.configuration.path);
	configuration.validationPolicySha256 = input.policy.sha256;
	configuration.benchmarkSha256 = input.benchmark.sha256;
	input.configuration = await writePin(input.configuration.path, configuration);
	request.build.configSha256 = input.configuration.sha256;
	input.request = await writePin(input.request.path, request);
	expect((await run()).status).toBe("ready");
	expect(diagnostics).toEqual([]);
	expect(fetch.mock.calls.map(([url]) => String(url))).toContain(
		"https://download.db-ip.com/free/dbip-city-lite-2026-09.csv.gz",
	);
});
it("reuses the sealed private source archive on a new attempt without fetching different upstream bytes", async () => {
	expect((await run()).status).toBe("ready");
	input.outputDirectory = join(directory, "retry");
	fetch.mockRejectedValue(new Error("upstream changed"));
	expect((await run()).status).toBe("ready");
	expect(fetch).toHaveBeenCalledTimes(5);
	expect(
		[...store.objects.keys()].filter((key) => key.endsWith("/outcome.json")),
	).toHaveLength(2);
});
it("refuses a changed frozen plan on retry", async () => {
	expect((await run()).status).toBe("ready");
	input.outputDirectory = join(directory, "retry");
	input.intake.timeoutMs++;
	expect((await run()).status).toBe("failed");
	expect(diagnostics.join(" ")).toContain("conflict");
	expect(fetch).toHaveBeenCalledTimes(5);
});
it("downloads an explicitly pinned baseline for E2 comparison", async () => {
	const previousDirectory = join(directory, "prior");
	mkdirSync(previousDirectory);
	const previous = await releaseFixture(previousDirectory, "2026-09-19");
	const metrics = previous.details.buildMetrics as {
		peakRssBytes: number;
		peakScratchBytes: number;
		durationMs: number;
	};
	metrics.peakRssBytes = 2 * 1024 ** 3;
	metrics.peakScratchBytes = 1024 ** 3;
	metrics.durationMs = 100000;
	input.baseline = commit(previous);
	const sourceFetch = fetch.getMockImplementation();
	fetch.mockImplementation(async (url: string | URL) => {
		const parsed = new URL(url);
		if (parsed.hostname !== "releases.example") return sourceFetch?.(url);
		const object = previous.store.objects.get(parsed.pathname.slice(1));
		return object
			? new Response(object.bytes, { headers: { etag: object.etag } })
			: new Response(null, { status: 404 });
	});
	const result = await run();
	expect(diagnostics).toEqual([]);
	expect(result.status).toBe("ready");
	expect(
		readJson(join(input.outputDirectory, "assessment/validation-details.json"))
			.baselineReleaseId,
	).toBe(previous.manifest.releaseId);
});
it.each(["sqlite", "export", "validate"] as const)(
	"records a durable failure at %s without a publisher handoff",
	async (stage) => {
		vi.mocked(runner.runBuildStage).mockImplementation((name, data) => {
			if (name === stage) throw new Error("stage interrupted");
			return executeBuildStage(name, data);
		});
		const result = await run();
		expect(result.status).toBe("failed");
		expect(result.stage).toBe(stage);
		expect(diagnostics).toContain("stage interrupted");
		expect(
			[...store.objects.keys()].some((key) => key.endsWith("/outcome.json")),
		).toBe(true);
		expect(
			[...store.objects.keys()].some((key) => key.endsWith("/handoff.json")),
		).toBe(false);
	},
);
it("preserves incomplete quality reports privately without creating a handoff", async () => {
	const policy = readJson(input.policy.path);
	policy.review.state = "pending";
	input.policy = await writePin(input.policy.path, policy);
	const config = readJson(input.configuration.path);
	config.validationPolicySha256 = input.policy.sha256;
	input.configuration = await writePin(input.configuration.path, config);
	const request = readJson(input.request.path);
	request.build.configSha256 = input.configuration.sha256;
	input.request = await writePin(input.request.path, request);
	const result = await run();
	expect(result.status).toBe("incomplete");
	expect(result.verdict).toBe("incomplete");
	expect(result.files["validation.json"]).toBeDefined();
	expect(result.files["validation.html"]).toBeDefined();
	expect(
		[...store.objects.keys()].some((key) => key.endsWith("/handoff.json")),
	).toBe(false);
});
it("retains a fatal assessment's available reports without assuming details exist", async () => {
	vi.mocked(runner.runBuildStage).mockImplementation(async (stage, data) => {
		if (stage === "validate")
			(data as { request: { sha256: string } }).request = {
				...input.request,
				sha256: "0".repeat(64),
			};
		return executeBuildStage(stage, data);
	});
	const result = await run();
	expect(result.status).toBe("failed");
	expect(result.files["validation-details.json"]).toBeUndefined();
});
it("observes cancellation between stages", async () => {
	const upload = store.upload.bind(store);
	vi.spyOn(store, "upload").mockImplementation(async (key, path) => {
		const result = await upload(key, path);
		if (key.includes("/files/request.json."))
			await cancelPublication(
				store,
				readJson(input.request.path).releaseId,
				input.request.sha256,
				"cancelled by operator",
			);
		return result;
	});
	const result = await run();
	expect(result.status).toBe("failed");
	expect(result.stage).toBe("inputs");
	expect(fetch).not.toHaveBeenCalled();
});
it("rejects corrupted private upload read-back", async () => {
	vi.spyOn(store, "upload").mockImplementation(async (key) =>
		store.set(key, "corrupt"),
	);
	const result = await run();
	expect(result.status).toBe("failed");
	expect(diagnostics.join(" ")).toContain("recorded bytes");
	expect(fetch).not.toHaveBeenCalled();
});
it.each(["handoff-completed", "readiness-CAS"])(
	"cannot commit readiness when cancellation wins at %s",
	async (boundary) => {
		const put = store.put.bind(store);
		const releaseId = readJson(input.request.path).releaseId;
		const cancel = () =>
			cancelPublication(store, releaseId, input.request.sha256, "cancelled");
		vi.spyOn(store, "put").mockImplementation(async (key, body, condition) => {
			if (
				boundary === "readiness-CAS" &&
				key === requestStateKey(releaseId) &&
				JSON.parse(body).readyBuild
			)
				await cancel();
			const result = await put(key, body, condition);
			if (
				boundary === "handoff-completed" &&
				key.endsWith("/stages/handoff-completed.json")
			)
				await cancel();
			return result;
		});
		const outcome = await run();
		expect(outcome.status).toBe("failed");
		const state = await readState(
			store,
			requestStateKey(releaseId),
			input.request.sha256,
		);
		expect(state.value.state).toBe("cancelled");
		expect(state.value.readyBuild).toBeUndefined();
		expect(readJson(join(input.outputDirectory, "outcome.json")).status).toBe(
			"failed",
		);
	},
);
it("rejects a cancellation using the old ETag when readiness wins the race", async () => {
	const put = store.put.bind(store);
	const releaseId = readJson(input.request.path).releaseId;
	let reachedCancellation: () => void;
	let resumeCancellation: () => void;
	const waiting = new Promise<void>((resolve) => {
		reachedCancellation = resolve;
	});
	let cancellationCheck: Promise<void>;
	vi.spyOn(store, "put").mockImplementation(async (key, body, condition) => {
		const value = JSON.parse(body);
		if (key === requestStateKey(releaseId) && value.state === "cancelled") {
			reachedCancellation();
			await new Promise<void>((resolve) => {
				resumeCancellation = resolve;
			});
		}
		const result = await put(key, body, condition);
		if (key.endsWith("/stages/handoff-completed.json")) {
			cancellationCheck = expect(
				cancelPublication(
					store,
					releaseId,
					input.request.sha256,
					"concurrent cancel",
				),
			).rejects.toThrow("conflict");
			await waiting;
		}
		if (key === requestStateKey(releaseId) && value.readyBuild) {
			resumeCancellation();
			await cancellationCheck;
		}
		return result;
	});
	const outcome = await run();
	expect(outcome.status).toBe("ready");
	const state = await readState(
		store,
		requestStateKey(releaseId),
		input.request.sha256,
	);
	expect(state.value.state).toBe("active");
	expect(state.value.readyBuild?.attemptId).toBe(outcome.attemptId);
});
it("later cancellation revokes a committed readiness receipt before the historical outcome is saved", async () => {
	const put = store.put.bind(store);
	const releaseId = readJson(input.request.path).releaseId;
	vi.spyOn(store, "put").mockImplementation(async (key, body, condition) => {
		if (key.endsWith("/outcome.json"))
			await cancelPublication(
				store,
				releaseId,
				input.request.sha256,
				"cancel after readiness",
			);
		return put(key, body, condition);
	});
	const outcome = await run();
	expect(outcome.status).toBe("ready");
	const state = await readState(
		store,
		requestStateKey(releaseId),
		input.request.sha256,
	);
	expect(state.value.readyBuild?.attemptId).toBe(outcome.attemptId);
	expect(state.value.state).toBe("cancelled");
	const env = stores();
	env.control = store;
	await expect(
		publishRelease(
			env,
			readJson(join(input.outputDirectory, "publication.json")),
		),
	).rejects.toThrow("cancelled");
	expect(env.api.objects.size).toBe(0);
});
it.each(["metadataBytes", "artifactBytes", "sqliteBytes"] as const)(
	"rejects a generated handoff that exceeds %s",
	async (limit) => {
		input.limits[limit] = limit === "metadataBytes" ? input.request.bytes : 1;
		const outcome = await run();
		expect(outcome.status).toBe("failed");
		expect(outcome.stage).toBe("handoff");
		expect(diagnostics.join(" ")).toContain("byte limit");
		expect(
			[...store.objects.keys()].some((key) => key.endsWith("/handoff.json")),
		).toBe(false);
		expect(
			(
				await readState(
					store,
					requestStateKey(outcome.releaseId),
					input.request.sha256,
				)
			).value.readyBuild,
		).toBeUndefined();
	},
);
it("enforces resource budgets before source intake", async () => {
	input.budgets.maxScratchBytes = 1;
	const result = await run();
	expect(result.status).toBe("failed");
	expect(diagnostics.join(" ")).toContain("budget");
	expect(fetch).not.toHaveBeenCalled();
});
it("keeps a local outcome and fails if durable completion cannot be confirmed", async () => {
	const put = store.put.bind(store);
	vi.spyOn(store, "put").mockImplementation(async (key, body, condition) => {
		if (key.endsWith("/outcome.json")) throw new Error("outcome unavailable");
		return put(key, body, condition);
	});
	await expect(run()).rejects.toThrow("outcome unavailable");
	expect(readJson(join(input.outputDirectory, "outcome.json")).status).toBe(
		"ready",
	);
});
it.each(["pin", "source", "request", "policy", "benchmark", "mode", "formats"])(
	"rejects invalid frozen %s input before contacting storage",
	async (field) => {
		if (field === "pin") input.request.sha256 = "0".repeat(64);
		else {
			const name = ["request", "mode", "formats"].includes(field)
				? "request"
				: "configuration";
			const document = readJson(input[name].path);
			if (field === "request") document.build.configSha256 = "0".repeat(64);
			if (field === "mode") {
				document.mode = "replay";
				document.replayReleaseId = "original";
			}
			if (field === "formats") document.build.sqliteSchemaVersion = "1";
			if (field === "source") document.sourceDefinitionSha256 = "0".repeat(64);
			if (field === "policy") document.validationPolicySha256 = "0".repeat(64);
			if (field === "benchmark") document.benchmarkSha256 = "0".repeat(64);
			input[name] = await writePin(input[name].path, document);
			if (name === "configuration") {
				const request = readJson(input.request.path);
				request.build.configSha256 = input.configuration.sha256;
				input.request = await writePin(input.request.path, request);
			}
		}
		await expect(run()).rejects.toThrow();
		expect(store.objects.size).toBe(0);
	},
);
it("refuses an existing workspace instead of overwriting artifacts", async () => {
	mkdirSync(input.outputDirectory);
	writeFileSync(join(input.outputDirectory, "retained"), "original");
	await expect(run()).rejects.toThrow("EEXIST");
	expect(readFileSync(join(input.outputDirectory, "retained"), "utf8")).toBe(
		"original",
	);
});
it("binds the actual worker executable after export", async () => {
	vi.mocked(runner.runBuildStage).mockImplementation(async (stage, data) => {
		const result = await executeBuildStage(stage, data);
		if (stage === "export")
			(
				result as { toolchain: { executable: { sha256: string } } }
			).toolchain.executable.sha256 = "0".repeat(64);
		return result;
	});
	expect((await run()).status).toBe("failed");
	expect(diagnostics.join(" ")).toContain("actual exporter");
});
it("builds a private request without granting publication authority", async () => {
	const request = readJson(input.request.path);
	request.mode = "build";
	input.request = await writePin(input.request.path, request);
	expect((await run()).status).toBe("ready");
	const publication = readJson(join(input.outputDirectory, "publication.json"));
	await expect(
		publishRelease({ ...stores(), control: store }, publication),
	).rejects.toThrow();
});
it.each([
	"valid",
	"corrupt",
	"missing-dbip",
	"invalid-edition",
	"invalid-month",
	"wrong-release",
])(
	"replays a new request from a %s original archive without upstream access",
	async (reason) => {
		const archive = readJson(fixture.archive.path);
		for (const source of archive.sources)
			store.set(
				source.key,
				readFileSync(fixture.sourceFiles[source.source.id]),
			);
		const request = readJson(input.request.path);
		request.mode = "replay";
		request.replayReleaseId = archive.releaseId;
		request.order.runAttempt = "2";
		request.releaseId = request.releaseId.replace(/\.1$/, ".2");
		input.request = await writePin(input.request.path, request);
		if (reason === "missing-dbip")
			archive.sources = archive.sources.filter(
				(entry: { source: { id: string } }) => entry.source.id !== "dbip",
			);
		if (reason === "wrong-release") archive.releaseId = "different";
		if (reason === "invalid-edition" || reason === "invalid-month")
			archive.sources.find(
				(entry: { source: { id: string } }) => entry.source.id === "dbip",
			).source.edition = reason === "invalid-month" ? "2026-13" : "not-a-month";
		input.replayArchive = await writePin(
			join(directory, "replay-archive.json"),
			archive,
		);
		if (reason === "corrupt") input.replayArchive.sha256 = "0".repeat(64);
		const originalObjects = new Map(store.objects);
		fetch.mockRejectedValue(new Error("offline"));
		if (reason === "valid") {
			expect((await run()).status).toBe("ready");
			expect(
				readJson(join(input.outputDirectory, "archive.json")).releaseId,
			).toBe(request.replayReleaseId);
			expect(
				readJson(join(input.outputDirectory, "outcome.json")).releaseId,
			).toBe(request.releaseId);
		} else {
			const message =
				reason === "missing-dbip"
					? "Replay archive is missing the dbip source"
					: reason.startsWith("invalid-")
						? "Replay dbip edition must be a valid YYYY-MM month"
						: undefined;
			await expect(run()).rejects.toThrow(message);
			// Invalid replay metadata is rejected before any private object is written.
			expect(store.objects).toEqual(originalObjects);
		}
		expect(fetch).not.toHaveBeenCalled();
	},
);
