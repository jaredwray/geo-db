import { createHash } from "node:crypto";
import { createReadStream, statSync } from "node:fs";
import { errorMessage } from "../errors.js";

/** What is recorded about the bytes of one input file. */
export interface FileSnapshot {
	/** When the local file was last written: the download time for cached downloads. */
	retrievedAt: string;
	bytes: number;
	sha256: string;
}

/** Stream the whole file through SHA-256 so the recorded digest covers every byte read. */
export async function snapshotFile(path: string): Promise<FileSnapshot> {
	try {
		const hash = createHash("sha256");
		let bytes = 0;
		for await (const chunk of createReadStream(path)) {
			hash.update(chunk);
			bytes += chunk.length;
		}
		return {
			retrievedAt: statSync(path).mtime.toISOString(),
			bytes,
			sha256: hash.digest("hex"),
		};
	} catch (error) {
		throw new Error(`Unable to read ${path}: ${errorMessage(error)}`);
	}
}
