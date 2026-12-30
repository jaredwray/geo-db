import { randomUUID } from "node:crypto";
import {
	closeSync,
	fstatSync,
	openSync,
	readSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { downloadObject } from "../publish/bundle.js";
import { encode, hash, writeExact } from "../publish/records.js";
import type { ObjectStore } from "../release/objects.js";

/** Retain a bounded private log tail, including the log of a process that stopped early. */
export async function archiveExecutionLog(
	store: ObjectStore,
	directory: string,
	executionId: string,
	action: string,
) {
	const fd = openSync(join(directory, "console.log"), "r");
	let totalBytes: number, bytes: Buffer;
	try {
		totalBytes = fstatSync(fd).size;
		bytes = Buffer.alloc(Math.min(totalBytes, 16 * 1024 ** 2));
		let offset = 0;
		while (offset < bytes.length) {
			const read = readSync(
				fd,
				bytes,
				offset,
				bytes.length - offset,
				totalBytes - bytes.length + offset,
			);
			if (read === 0) throw new Error("Execution log changed while reading");
			offset += read;
		}
	} finally {
		closeSync(fd);
	}
	const prefix = `dispatches/${hash(executionId)}/${action}/${randomUUID()}`;
	const path = join(directory, "retained-console.log");
	writeFileSync(path, bytes, { flag: "wx", mode: 0o600 });
	const pin = {
		key: `${prefix}/console.${hash(bytes)}.log`,
		sha256: hash(bytes),
		bytes: bytes.length,
	};
	await store.upload(pin.key, path);
	await downloadObject(
		store,
		pin.key,
		join(directory, "verified-console.log"),
		pin,
		16 * 1024 ** 2,
	);
	const report = {
		schemaVersion: "1",
		executionId,
		action,
		completedAt: new Date().toISOString(),
		totalBytes,
		truncated: totalBytes > bytes.length,
		...pin,
	};
	await writeExact(store, `${prefix}/log.json`, encode(report), "absent");
	return report;
}
