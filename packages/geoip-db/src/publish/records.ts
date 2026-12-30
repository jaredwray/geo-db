import { createHash } from "node:crypto";
import { setTimeout } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import { latestReleaseSchema } from "@geo-db/contracts";
import type { ObjectStore } from "../release/objects.js";

export type RecordStore = Pick<ObjectStore, "get" | "put">;
export const encode = (value: unknown) => `${JSON.stringify(value)}\n`;
export const hash = (value: string | Buffer) =>
	createHash("sha256").update(value).digest("hex");

/** Direct object-store reads only; never use a cached public origin for discovery CAS. */
export async function readRecord(store: Pick<ObjectStore, "get">, key: string) {
	const object = await store.get(key);
	if (!object) return null;
	const chunks: Buffer[] = [];
	let size = 0;
	for await (const chunk of object.body) {
		const bytes = Buffer.from(chunk);
		size += bytes.length;
		if (size > 5 * 1024 * 1024) throw new Error("Record exceeds 5 MiB");
		chunks.push(bytes);
	}
	const bytes = Buffer.concat(chunks);
	const text = bytes.toString("utf8");
	if (!Buffer.from(text).equals(bytes))
		throw new Error("Record is not valid UTF-8");
	return { text, etag: object.etag };
}

/** Reconcile a lost response or immutable-key retry without changing the precondition. */
export async function writeExact(
	store: RecordStore,
	key: string,
	text: string,
	condition: "absent" | { etag: string },
) {
	if (Buffer.byteLength(text) > 5 * 1024 * 1024)
		throw new Error("Record exceeds 5 MiB");
	for (let attempt = 0; ; attempt++) {
		try {
			return await store.put(key, text, condition);
		} catch (error) {
			const existing = await readRecord(store, key);
			if (existing?.text === text) return existing.etag;
			const status = (
				error as { $metadata?: { httpStatusCode?: number } } | null
			)?.$metadata?.httpStatusCode;
			if (status !== 429 || attempt === 2) throw error;
			// R2 limits repeated writes to one key. Keep the original condition and bytes.
			await setTimeout(1100 * (attempt + 1));
		}
	}
}

export async function readLatest(store: RecordStore) {
	const object = await readRecord(store, "latest.json");
	return object === null
		? null
		: {
				value: latestReleaseSchema.parse(JSON.parse(object.text)),
				etag: object.etag,
			};
}

export function samePointer(a: unknown, b: unknown) {
	return isDeepStrictEqual(a, b);
}
