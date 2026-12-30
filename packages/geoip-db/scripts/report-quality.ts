import { readFileSync } from "node:fs";
import { runQualityReport } from "../src/validate/quality/command.js";

const [configuration, ...extra] = process.argv.slice(2);
if (!configuration || extra.length)
	throw new Error("Usage: pnpm quality:report CONFIG.json");
try {
	const report = await runQualityReport(
		JSON.parse(readFileSync(configuration, "utf8")),
		(message) => console.error(message),
	);
	console.log(`Benchmark quality: ${report.verdict}`);
	process.exitCode = report.verdict === "pass" ? 0 : 1;
} catch (error) {
	console.error(error);
	process.exitCode = 1;
}
