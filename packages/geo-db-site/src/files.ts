import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const encode = (value: unknown) => `${JSON.stringify(value)}\n`;
export const sha256 = (value: string | Buffer) =>
	createHash("sha256").update(value).digest("hex");

/** Cleanup errors remain visible alongside the operation that failed. */
export async function cleanupAfter<T>(
	run: () => Promise<T>,
	cleanup: () => void,
) {
	let result: T;
	try {
		result = await run();
	} catch (error) {
		try {
			cleanup();
		} catch (cleanupError) {
			throw new AggregateError(
				[error, cleanupError],
				"Site operation and cleanup failed",
			);
		}
		throw error;
	}
	try {
		cleanup();
	} catch (cleanupError) {
		throw new AggregateError([cleanupError], "Site cleanup failed");
	}
	return result;
}

/** Inventory generated regular files only, rejecting links and special files. */
export function inventory(
	directory: string,
	prefix = "",
): { path: string; sha256: string; bytes: number }[] {
	return readdirSync(directory, { withFileTypes: true })
		.map((entry) => ({ entry, nameBytes: Buffer.from(entry.name) }))
		.sort((a, b) => Buffer.compare(a.nameBytes, b.nameBytes))
		.flatMap(({ entry }) => {
			const relative = `${prefix}${entry.name}`;
			const path = join(directory, entry.name);
			if (entry.isDirectory()) return inventory(path, `${relative}/`);
			if (!entry.isFile())
				throw new Error("Site output must contain regular files only");
			const bytes = readFileSync(path);
			return [{ path: relative, sha256: sha256(bytes), bytes: bytes.length }];
		});
}
