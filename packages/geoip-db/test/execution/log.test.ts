import * as fs from "node:fs";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { archiveExecutionLog } from "../../src/execution/log.js";
import { MemoryStore } from "../release/memory-store.js";

vi.mock("node:fs", async (original) => ({
	...(await original<typeof import("node:fs")>()),
}));
let root: string;
beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "execution-log-"));
});
afterEach(() => {
	vi.restoreAllMocks();
	rmSync(root, { recursive: true, force: true });
});
it.each([0, 10, 16 * 1024 ** 2 + 1])(
	"retains and verifies the bounded tail of a %s-byte private log",
	async (size) => {
		writeFileSync(join(root, "console.log"), Buffer.alloc(size, 65));
		const store = new MemoryStore();
		const report = await archiveExecutionLog(
			store,
			root,
			"https://executor/id",
			"build",
		);
		expect(report.truncated).toBe(size > 16 * 1024 ** 2);
		expect(report.totalBytes).toBe(size);
		expect(store.objects.get(report.key)?.bytes.length).toBe(
			Math.min(size, 16 * 1024 ** 2),
		);
		expect(
			[...store.objects.keys()].every((key) => key.startsWith("dispatches/")),
		).toBe(true);
	},
);
it("fails on a log truncated during reading and closes its descriptor", async () => {
	writeFileSync(join(root, "console.log"), "private");
	vi.spyOn(fs, "readSync").mockReturnValue(0);
	const close = vi.spyOn(fs, "closeSync");
	await expect(
		archiveExecutionLog(new MemoryStore(), root, "id", "build"),
	).rejects.toThrow("changed");
	expect(close).toHaveBeenCalledOnce();
});
