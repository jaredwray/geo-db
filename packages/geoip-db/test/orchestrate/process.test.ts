import * as subprocess from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { runBuildStage } from "../../src/orchestrate/process.js";

vi.mock("node:child_process", async (original) => ({
	...(await original<typeof import("node:child_process")>()),
}));
let directory: string, child: EventEmitter & { pid?: number };
beforeEach(() => {
	directory = mkdtempSync(join(tmpdir(), "build-process-"));
	child = Object.assign(new EventEmitter(), { pid: 424242 });
	vi.spyOn(subprocess, "spawn").mockReturnValue(
		child as ReturnType<typeof subprocess.spawn>,
	);
	vi.spyOn(process, "kill").mockReturnValue(true);
});
afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllEnvs();
	vi.useRealTimers();
	rmSync(directory, { recursive: true, force: true });
});
it("runs an offline child with private inputs, no R2 credentials, and task-scoped scratch", async () => {
	vi.stubEnv("R2_ACCESS_KEY_ID", "secret");
	vi.stubEnv("R2_LEGACY_SECRET", "secret");
	vi.stubEnv("GOMEMLIMIT", "2GiB");
	const pending = runBuildStage("sqlite", { test: 1 }, directory, 1000);
	writeFileSync(join(directory, "sqlite-result.json"), '{"completed":true}');
	child.emit("close", 0, null);
	expect(await pending).toEqual({ completed: true });
	expect(
		JSON.parse(readFileSync(join(directory, "sqlite-input.json"), "utf8")),
	).toEqual({ test: 1 });
	const args = vi.mocked(subprocess.spawn).mock.calls[0];
	expect(args[0]).toBe(process.execPath);
	const options = args[2] as { env: NodeJS.ProcessEnv; detached: boolean };
	expect(options.detached).toBe(true);
	expect(Object.keys(options.env).some((key) => key.startsWith("R2_"))).toBe(
		false,
	);
	expect(options.env.GOMEMLIMIT).toBe("2GiB");
	expect(options.env.TMPDIR).toBe(join(directory, "tmp"));
});
it.each([
	{ code: 1, signal: null },
	{ code: null, signal: "SIGTERM" },
])("reaps failed stage descendants: %j", async ({ code, signal }) => {
	const pending = runBuildStage("sqlite", {}, directory, 1000);
	const assertion = expect(pending).rejects.toThrow(
		`failed (${code ?? signal})`,
	);
	child.emit("close", code, signal);
	await assertion;
	expect(process.kill).toHaveBeenCalledWith(-424242, "SIGKILL");
});
it("propagates spawn errors", async () => {
	const pending = runBuildStage("sqlite", {}, directory, 1000);
	const assertion = expect(pending).rejects.toThrow("spawn failed");
	child.emit("error", new Error("spawn failed"));
	await assertion;
});
it.each(["normal", "missing-pid", "gone", "kill-failed"])(
	"times out and waits for close: %s",
	async (mode) => {
		vi.useFakeTimers();
		if (mode === "missing-pid") delete child.pid;
		if (mode === "gone" || mode === "kill-failed")
			vi.mocked(process.kill).mockImplementation(() => {
				throw Object.assign(new Error("kill failed"), {
					code: mode === "gone" ? "ESRCH" : "EPERM",
				});
			});
		const pending = runBuildStage("sqlite", {}, directory, 10);
		let settled = false;
		void pending.then(
			() => {
				settled = true;
			},
			() => {
				settled = true;
			},
		);
		await vi.advanceTimersByTimeAsync(10);
		expect(settled).toBe(false);
		const assertion = expect(pending).rejects.toThrow(
			mode === "kill-failed" ? "kill failed" : "timed out",
		);
		child.emit("close", null, "SIGKILL");
		await assertion;
		expect(vi.getTimerCount()).toBe(0);
	},
);
it("does not accept an absent or malformed child completion record", async () => {
	const pending = runBuildStage("sqlite", {}, directory, 1000);
	const assertion = expect(pending).rejects.toThrow("ENOENT");
	child.emit("close", 0, null);
	await assertion;
});
it.each([null, undefined, "kill failed", 7])(
	"rejects a non-Error termination failure after reaping the child: %s",
	async (thrown) => {
		vi.useFakeTimers();
		vi.mocked(process.kill).mockImplementation(() => {
			throw thrown;
		});
		const pending = runBuildStage("sqlite", {}, directory, 10);
		const assertion = expect(pending).rejects.toBe(thrown);
		await vi.advanceTimersByTimeAsync(10);
		child.emit("close", 0, null);
		await assertion;
		expect(vi.getTimerCount()).toBe(0);
	},
);
