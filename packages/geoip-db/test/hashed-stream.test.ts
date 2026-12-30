import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
import { writeHashedStream } from "../src/hashed-stream.js";

const directories: string[] = [];
function destination() {
	const directory = mkdtempSync(join(tmpdir(), "hashed-stream-"));
	directories.push(directory);
	return join(directory, "artifact");
}
afterEach(() => {
	for (const directory of directories.splice(0))
		rmSync(directory, { recursive: true, force: true });
});

describe("writeHashedStream", () => {
	it("hashes and counts binary bytes across chunks without changing their contents", async () => {
		const chunks = [Buffer.from([0, 255, 128]), Buffer.from("Montréal")];
		const expected = Buffer.concat(chunks);
		const path = destination();
		expect(await writeHashedStream(Readable.from(chunks), path)).toEqual({
			sha256: createHash("sha256").update(expected).digest("hex"),
			bytes: expected.length,
		});
		expect(readFileSync(path)).toEqual(expected);
	});

	it("reports an empty stream so callers can enforce their own size requirements", async () => {
		const path = destination();
		expect(await writeHashedStream(Readable.from([]), path)).toEqual({
			sha256: createHash("sha256").digest("hex"),
			bytes: 0,
		});
		expect(readFileSync(path)).toHaveLength(0);
	});

	it("propagates file write failures and destroys the input", async () => {
		const input = Readable.from([Buffer.from("data")]);
		await expect(
			writeHashedStream(input, join(destination(), "missing-parent", "file")),
		).rejects.toMatchObject({ code: "ENOENT" });
		expect(input.destroyed).toBe(true);
	});
});
