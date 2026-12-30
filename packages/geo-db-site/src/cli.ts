import { mkdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { buildSite } from "./build.js";

const [
	configuration = fileURLToPath(
		new URL("../config/empty.json", import.meta.url),
	),
	outputParent = fileURLToPath(new URL("../dist/", import.meta.url)),
	...extra
] = process.argv.slice(2);
try {
	if (extra.length)
		throw new Error("Usage: pnpm build [CONFIG.json [OUTPUT_PARENT]]");
	const config: unknown = JSON.parse(readFileSync(configuration, "utf8"));
	mkdirSync(outputParent, { recursive: true, mode: 0o700 });
	console.log(
		JSON.stringify(
			await buildSite(config, outputParent, new Date().toISOString()),
		),
	);
	process.exitCode = 0;
} catch (error) {
	console.error(error);
	process.exitCode = 1;
}
