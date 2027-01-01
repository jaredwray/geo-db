import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { compareDatabases } from "../src/compare/command.js";

const [configuration, ...extra] = process.argv.slice(2);
if (!configuration || extra.length)
	throw new Error("Usage: pnpm quality:compare CONFIG.json");
const read = (path: string | URL) => JSON.parse(readFileSync(path, "utf8"));
const config = (name: string) =>
	read(new URL(`../config/${name}.json`, import.meta.url));
try {
	const settings = config("weekly-build");
	const result = await compareDatabases(read(configuration), {
		settings,
		policy: config(basename(settings.policy.key, ".json")),
	});
	console.log(JSON.stringify(result, null, 2));
} catch (error) {
	console.error(error);
	process.exitCode = 1;
}
