import { readFileSync } from "node:fs";
import { runReleaseValidation } from "../src/validate/release/command.js";

const [configuration, ...extra] = process.argv.slice(2);
if (!configuration || extra.length)
	throw new Error("Usage: pnpm release:validate CONFIG.json");
try {
	const report = await runReleaseValidation(
		JSON.parse(readFileSync(configuration, "utf8")),
		(message) => console.error(message),
	);
	console.log(`Release validation: ${report.verdict}`);
	process.exitCode = report.verdict === "pass" ? 0 : 1;
} catch (error) {
	console.error(error);
	process.exitCode = 1;
}
