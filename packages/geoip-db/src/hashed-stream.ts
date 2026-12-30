import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { type Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";

/** Hash exactly the bytes written, propagating transfer errors and backpressure. */
export async function writeHashedStream(
	input: Readable,
	path: string,
	maximumBytes = Number.MAX_SAFE_INTEGER,
	transforms: Transform[] = [],
): Promise<{ sha256: string; bytes: number }> {
	const hash = createHash("sha256");
	let bytes = 0;
	const hasher = new Transform({
		transform(chunk: Buffer, _encoding, callback) {
			bytes += chunk.length;
			if (bytes > maximumBytes) {
				callback(new Error("Stream exceeds its byte limit"));
				return;
			}
			hash.update(chunk);
			callback(null, chunk);
		},
	});
	await pipeline([input, ...transforms, hasher, createWriteStream(path)]);
	return { sha256: hash.digest("hex"), bytes };
}
