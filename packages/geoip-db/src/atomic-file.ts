import { mkdirSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { basename, dirname, join } from "node:path";

/** Stage beside the destination so successful writes can replace it atomically. */
export async function writeFileAtomically(
	destPath: string,
	write: (temporaryPath: string) => Promise<void>,
): Promise<void> {
	const parent = dirname(destPath);
	mkdirSync(parent, { recursive: true });
	const temporaryDir = mkdtempSync(join(parent, `.${basename(destPath)}-`));
	try {
		const temporaryPath = join(temporaryDir, "content");
		await write(temporaryPath);
		renameSync(temporaryPath, destPath);
	} finally {
		rmSync(temporaryDir, { recursive: true, force: true });
	}
}
