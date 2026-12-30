import { readFileSync } from "node:fs";
import { errorMessage } from "../src/errors.js";
import { runPublisherCommand } from "../src/publish/command.js";

const [configuration, ...extra] = process.argv.slice(2);
if (!configuration || extra.length)
	throw new Error("Usage: pnpm release:publish CONFIG.json");
try {
	const result = await runPublisherCommand(
		JSON.parse(readFileSync(configuration, "utf8")),
		process.env,
	);
	console.log(JSON.stringify(result));
	process.exitCode =
		result !== null && "outcome" in result && result.outcome === "archived"
			? 2
			: 0;
} catch (error) {
	console.error(errorMessage(error));
	process.exitCode = 1;
}
