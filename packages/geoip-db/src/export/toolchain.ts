import { chmodSync, createReadStream } from "node:fs";
import { join } from "node:path";
import { Readable } from "node:stream";
import { z } from "zod";
import { writeHashedStream } from "../hashed-stream.js";
import { exporterPath, worker } from "./worker.js";

const versionSchema = z.object({
	exporterVersion: z.literal("1"),
	go: z.literal("go1.26.12"),
	modules: z.record(z.string(), z.string()).and(
		z.object({
			"github.com/maxmind/mmdbwriter": z.literal("v1.2.0"),
			"github.com/oschwald/maxminddb-golang/v2": z.literal("v2.9.1"),
		}),
	),
});

/** Snapshot once so later builds/checkouts cannot swap the executable between stages. */
export async function prepareWorker(directory: string) {
	const path = join(directory, ".geoip-exporter");
	const executable = await writeHashedStream(
		createReadStream(exporterPath),
		path,
	);
	chmodSync(path, 0o700);
	const version = await worker(
		["version"],
		Readable.from([]),
		async (stream) => {
			const bytes = Buffer.concat(await Array.fromAsync(stream));
			return versionSchema.parse(JSON.parse(bytes.toString("utf8")));
		},
		path,
	);
	return { path, executable, version };
}
