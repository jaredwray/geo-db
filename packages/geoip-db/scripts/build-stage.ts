import { readFileSync, writeFileSync } from "node:fs";
import { errorMessage } from "../src/errors.js";
import {
	buildStageSchema,
	executeBuildStage,
} from "../src/orchestrate/stage.js";
import { encode } from "../src/publish/records.js";

const [stage, configuration, result, ...extra] = process.argv.slice(2);
if (!stage || !configuration || !result || extra.length)
	throw new Error("Usage: build-stage STAGE CONFIG.json RESULT.json");
try {
	const output = await executeBuildStage(
		buildStageSchema.parse(stage),
		JSON.parse(readFileSync(configuration, "utf8")),
	);
	writeFileSync(result, encode(output), { flag: "wx" });
} catch (error) {
	console.error(errorMessage(error));
	process.exitCode = 1;
}
