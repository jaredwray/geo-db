import { spawnSync } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import {
	invocationSchema,
	settingsSchema,
} from "../../src/execution/schema.js";

const script = resolve(
	import.meta.dirname,
	"../../../../scripts/run-geo-db.sh",
);
const ticket = {
	releaseId: "fixture",
	requestSha256: "a".repeat(64),
	executionSha256: "b".repeat(64),
};
let root: string, env: NodeJS.ProcessEnv;
const shim = (name: string, body: string) =>
	writeFileSync(join(root, "bin", name), `#!/usr/bin/env bash\n${body}\n`, {
		mode: 0o700,
	});
const read = (name: string) => readFileSync(join(root, name), "utf8");
beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "geo-db-runner-"));
	for (const name of ["bin", "scratch"]) mkdirSync(join(root, name));
	for (const name of ["output", "summary", "actions"])
		writeFileSync(join(root, name), "");
	shim("df", 'printf "x\\nx 1 1 104857600 1 x\\n"');
	// This replaces only the worker. The script itself is the real one.
	shim(
		"node",
		`action="\${@: -1}"
printf '%s\\n' "$action" >> "$TRACE/actions"
if [[ $action == log ]]; then
  cat "$GEO_DB_WORKSPACE/console.log" > "$TRACE/saved-log"
  exit "\${LOG_STATUS:-0}"
fi
printf '%s' "$GEO_DB_SETTINGS_JSON" > "$TRACE/settings"
printf '%s' "\${GEO_DB_INVOCATION_JSON:-}" > "$TRACE/invocation"
echo "worker diagnostic"
[[ -z \${DIAGNOSTIC:-} ]] || printf '%s\\n' "$DIAGNOSTIC"
[[ -z \${RESULT:-} ]] || printf '%s' "$RESULT" > "$GEO_DB_RESULT_PATH"
exit "\${WORKER_STATUS:-0}"`,
	);
	env = {
		PATH: `${root}/bin:${process.env.PATH}`,
		TRACE: root,
		RUNNER_TEMP: join(root, "scratch"),
		GITHUB_OUTPUT: join(root, "output"),
		GITHUB_STEP_SUMMARY: join(root, "summary"),
		GITHUB_RUN_ID: "123",
		GITHUB_RUN_ATTEMPT: "2",
		GITHUB_EVENT_NAME: "schedule",
		GEO_DB_CREATED_AT: "2026-12-29T14:17:00Z",
		GEO_DB_EXECUTION_ID: "fixture",
		CLOUDFLARE_ACCOUNT_ID: "a".repeat(32),
		R2_ACCESS_KEY_ID: "access",
		R2_SECRET_ACCESS_KEY: "secret",
		RESULT: JSON.stringify({ ok: true, result: ticket }),
	};
});
afterEach(() => rmSync(root, { recursive: true, force: true }));
const run = (action: string) => {
	const result = spawnSync("bash", [script, action], { env, encoding: "utf8" });
	expect(readdirSync(join(root, "scratch"))).toEqual([]);
	return result;
};
const buildResult = (status: string) =>
	JSON.stringify({
		ok: status !== "failed",
		result: {
			result: {
				status,
				stage: "evidence",
				verdict: "incomplete",
				timingsMs: { sqlite: 1500 },
				files: { cityMmdb: { bytes: 42 } },
			},
		},
	});

it("admits a scheduled private build with the committed settings and returns the ticket", () => {
	const result = run("admit");
	expect(result.status, result.stderr).toBe(0);
	const settings = settingsSchema.parse(JSON.parse(read("settings")));
	expect(settings.storage).toMatchObject({
		endpoint: `https://${"a".repeat(32)}.r2.cloudflarestorage.com`,
		bucket: "geo-db",
	});
	expect(invocationSchema.parse(JSON.parse(read("invocation")))).toEqual({
		trigger: "schedule",
		order: {
			createdAt: "2026-12-29T14:17:00Z",
			runId: "123",
			runAttempt: "2",
		},
		mode: settings.publicationEnabled ? "publish" : "build",
		replayReleaseId: null,
	});
	expect(read("output")).toBe(
		`ticket=${JSON.stringify(ticket)}\nmode=${settings.publicationEnabled ? "publish" : "build"}\n`,
	);
	expect(read("actions")).toBe("admit\nlog\n");
});
it("shows only the benchmark lines of the private admission log", () => {
	env.DIAGNOSTIC =
		"Benchmark import: 9 addresses in 4 networks.\nBenchmark warning: This build uses an earlier benchmark.\n::error::private detail";
	expect(run("admit").stdout.split("\n")).toEqual([
		`Release ${ticket.releaseId}, mode publish.`,
		"Benchmark import: 9 addresses in 4 networks.",
		"::warning::This build uses an earlier benchmark.",
		"",
	]);
});
it("admits a manual replay of a named release", () => {
	Object.assign(env, {
		GITHUB_EVENT_NAME: "workflow_dispatch",
		GEO_DB_MODE: "replay",
		GEO_DB_REPLAY_ID: "original",
	});
	expect(run("admit").status).toBe(0);
	expect(invocationSchema.parse(JSON.parse(read("invocation")))).toMatchObject({
		trigger: "manual",
		mode: "replay",
		replayReleaseId: "original",
	});
});
it.each(["ready", "incomplete"])(
	"summarizes a %s build and keeps its log in R2",
	(status) => {
		env.RESULT = buildResult(status);
		const result = run("build");
		expect(result.status, result.stderr).toBe(0);
		expect(read("summary")).toContain(`Build status: ${status}.`);
		expect(read("summary")).toContain("| sqlite | 2 |");
		expect(read("summary")).toContain("| cityMmdb | 42 |");
		expect(result.stdout.includes("::warning::")).toBe(status === "incomplete");
		expect(result.stdout + result.stderr).not.toContain("worker diagnostic");
		expect(read("saved-log")).toBe("worker diagnostic\n");
	},
);
it("gives a warning if the comparison fails", () => {
	expect(run("compare").stdout).toBe("");
	env.WORKER_STATUS = "1";
	const result = run("compare");
	expect(result.status).toBe(1);
	expect(result.stderr).toContain("worker diagnostic");
	// GitHub reads a warning from the standard output only.
	expect(result.stdout).toMatch(/^::warning::This release has no comparison/);
});
it.each(["worker", "missing-result", "log"])(
	"fails and removes its files after a %s failure",
	(reason) => {
		env.RESULT = buildResult(reason === "worker" ? "failed" : "ready");
		if (reason === "worker") env.WORKER_STATUS = "137";
		if (reason === "missing-result") delete env.RESULT;
		if (reason === "log") env.LOG_STATUS = "1";
		const result = run("build");
		expect(result.status).toBe(reason === "worker" ? 137 : 1);
		if (reason !== "log") expect(result.stderr).toContain("worker diagnostic");
		expect(read("actions")).toBe("build\nlog\n");
	},
);
it.each([
	"action",
	"CLOUDFLARE_ACCOUNT_ID",
	"R2_ACCESS_KEY_ID",
	"R2_SECRET_ACCESS_KEY",
	"disk",
])("stops before the worker starts when %s is not correct", (reason) => {
	if (reason === "disk") shim("df", 'printf "x\\nx 1 1 1048576 1 x\\n"');
	else if (reason !== "action") env[reason] = "";
	expect(run(reason === "action" ? "unknown" : "build").status).not.toBe(0);
	expect(read("actions")).toBe("");
});
