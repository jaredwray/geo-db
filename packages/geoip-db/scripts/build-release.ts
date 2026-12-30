import { readFileSync } from "node:fs";
import { errorMessage } from "../src/errors.js";
import { runBuildCommand } from "../src/orchestrate/command.js";

const [configuration, ...extra] = process.argv.slice(2);
if (!configuration || extra.length)
	throw new Error("Usage: pnpm release:build CONFIG.json");
try {
	const result = await runBuildCommand(
		JSON.parse(readFileSync(configuration, "utf8")),
		process.env,
		(message) => console.error(message),
	);
	console.log(JSON.stringify(result));
	process.exitCode = result.status === "ready" ? 0 : 1;
} catch (error) {
	console.error(errorMessage(error));
	process.exitCode = 1;
}
