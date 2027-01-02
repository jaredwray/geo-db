import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { runExecutionCommand } from "../../src/execution/command.js";
import { fixture, runtime } from "./fixture.js";

const mocks = vi.hoisted(() => ({
	runtime: vi.fn(),
	stores: vi.fn(),
	list: vi.fn(),
	admit: vi.fn(),
	run: vi.fn(),
	retention: vi.fn(),
	latest: vi.fn(),
	completion: vi.fn(),
}));
vi.mock("../../src/execution/inputs.js", () => ({
	readRuntime: mocks.runtime,
}));
vi.mock("../../src/execution/storage.js", () => ({
	executionStores: mocks.stores,
	listObjects: mocks.list,
}));
vi.mock("../../src/execution/admit.js", () => ({
	admitExecution: mocks.admit,
}));
vi.mock("../../src/execution/run.js", () => ({
	runFrozenExecution: mocks.run,
}));
vi.mock("../../src/execution/retention.js", () => ({
	auditRetention: mocks.retention,
}));
vi.mock("../../src/execution/completion.js", () => ({
	scheduledCompletion: mocks.completion,
}));
vi.mock("../../src/publish/records.js", async (original) => ({
	...(await original<typeof import("../../src/publish/records.js")>()),
	readLatest: mocks.latest,
}));
let root: string,
	environment: NodeJS.ProcessEnv,
	env: ReturnType<typeof fixture>,
	destroy: ReturnType<typeof vi.fn>;
beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "execution-command-"));
	env = fixture();
	environment = {
		GEO_DB_SETTINGS_JSON: JSON.stringify(env.settings),
		GEO_DB_INVOCATION_JSON: JSON.stringify(env.invocation),
		GEO_DB_WORKSPACE: root,
		GEO_DB_TICKET_JSON: JSON.stringify(env.ticket),
		GEO_DB_EXECUTION_ID: "fixture",
	};
	mocks.runtime.mockResolvedValue(runtime);
	destroy = vi.fn();
	mocks.stores.mockReturnValue({ ...env, client: { destroy } });
	mocks.list.mockResolvedValue([]);
	mocks.latest.mockResolvedValue(null);
	mocks.completion.mockResolvedValue({ overdue: false });
});
afterEach(() => {
	vi.resetAllMocks();
	vi.useRealTimers();
	rmSync(root, { recursive: true, force: true });
});
const run = (action: string) =>
	runExecutionCommand(action, environment, root, vi.fn());
it("admits a request and closes the client", async () => {
	mocks.admit.mockResolvedValue(env.ticket);
	expect(await run("admit")).toEqual({ ok: true, result: env.ticket });
	expect(mocks.stores).toHaveBeenCalledWith(env.settings, environment);
	expect(destroy).toHaveBeenCalledOnce();
});
it.each(["build", "compare", "publish", "recover", "cancel", "fail"])(
	"runs %s with the admitted ticket",
	async (action) => {
		mocks.run.mockResolvedValue({ ok: false });
		expect((await run(action)).ok).toBe(action === "fail");
		expect(mocks.run).toHaveBeenCalledWith(
			expect.anything(),
			action,
			expect.objectContaining({
				ticket: env.ticket,
				runtime,
				environment,
			}),
			expect.any(String),
			expect.any(Function),
		);
	},
);
it.each([false, true])(
	"checks schedule health with latest present=%s",
	async (present) => {
		vi.useFakeTimers({ toFake: ["Date"] });
		vi.setSystemTime(new Date("2026-09-20T08:00:00Z"));
		if (present) {
			mocks.list.mockResolvedValue([{}]);
			mocks.latest.mockResolvedValue({
				value: {
					releaseId: "fixture",
					publishedAt: "2026-09-20T01:00:00Z",
					order: { createdAt: "2026-09-20T00:23:00Z" },
				},
			});
		}
		expect((await run("health")).ok).toBe(present);
	},
);
it("reports retention without deletion and separates public keys", async () => {
	const keys = [
		"index.json",
		"latest.json",
		"releases/one/a",
		"runs/one/a",
		"sources/b",
	];
	mocks.list.mockResolvedValue(keys.map((key) => ({ key })));
	mocks.retention.mockResolvedValue({ deletedObjects: 0 });
	expect(await run("retention")).toEqual({
		ok: true,
		result: { deletedObjects: 0 },
	});
	expect(mocks.retention).toHaveBeenCalledWith(
		expect.anything(),
		{
			private: [{ key: "runs/one/a" }, { key: "sources/b" }],
			public: [
				{ key: "index.json" },
				{ key: "latest.json" },
				{ key: "releases/one/a" },
			],
		},
		expect.any(Date),
	);
});
it("closes storage on failed execution", async () => {
	mocks.run.mockRejectedValue(new Error("failed"));
	await expect(run("build")).rejects.toThrow("failed");
	expect(destroy).toHaveBeenCalledOnce();
});
it("archives private console diagnostics", async () => {
	const { writeFileSync } = await import("node:fs");
	writeFileSync(join(root, "console.log"), "private diagnostic");
	environment.GEO_DB_LOG_ACTION = "build";
	expect((await run("log")).ok).toBe(true);
	expect(
		[...env.control.objects.keys()].some((key) =>
			/^dispatches\/[^/]+\/build\/.+\/console\./.test(key),
		),
	).toBe(true);
});
it("alarms when admission succeeded but the scheduled build never completed", async () => {
	vi.useFakeTimers({ toFake: ["Date"] });
	vi.setSystemTime(new Date("2026-09-20T08:00:00Z"));
	mocks.list.mockResolvedValue([{ key: "marker" }]);
	mocks.latest.mockResolvedValue({
		value: {
			releaseId: "fixture",
			publishedAt: "2026-09-20T01:00:00Z",
			order: { createdAt: "2026-09-20T00:23:00Z" },
		},
	});
	mocks.completion.mockResolvedValue({ overdue: true });
	expect((await run("health")).ok).toBe(false);
});
