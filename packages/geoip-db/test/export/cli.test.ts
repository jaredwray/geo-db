import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const exportDatabase = vi.hoisted(() => vi.fn());
vi.mock("../../src/export/build.js", () => ({
	exportPublicDatabase: exportDatabase,
}));
let directory: string;
const argv = process.argv;
beforeEach(() => {
	vi.resetModules();
	exportDatabase.mockReset().mockResolvedValue({ complete: true });
	directory = fs.mkdtempSync(join(tmpdir(), "export-cli-"));
	vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
	process.argv = argv;
	vi.restoreAllMocks();
	fs.rmSync(directory, { recursive: true, force: true });
});
it.each([[], ["config", "extra"]])(
	"rejects invalid export CLI arguments %j",
	async (...args) => {
		process.argv = ["node", "export-public.ts", ...args];
		await expect(import("../../scripts/export-public.ts")).rejects.toThrow(
			"Usage:",
		);
		expect(exportDatabase).not.toHaveBeenCalled();
	},
);
it("loads the exact operator configuration and prints the verified result", async () => {
	const configuration = {
		releaseId: "test-release",
		sqlite: { path: "private.sqlite" },
	};
	const path = join(directory, "config.json");
	fs.writeFileSync(path, JSON.stringify(configuration));
	process.argv = ["node", "export-public.ts", path];
	await import("../../scripts/export-public.ts");
	expect(exportDatabase).toHaveBeenCalledWith(configuration);
	expect(console.log).toHaveBeenCalledWith(
		JSON.stringify({ complete: true }, null, 2),
	);
});
