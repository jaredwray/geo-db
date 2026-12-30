import { readFileSync } from "node:fs";
import { HttpReleaseReader } from "../src/publish/http.js";
import { buildReleaseReports } from "../src/reporting/build.js";
import { reportingOptionsSchema } from "../src/reporting/schema.js";

const [configuration, ...extra] = process.argv.slice(2);
if (!configuration || extra.length)
	throw new Error("Usage: pnpm release:report CONFIG.json");
try {
	const options = reportingOptionsSchema.parse(
		JSON.parse(readFileSync(configuration, "utf8")),
	);
	const result = await buildReleaseReports(
		new HttpReleaseReader(options.origin),
		options,
	);
	console.log(JSON.stringify(result));
	process.exitCode = 0;
} catch (error) {
	console.error(error);
	process.exitCode = 1;
}
