import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { errorMessage } from "../src/errors.js";
import { runExecutionCommand } from "../src/execution/command.js";

const [action, ...extra] = process.argv.slice(2);
if (!action || extra.length) throw new Error("Usage: pnpm release:run ACTION");
try {
	const result = await runExecutionCommand(
		action,
		process.env,
		resolve(import.meta.dirname, "../../.."),
		(message) => console.error(message),
	);
	const body = `${JSON.stringify(result)}\n`;
	if (process.env.GEO_DB_RESULT_PATH)
		writeFileSync(process.env.GEO_DB_RESULT_PATH, body, { flag: "wx" });
	console.log(body.trim());
	process.exitCode = result.ok ? 0 : 1;
} catch (error) {
	console.error(errorMessage(error));
	process.exitCode = 1;
}
