import { createHash } from "node:crypto";
import {
	mkdirSync,
	mkdtempSync,
	rmSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { snapshotFile } from "../../src/sources/snapshot.js";

let dir: string;

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "snapshot-"));
});

afterEach(() => {
	rmSync(dir, { recursive: true, force: true });
});

describe("snapshotFile", () => {
	it("digests every byte and records the file's modification time", async () => {
		const path = join(dir, "source.bin");
		const content = Buffer.alloc(200_000, 7);
		writeFileSync(path, content);
		const written = new Date("2026-09-01T12:34:56.000Z");
		utimesSync(path, written, written);
		expect(await snapshotFile(path)).toEqual({
			retrievedAt: "2026-09-01T12:34:56.000Z",
			bytes: 200_000,
			sha256: createHash("sha256").update(content).digest("hex"),
		});
	});

	it("records an empty file", async () => {
		const path = join(dir, "empty.txt");
		writeFileSync(path, "");
		expect(await snapshotFile(path)).toMatchObject({
			bytes: 0,
			sha256: createHash("sha256").update("").digest("hex"),
		});
	});

	it("names the path when the file cannot be read", async () => {
		const missing = join(dir, "missing.txt");
		await expect(snapshotFile(missing)).rejects.toThrow(
			`Unable to read ${missing}: ENOENT: no such file or directory, open '${missing}'`,
		);
		const directory = join(dir, "directory");
		mkdirSync(directory);
		await expect(snapshotFile(directory)).rejects.toThrow(
			`Unable to read ${directory}: EISDIR: illegal operation on a directory, read`,
		);
	});
});
