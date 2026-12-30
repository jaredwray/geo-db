import {
	executionKey,
	executionSchema,
	settingsSchema,
} from "../../src/execution/schema.js";
import { encode, hash } from "../../src/publish/records.js";
import { defaultReleaseSources } from "../../src/sources/archive.js";
import { digestJson } from "../../src/validate/release/sources.js";
import { MemoryStore } from "../release/memory-store.js";
import { benchmark } from "../validate/quality/fixtures.js";
import { policy } from "../validate/release/fixtures.js";

export const runtime = {
	commit: "c".repeat(40),
	lockfileSha256: "d".repeat(64),
	exporterSha256: "e".repeat(64),
};
export function fixture() {
	const control = new MemoryStore(),
		api = new MemoryStore();
	const retain = (key: string, value: unknown) => {
		const body = encode(value);
		control.set(key, body);
		return { key, sha256: hash(body), bytes: Buffer.byteLength(body) };
	};
	const settings = settingsSchema.parse({
		schemaVersion: "1",
		environment: "staging",
		storage: {
			endpoint: `https://${"a".repeat(32)}.r2.cloudflarestorage.com`,
			bucket: "geo-db",
			origin: "https://releases.example/",
		},
		policy: retain("config/policy.json", policy()),
		benchmark: retain("config/benchmark.json", benchmark()),
		publicationEnabled: true,
		limits: {
			metadataBytes: 5242880,
			artifactBytes: 1048576,
			sqliteBytes: 1048576,
		},
		intake: { attempts: 1, timeoutMs: 1000 },
		budgets: {
			maxDurationMs: 120000,
			maxRssBytes: 1024 ** 3,
			maxScratchBytes: 1024 ** 3,
		},
		maxAssessmentAgeMs: 3600000,
		resources: { memoryMiB: 16384, scratchGiB: 4, timeoutSeconds: 300 },
	});
	const invocation = {
		trigger: "schedule" as const,
		order: {
			createdAt: "2026-09-20T00:23:00Z",
			runId: "123456789",
			runAttempt: "1",
		},
		mode: "publish" as const,
		replayReleaseId: null,
	};
	const configuration = {
		schemaVersion: "1",
		sourceDefinitionSha256: digestJson(
			defaultReleaseSources(new Date(invocation.order.createdAt)),
		),
		validationPolicySha256: settings.policy.sha256,
		benchmarkSha256: settings.benchmark.sha256,
		exporterSha256: runtime.exporterSha256,
	};
	const execution = executionSchema.parse({
		schemaVersion: "1",
		trigger: invocation.trigger,
		settings,
		configuration,
		request: {
			schemaVersion: "2",
			releaseId: "2026-09-20.123456789.1",
			order: invocation.order,
			build: {
				commit: runtime.commit,
				lockfileSha256: runtime.lockfileSha256,
				configSha256: hash(encode(configuration)),
				sqliteSchemaVersion: "2",
				mmdbSchemaVersion: "1",
				exporterVersion: "1",
			},
			mode: invocation.mode,
			environment: settings.environment,
			replayReleaseId: null,
		},
		policy: settings.policy,
		benchmark: settings.benchmark,
		baseline: null,
		replayArchive: null,
	});
	const body = encode(execution);
	const ticket = {
		releaseId: execution.request.releaseId,
		requestSha256: hash(encode(execution.request)),
		executionSha256: hash(body),
	};
	const seal = () => {
		const body = encode(execution);
		ticket.executionSha256 = hash(body);
		ticket.requestSha256 = hash(encode(execution.request));
		control.set(executionKey(ticket.releaseId), body);
	};
	return {
		control,
		api,
		settings,
		invocation,
		runtime: { ...runtime },
		execution,
		ticket,
		seal,
		retain,
	};
}
