import { readFileSync } from "node:fs";
import { z } from "zod";
import {
	fetchRelease,
	fetchReleaseOptionsSchema,
} from "../src/publish/download.js";
import { HttpReleaseReader } from "../src/publish/http.js";

const [configuration, ...extra] = process.argv.slice(2);
if (!configuration || extra.length)
	throw new Error("Usage: pnpm release:fetch CONFIG.json");
try {
	const { origin, ...options } = fetchReleaseOptionsSchema
		.extend({ origin: z.string() })
		.parse(JSON.parse(readFileSync(configuration, "utf8")));
	const { path } = await fetchRelease(new HttpReleaseReader(origin), options);
	console.log(`Verified release installed at ${path}`);
	process.exitCode = 0;
} catch (error) {
	console.error(error);
	process.exitCode = 1;
}
