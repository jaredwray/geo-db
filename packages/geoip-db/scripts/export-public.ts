import { readFileSync } from "node:fs";
import { exportPublicDatabase } from "../src/export/build.js";

const [configuration, ...extra] = process.argv.slice(2);
if (!configuration || extra.length)
	throw new Error("Usage: pnpm release:export CONFIGURATION.json");
const result = await exportPublicDatabase(
	JSON.parse(readFileSync(configuration, "utf8")),
);
console.log(JSON.stringify(result, null, 2));
