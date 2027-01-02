import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { scheduledCompletion } from "../../src/execution/completion.js";
import { runFrozenExecution } from "../../src/execution/run.js";
import { encode } from "../../src/publish/records.js";
import { fixture } from "./fixture.js";

const mocks = vi.hoisted(() => ({
	build: vi.fn(),
	publish: vi.fn(),
	recover: vi.fn(),
	handoff: vi.fn(),
	compare: vi.fn(),
}));
vi.mock("../../src/orchestrate/build.js", () => ({
	runReleaseBuild: mocks.build,
}));
vi.mock("../../src/publish/publisher.js", () => ({
	publishRelease: mocks.publish,
	recoverPublication: mocks.recover,
}));
vi.mock("../../src/execution/handoff.js", () => ({
	restoreHandoff: mocks.handoff,
}));
vi.mock("../../src/execution/comparison.js", () => ({
	compareBuild: mocks.compare,
}));
let root: string, env: ReturnType<typeof fixture>;
const seal = () => {
	env.seal();
	env.control.set(
		`runs/${env.ticket.releaseId}/publication.json`,
		encode({
			schemaVersion: "1",
			state: "active",
			bindingSha256: env.ticket.requestSha256,
		}),
	);
};
beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "execution-run-"));
	env = fixture();
	seal();
});
afterEach(() => {
	vi.resetAllMocks();
	rmSync(root, { recursive: true, force: true });
});
const run = (action: Parameters<typeof runFrozenExecution>[1]) =>
	runFrozenExecution(
		{ ...env, uploader: { upload: vi.fn() } },
		action,
		{
			ticket: env.ticket,
			settings: env.settings,
			runtime: env.runtime,
			executionId: "https://github.com/jaredwray/geo-db/actions/runs/123",
			environment: { MAXMIND_ACCOUNT_ID: "1" },
		},
		mkdtempSync(join(root, "run-")),
		vi.fn(),
	);
it.each(["build", "compare", "publish", "recover", "cancel", "fail"] as const)(
	"records start and durable %s completion",
	async (action) => {
		mocks.build.mockResolvedValue({ status: "ready" });
		mocks.publish.mockResolvedValue({ outcome: "published" });
		mocks.recover.mockResolvedValue({ outcome: "published" });
		mocks.handoff.mockResolvedValue({ fixture: true });
		mocks.compare.mockResolvedValue({ key: "comparison" });
		const result = await run(action);
		expect(result.ok).toBe(action !== "fail");
		const records = [...env.control.objects.keys()].filter((key) =>
			key.includes(`/executions/${action}/`),
		);
		expect(records).toHaveLength(2);
		expect(
			JSON.parse(env.control.objects.get(records[1])?.bytes.toString()),
		).toEqual(result);
		if (action === "compare")
			expect(mocks.compare).toHaveBeenCalledWith(
				expect.objectContaining({ api: env.api }),
				env.ticket,
				{ MAXMIND_ACCOUNT_ID: "1" },
				expect.any(String),
			);
		if (action === "publish")
			expect(mocks.publish).toHaveBeenCalledWith(
				expect.objectContaining({ api: env.api }),
				{ fixture: true },
			);
	},
);
it.each([
	["build", "incomplete", true],
	["publish", "incomplete", false],
	["build", "failed", false],
] as const)(
	"completes a %s request with status %s: %s",
	async (mode, status, ok) => {
		env.execution.request.mode = mode;
		seal();
		mocks.build.mockResolvedValue({ status });
		expect((await run("build")).ok).toBe(ok);
		// A second run of the same job must not change the result.
		expect((await run("build")).ok).toBe(ok);
		env.control.set("marker", encode(env.ticket));
		expect(
			(await scheduledCompletion(env.control, "marker", new Date("2026-12-01")))
				.overdue,
		).toBe(!ok);
		expect(mocks.publish).not.toHaveBeenCalled();
	},
);
it("retains private diagnostics on execution failure", async () => {
	mocks.build.mockRejectedValue(new Error("private failure"));
	expect((await run("build")).result).toEqual({
		reason: "execution-failed",
		diagnostic: "private failure",
	});
});
it.each(["settings", "runtime"])(
	"rejects changed %s before starting work",
	async (field) => {
		if (field === "settings") env.settings.intake.timeoutMs++;
		else env.runtime.commit = "b".repeat(40);
		await expect(run("build")).rejects.toThrow();
		expect(mocks.build).not.toHaveBeenCalled();
	},
);
it("refuses recovery of a private build", async () => {
	env.execution.request.mode = "build";
	env.seal();
	expect((await run("recover")).ok).toBe(false);
	expect(mocks.recover).not.toHaveBeenCalled();
});
