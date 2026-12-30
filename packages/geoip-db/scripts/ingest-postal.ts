import { parseArgs } from "node:util";
import { close, getDbPath, open } from "../src/db.js";
import { ingestPostalCodes } from "../src/geonames/postal.js";
import { runIngestCommand } from "../src/ingest-command.js";

const { values } = parseArgs({
	options: {
		url: { type: "string" },
		file: { type: "string" },
		"data-dir": { type: "string" },
		force: { type: "boolean", default: false },
		"batch-size": { type: "string" },
		db: { type: "string" },
	},
	strict: true,
});

const url = values.url;
const filePath = values.file;
const dataDir = values["data-dir"];
const force = values.force ?? false;
const batchSize = values["batch-size"]
	? Number.parseInt(values["batch-size"], 10)
	: undefined;
const dbPath = values.db ?? getDbPath(dataDir);

async function main() {
	console.log("Starting postal code ingest...");
	const db = open(dbPath);

	try {
		return await ingestPostalCodes(db, {
			url,
			filePath,
			dataDir,
			force,
			batchSize,
		});
	} finally {
		close(db);
	}
}

process.exitCode = await runIngestCommand("Postal code ingest", main);
