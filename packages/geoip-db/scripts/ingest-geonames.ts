import { parseArgs } from "node:util";
import { close, getDbPath, open } from "../src/db.js";
import { ingestGeoNames } from "../src/geonames/ingest.js";
import { runIngestCommand } from "../src/ingest-command.js";

const { values } = parseArgs({
	options: {
		url: { type: "string" },
		file: { type: "string" },
		"data-dir": { type: "string" },
		force: { type: "boolean", default: false },
		"batch-size": { type: "string" },
		"chunk-size": { type: "string" },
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
const chunkSize = values["chunk-size"]
	? Number.parseInt(values["chunk-size"], 10)
	: undefined;
const dbPath = values.db ?? getDbPath(dataDir);

async function main() {
	console.log("Starting GeoNames ingest...");
	const db = open(dbPath);

	try {
		return await ingestGeoNames(db, {
			url,
			filePath,
			dataDir,
			force,
			batchSize,
			chunkSize,
		});
	} finally {
		close(db);
	}
}

process.exitCode = await runIngestCommand("GeoNames ingest", main);
