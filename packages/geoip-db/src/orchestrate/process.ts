import { spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { encode } from "../publish/records.js";
import type { BuildStage } from "./stage.js";

/** Child stages inherit only the runtime environment; their tasks never contact storage. */
export async function runBuildStage(
	stage: BuildStage,
	input: unknown,
	directory: string,
	timeoutMs: number,
): Promise<unknown> {
	const configuration = join(directory, `${stage}-input.json`);
	const result = join(directory, `${stage}-result.json`);
	writeFileSync(configuration, encode(input), { flag: "wx" });
	const environment: NodeJS.ProcessEnv = {
		...Object.fromEntries(
			Object.entries(process.env).filter(([name]) => !name.startsWith("R2_")),
		),
		TMPDIR: join(directory, "tmp"),
	};
	const child = spawn(
		process.execPath,
		[
			"--import",
			import.meta.resolve("tsx"),
			fileURLToPath(new URL("../../scripts/build-stage.ts", import.meta.url)),
			stage,
			configuration,
			result,
		],
		{
			detached: true,
			stdio: "inherit",
			env: environment,
		},
	);
	await new Promise<void>((resolve, reject) => {
		let expired = false;
		let terminationError: unknown;
		let terminationFailed = false;
		const terminate = () => {
			if (child.pid !== undefined) {
				try {
					process.kill(-child.pid, "SIGKILL");
				} catch (error) {
					if (
						(error as NodeJS.ErrnoException | null | undefined)?.code !==
						"ESRCH"
					) {
						terminationError = error;
						terminationFailed = true;
					}
				}
			}
		};
		const timer = setTimeout(() => {
			expired = true;
			terminate();
		}, timeoutMs);
		child.once("error", (error) => {
			clearTimeout(timer);
			reject(error);
		});
		child.once("close", (code, signal) => {
			clearTimeout(timer);
			if (code !== 0) terminate();
			if (terminationFailed) reject(terminationError);
			else if (expired) reject(new Error(`Build stage ${stage} timed out`));
			else if (code !== 0)
				reject(new Error(`Build stage ${stage} failed (${code ?? signal})`));
			else resolve();
		});
	});
	return JSON.parse(readFileSync(result, "utf8"));
}
