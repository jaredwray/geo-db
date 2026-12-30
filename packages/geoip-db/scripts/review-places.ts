import { readFileSync } from "node:fs";
import { runPlaceReview } from "../src/review/command.js";

const args = process.argv.slice(2);
const replay = args[0] === "--replay";
const [configuration, packets, output, ...extra] = replay
	? args.slice(1)
	: args;
if (!configuration || !packets || !output || extra.length)
	throw new Error(
		"Usage: pnpm review:places [--replay] CONFIG.json PACKETS.jsonl OUTPUT.jsonl",
	);
try {
	const summary = await runPlaceReview({
		config: JSON.parse(readFileSync(configuration, "utf8")),
		packets: readFileSync(packets, "utf8"),
		output,
		replay,
	});
	console.log(JSON.stringify(summary));
	process.exitCode = 0;
} catch (error) {
	console.error(error);
	process.exitCode = 1;
}
