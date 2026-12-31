import { readFileSync } from "node:fs";
import {
	runAtlasImport,
	runBenchmarkApproval,
	runIndependenceTest,
} from "../src/validate/quality/atlas-command.js";

const commands: Record<string, (input: unknown) => Promise<unknown>> = {
	import: (input) => runAtlasImport(input),
	approve: runBenchmarkApproval,
	independence: runIndependenceTest,
};
const [name, configuration, ...extra] = process.argv.slice(2);
if (!Object.hasOwn(commands, name ?? "") || !configuration || extra.length)
	throw new Error(
		"Usage: atlas-benchmark.ts import|approve|independence CONFIG.json",
	);
try {
	const result = await commands[name](
		JSON.parse(readFileSync(configuration, "utf8")),
	);
	console.log(JSON.stringify(result, null, 2));
} catch (error) {
	console.error(error);
	process.exitCode = 1;
}
