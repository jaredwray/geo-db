import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { gzipSQLite } from "../../src/export/gzip.js";

vi.mock("node:fs", async (importOriginal) => ({
	...(await importOriginal<typeof import("node:fs")>()),
}));

const directories: string[] = [];
afterEach(() => {
	vi.restoreAllMocks();
	for (const directory of directories.splice(0))
		fs.rmSync(directory, { recursive: true, force: true });
});

it.each(["source", "destination"])(
	"waits for source closure after a gzip %s failure",
	async (failure) => {
		const directory = fs.mkdtempSync(join(tmpdir(), "gzip-export-"));
		directories.push(directory);
		const input = join(directory, "input.sqlite");
		fs.writeFileSync(input, Buffer.alloc(2 * 1024 * 1024, 42));
		const read = vi.spyOn(fs, "createReadStream");
		await expect(
			gzipSQLite(
				failure === "source" ? join(directory, "missing") : input,
				failure === "destination" ? directory : join(directory, "output.gz"),
			),
		).rejects.toThrow();
		expect(read.mock.results[0].value.closed).toBe(true);
	},
);
