import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { admitExecution } from "../../src/execution/admit.js";
import {
	readExecution,
	readRuntime,
	restoreInputs,
} from "../../src/execution/inputs.js";
import {
	executionKey,
	remotePinSchema,
	settingsSchema,
} from "../../src/execution/schema.js";
import { exporterPath } from "../../src/export/worker.js";
import { encode, hash } from "../../src/publish/records.js";
import {
	defaultReleaseSources,
	sourceArchiveSchema,
} from "../../src/sources/archive.js";
import { digestJson } from "../../src/validate/release/sources.js";
import { unmeasured } from "../validate/quality/fixtures.js";
import { policy } from "../validate/release/fixtures.js";
import { fixture } from "./fixture.js";

let root: string, env: ReturnType<typeof fixture>;
beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "execution-admit-"));
	env = fixture();
});
afterEach(() => rmSync(root, { recursive: true, force: true }));
const admit = () =>
	admitExecution(
		env,
		{
			settings: env.settings,
			invocation: env.invocation,
			runtime: env.runtime,
		},
		root,
		() => {},
	);
it("freezes verified private inputs, request, baseline and runtime before returning a ticket; duplicate delivery is exact", async () => {
	const ticket = await admit();
	const execution = await readExecution(env.control, ticket);
	expect(execution.request.build.commit).toBe(env.runtime.commit);
	expect(execution.policy.key).toMatch(/^runs\/.+\/inputs\/policy\./);
	const marker = `schedules/staging/2026-09-15/${ticket.releaseId}.json`;
	env.control.objects.delete(marker);
	env.control.set(env.settings.policy.key, "upstream input changed");
	expect(await admit()).toEqual(ticket);
	expect(env.control.objects.has(marker)).toBe(true);
	const restored = await restoreInputs(
		env.control,
		ticket,
		join(root, "restored"),
	);
	expect(restored.build.replayArchive).toBeNull();
	expect(restored.build.baseline).toBeNull();
	expect(JSON.parse(readFileSync(restored.build.request.path, "utf8"))).toEqual(
		execution.request,
	);
	expect(hash(readFileSync(restored.build.policy.path))).toBe(
		execution.policy.sha256,
	);
});
it.each(["settings", "runtime"])(
	"rejects changed %s on duplicate admission",
	async (field) => {
		await admit();
		if (field === "settings") env.settings.intake.timeoutMs++;
		else env.runtime.commit = "b".repeat(40);
		await expect(admit()).rejects.toThrow("duplicate");
	},
);
it.each(["disabled", "policy", "synthetic", "empty", "unmeasured", "pin"])(
	"rejects unsafe %s admission",
	async (reason) => {
		if (reason === "disabled") env.settings.publicationEnabled = false;
		if (reason === "policy") {
			const policy = JSON.parse(
				env.control.objects.get(env.settings.policy.key)?.bytes.toString(),
			);
			policy.review = { state: "pending", reviewerId: null, reviewedAt: null };
			policy.calibrationSha256 = null;
			env.settings.policy = env.retain("config/policy-2.json", policy);
		}
		if (reason === "unmeasured")
			env.settings.policy = env.retain("config/policy-2.json", {
				...policy(),
				quality: unmeasured().policy,
			});
		if (reason === "synthetic" || reason === "empty") {
			const data = JSON.parse(
				env.control.objects.get(env.settings.benchmark.key)?.bytes.toString(),
			);
			if (reason === "synthetic") data.kind = "synthetic";
			else data.observations = [];
			env.settings.benchmark = env.retain("config/benchmark-2.json", data);
		}
		if (reason === "pin") env.control.set(env.settings.policy.key, "changed");
		await expect(admit()).rejects.toThrow();
		expect(env.control.objects.has(executionKey(env.ticket.releaseId))).toBe(
			false,
		);
	},
);
it("allows private builds without a schedule marker for manual requests", async () => {
	Object.assign(env.invocation, {
		trigger: "manual",
		mode: "build",
	});
	env.settings.publicationEnabled = false;
	const ticket = await admit();
	expect((await readExecution(env.control, ticket)).request.mode).toBe("build");
	expect(
		[...env.control.objects.keys()].some((key) => key.startsWith("schedules/")),
	).toBe(false);
	expect(await admit()).toEqual(ticket);
});
it("uses committed files if the bucket is empty", async () => {
	const committed = JSON.parse(
		readFileSync(
			resolve(import.meta.dirname, "../../config/weekly-build.json"),
			"utf8",
		),
	);
	committed.storage.endpoint = env.settings.storage.endpoint;
	const name = "benchmark-unseeded-v1.json";
	const file = readFileSync(resolve(import.meta.dirname, "../../config", name));
	committed.benchmark = {
		key: `configuration/${name}`,
		sha256: hash(file),
		bytes: file.length,
	};
	env.settings = settingsSchema.parse(committed);
	Object.assign(env.invocation, { mode: "build" });
	env.control.objects.clear();
	const restored = await restoreInputs(
		env.control,
		await admit(),
		join(root, "restored"),
	);
	for (const name of ["policy", "benchmark"] as const)
		expect(hash(readFileSync(restored.build[name].path))).toBe(
			committed[name].sha256,
		);
	committed.policy.sha256 = "0".repeat(64);
	env.settings = settingsSchema.parse(committed);
	env.control.objects.clear();
	await expect(admit()).rejects.toThrow("committed");
});
it("publishes with the committed settings and the approved policy", async () => {
	const directory = resolve(import.meta.dirname, "../../config");
	const read = (name: string) => readFileSync(join(directory, name), "utf8");
	const committed = JSON.parse(read("weekly-build.json"));
	committed.storage.endpoint = env.settings.storage.endpoint;
	const policyText = read(basename(committed.policy.key));
	const approved = JSON.parse(policyText);
	env.control.set(committed.policy.key, policyText);
	// A policy that measures accuracy needs the import. A synthetic benchmark replaces its result here.
	expect(settingsSchema.parse(committed).benchmark).toHaveProperty("source");
	committed.benchmark = env.settings.benchmark;
	env.settings = settingsSchema.parse(committed);
	// DB-IP adds the January edition some hours after this build starts.
	env.invocation.order.createdAt = "2027-01-01T00:23:00Z";
	const execution = await readExecution(env.control, await admit());
	expect(execution.request.mode).toBe("publish");
	expect(execution.configuration.sourceDefinitionSha256).toBe(
		digestJson(defaultReleaseSources(new Date("2026-12-01"))),
	);
	expect(approved.freshness.allowPreviousDbipEdition).toBe(true);
	expect(approved.calibrationSha256).toBe(
		hash(read("release-calibration-v1.json")),
	);
	expect(approved.quality.calibrationSha256).toBe(
		hash(read("accuracy-calibration-v1.json")),
	);
});
it("captures the direct API baseline rather than public cached discovery", async () => {
	const id = "2026-09-19.123456789.1";
	env.api.set(
		"latest.json",
		encode({
			schemaVersion: "2",
			releaseId: id,
			manifestSha256: "f".repeat(64),
			manifestKey: `releases/${id}/manifest.json`,
			order: {
				createdAt: "2026-09-19T00:23:00Z",
				runId: "123456789",
				runAttempt: "1",
			},
			publicationId: "publication-one",
			publishedAt: "2026-09-19T01:00:00Z",
			previousReleaseId: null,
			action: "publish",
			reason: null,
		}),
	);
	expect((await readExecution(env.control, await admit())).baseline).toEqual({
		releaseId: id,
		manifestSha256: "f".repeat(64),
	});
});
function archive() {
	return sourceArchiveSchema.parse({
		schemaVersion: "1",
		releaseId: "2026-09-19.123456789.1",
		definitionSha256: env.execution.configuration.sourceDefinitionSha256,
		createdAt: "2026-09-19T00:25:00Z",
		sources: defaultReleaseSources(new Date("2026-09-19")).map(
			({ format, ...source }) => ({
				format,
				key: `sources/${source.id}/${"f".repeat(64)}/test.gz`,
				source: {
					...source,
					sha256: "f".repeat(64),
					bytes: 1,
					edition: source.edition ?? "2026-09-19",
					retrievedAt: "2026-09-19T00:24:00Z",
					checkedAt: "2026-09-19T00:24:00Z",
					lastModified: null,
					httpEtag: null,
				},
			}),
		),
	});
}
it.each(["valid", "missing", "mismatch"])(
	"binds a %s replay archive without fetching upstream",
	async (mode) => {
		const data = archive();
		Object.assign(env.invocation, {
			mode: "replay",
			replayReleaseId: data.releaseId,
		});
		if (mode === "mismatch") data.releaseId = "another-release";
		if (mode !== "missing")
			env.control.set(`runs/2026-09-19.123456789.1/sources.json`, encode(data));
		if (mode !== "valid") {
			await expect(admit()).rejects.toThrow();
			return;
		}
		const ticket = await admit();
		const restored = await restoreInputs(
			env.control,
			ticket,
			join(root, "restored"),
		);
		expect(
			JSON.parse(readFileSync(restored.build.replayArchive?.path, "utf8")),
		).toEqual(data);
		expect(restored.execution.request.replayReleaseId).toBe(data.releaseId);
	},
);
it.each(["missing", "digest", "release", "request"])(
	"rejects %s execution identity",
	async (mode) => {
		env.seal();
		const ticket = { ...env.ticket };
		if (mode === "missing") env.control.objects.clear();
		if (mode === "digest") ticket.executionSha256 = "0".repeat(64);
		if (mode === "request") ticket.requestSha256 = "0".repeat(64);
		if (mode === "release") {
			env.execution.request.releaseId = "2026-09-20.123456788.1";
			env.execution.request.order.runId = "123456788";
			const body = encode(env.execution);
			env.control.set(executionKey(ticket.releaseId), body);
			ticket.executionSha256 = hash(body);
		}
		await expect(readExecution(env.control, ticket)).rejects.toThrow();
	},
);
it("identifies the checkout and rejects changed tracked files", async () => {
	const git = (...args: string[]) =>
		execFileSync("git", ["-C", root, ...args], { encoding: "utf8" });
	git("init", "--quiet");
	writeFileSync(join(root, "pnpm-lock.yaml"), "lock");
	git("add", ".");
	git(
		"-c",
		"user.name=test",
		"-c",
		"user.email=test@example.com",
		"-c",
		"commit.gpgsign=false",
		"commit",
		"--quiet",
		"--message=test",
	);
	writeFileSync(join(root, "untracked"), "build output");
	expect(await readRuntime(root)).toEqual({
		commit: git("rev-parse", "HEAD").trim(),
		lockfileSha256: hash("lock"),
		exporterSha256: hash(readFileSync(exporterPath)),
	});
	writeFileSync(join(root, "pnpm-lock.yaml"), "changed");
	await expect(readRuntime(root)).rejects.toThrow("clean checkout");
});
it.each(["/absolute", "a/../b", "a/./b", "a\\b", "a\nb"])(
	"rejects unsafe remote key %j",
	(key) => {
		expect(() =>
			remotePinSchema.parse({ key, sha256: "a".repeat(64), bytes: 1 }),
		).toThrow();
	},
);
it.each(["duration", "rss", "scratch"])(
	"requires runner headroom for %s",
	(limit) => {
		const settings = env.settings;
		if (limit === "duration")
			settings.budgets.maxDurationMs = settings.resources.timeoutSeconds * 1000;
		if (limit === "rss")
			settings.budgets.maxRssBytes = settings.resources.memoryMiB * 1024 ** 2;
		if (limit === "scratch")
			settings.budgets.maxScratchBytes =
				settings.resources.scratchGiB * 1024 ** 3;
		expect(() => settingsSchema.parse(settings)).toThrow("headroom");
	},
);
