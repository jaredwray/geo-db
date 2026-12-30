import { execFile } from "node:child_process";
import { relative } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execute = promisify(execFile);
/** Pinned CLI in a child process; no update checks, GitHub content, or AI enrichment. */
export async function runDocula(sitePath: string, output: string) {
	await execute(
		process.execPath,
		[
			fileURLToPath(new URL("../bin/docula.js", import.meta.resolve("docula"))),
			"build",
			"--site",
			".",
			"--output",
			relative(sitePath, output),
		],
		{
			cwd: sitePath,
			env: { ...process.env, NO_UPDATE_NOTIFIER: "1" },
			timeout: 120000,
			maxBuffer: 1024 * 1024,
		},
	);
}
