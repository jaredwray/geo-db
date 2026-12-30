import {
	mkdirSync,
	mkdtempSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { cleanupAfter, encode, inventory, sha256 } from "../src/files.js";

it("returns the value and cleans up after success", async () => {
	const cleanup = vi.fn();
	await expect(cleanupAfter(async () => 42, cleanup)).resolves.toBe(42);
	expect(cleanup).toHaveBeenCalledOnce();
});
it("preserves the primary failure when cleanup succeeds", async () => {
	const primary = new Error("read failed");
	await expect(
		cleanupAfter(
			async () => {
				throw primary;
			},
			() => {},
		),
	).rejects.toBe(primary);
});
it.each([false, true])(
	"reports cleanup failures without losing the primary error (primary failure: %s)",
	async (primaryFails) => {
		const primary = new Error("read failed"),
			cleanup = new Error("cleanup failed");
		await expect(
			cleanupAfter(
				async () => {
					if (primaryFails) throw primary;
					return 1;
				},
				() => {
					throw cleanup;
				},
			),
		).rejects.toMatchObject({
			errors: primaryFails ? [primary, cleanup] : [cleanup],
		});
	},
);
it("inventories exact nested bytes in stable order and rejects symlinks", () => {
	const directory = mkdtempSync(join(tmpdir(), "site-inventory-"));
	try {
		mkdirSync(join(directory, "nested"));
		writeFileSync(join(directory, "z.txt"), "z");
		writeFileSync(join(directory, "a.json"), encode({ text: "é" }));
		writeFileSync(join(directory, "nested", "b.txt"), "b");
		expect(inventory(directory)).toEqual([
			{
				path: "a.json",
				sha256: sha256(encode({ text: "é" })),
				bytes: Buffer.byteLength(encode({ text: "é" })),
			},
			{ path: "nested/b.txt", sha256: sha256("b"), bytes: 1 },
			{ path: "z.txt", sha256: sha256("z"), bytes: 1 },
		]);
		symlinkSync("z.txt", join(directory, "alias"));
		expect(() => inventory(directory)).toThrow("regular files");
	} finally {
		rmSync(directory, { recursive: true });
	}
});
it("preserves UTF-8 byte ordering for Unicode filenames", () => {
	const directory = mkdtempSync(join(tmpdir(), "site-inventory-unicode-"));
	try {
		// UTF-16 string comparison would put the supplementary character first.
		for (const name of ["\u{10000}.txt", "\ue000.txt", "z.txt", "é.txt"])
			writeFileSync(join(directory, name), "content");
		expect(inventory(directory).map((file) => file.path)).toEqual([
			"z.txt",
			"é.txt",
			"\ue000.txt",
			"\u{10000}.txt",
		]);
	} finally {
		rmSync(directory, { recursive: true });
	}
});
