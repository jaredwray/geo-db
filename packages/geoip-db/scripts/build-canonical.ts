import { parseArgs } from "node:util";
import { buildCanonical } from "../src/build/canonical.js";
import { close, getDbPath, open } from "../src/db.js";
import { getDbipCsvStream } from "../src/dbip/ingest.js";
import { runIngestCommand } from "../src/ingest-command.js";
import { loadAsnResolver } from "../src/iptoasn/load.js";

const { values } = parseArgs({
	options: {
		"data-dir": { type: "string" },
		db: { type: "string" },
		"dbip-file": { type: "string" },
		"dbip-url": { type: "string" },
		"iptoasn-v4": { type: "string" },
		"iptoasn-v6": { type: "string" },
		force: { type: "boolean", default: false },
	},
	strict: true,
});

const dataDir = values["data-dir"] ?? "data";
const dbPath = values.db ?? getDbPath(dataDir);
const force = values.force ?? false;

async function main() {
	console.log("Starting canonical build...");
	const db = open(dbPath);

	try {
		// Load ASN resolver from iptoasn TSV files into memory
		console.log("Loading ASN data into memory...");
		const asnResolver = await loadAsnResolver({
			dataDir,
			force,
			urlV4: values["iptoasn-v4"],
			urlV6: values["iptoasn-v6"],
		});

		// Get dbip CSV stream
		console.log("Streaming DB-IP CSV...");
		const csvStream = await getDbipCsvStream({
			filePath: values["dbip-file"],
			url: values["dbip-url"],
			dataDir,
			force,
		});

		return await buildCanonical(db, {
			asnResolver,
			csvStream,
		});
	} finally {
		close(db);
	}
}

process.exitCode = await runIngestCommand("Canonical build", main);
