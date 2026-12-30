import { parseArgs } from "node:util";
import { runCandidateCommand } from "../src/build/candidate.js";

const { values } = parseArgs({
	options: {
		"release-id": { type: "string" },
		"data-dir": { type: "string" },
		output: { type: "string" },
		force: { type: "boolean", default: false },
		pin: { type: "string" },
		"batch-size": { type: "string" },
		"chunk-size": { type: "string" },
		"geonames-url": { type: "string" },
		"geonames-file": { type: "string" },
		"postal-url": { type: "string" },
		"postal-file": { type: "string" },
		"dbip-url": { type: "string" },
		"dbip-file": { type: "string" },
		"iptoasn-v4": { type: "string" },
		"iptoasn-v6": { type: "string" },
		"iptoasn-file": { type: "string", multiple: true },
	},
	strict: true,
});

// Reject non-numeric sizes here, like other argument errors, before any stage runs.
const integer = (option: string, value: string | undefined) => {
	if (value === undefined) return undefined;
	if (!/^[1-9]\d*$/.test(value)) {
		throw new Error(`Invalid ${option} value: ${value} (expected a positive integer)`);
	}
	return Number.parseInt(value, 10);
};

console.log("Starting candidate build...");
process.exitCode = await runCandidateCommand({
	releaseId: values["release-id"],
	dataDir: values["data-dir"],
	outputPath: values.output,
	force: values.force,
	pinPath: values.pin,
	batchSize: integer("--batch-size", values["batch-size"]),
	chunkSize: integer("--chunk-size", values["chunk-size"]),
	geonames: { url: values["geonames-url"], filePath: values["geonames-file"] },
	postal: { url: values["postal-url"], filePath: values["postal-file"] },
	dbip: { url: values["dbip-url"], filePath: values["dbip-file"] },
	iptoasn: {
		urlV4: values["iptoasn-v4"],
		urlV6: values["iptoasn-v6"],
		filePaths: values["iptoasn-file"],
	},
});
