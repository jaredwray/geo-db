import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { pipeline } from "node:stream/promises";
import { constants, createGunzip, createGzip } from "node:zlib";
import { writeHashedStream } from "../hashed-stream.js";

/** Node writes a zero gzip timestamp and no source filename; pin zlib with the runtime. */
export async function gzipSQLite(input: string, output: string) {
	const gzip = createGzip({
		level: 9,
		memLevel: 8,
		strategy: constants.Z_DEFAULT_STRATEGY,
	});
	const tasks = [
		writeHashedStream(gzip, output),
		pipeline(createReadStream(input), gzip),
	] as const;
	try {
		const [snapshot] = await Promise.all(tasks);
		return snapshot;
	} catch (error) {
		// Both pipelines destroy their streams on failure; wait for both to finish closing.
		await Promise.allSettled(tasks);
		throw error;
	}
}

export async function verifyGzip(path: string) {
	return pipeline(createReadStream(path), createGunzip(), async (stream) => {
		const hash = createHash("sha256");
		let bytes = 0;
		for await (const chunk of stream) {
			hash.update(chunk);
			bytes += chunk.length;
		}
		return { sha256: hash.digest("hex"), bytes };
	});
}
