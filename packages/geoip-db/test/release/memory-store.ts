import { readFileSync } from "node:fs";
import { Readable } from "node:stream";
import type { ObjectStore, StoredObject } from "../../src/release/objects.js";

export class MemoryStore implements ObjectStore {
	readonly objects = new Map<string, { bytes: Buffer; etag: string }>();
	private serial = 0;

	set(key: string, bytes: string | Buffer): string {
		const etag = `"etag-${++this.serial}"`;
		this.objects.set(key, { bytes: Buffer.from(bytes), etag });
		return etag;
	}

	async get(key: string): Promise<StoredObject | undefined> {
		const value = this.objects.get(key);
		return value
			? { body: Readable.from([value.bytes]), etag: value.etag }
			: undefined;
	}

	async put(
		key: string,
		body: string,
		condition: "absent" | { etag: string },
	): Promise<string> {
		const current = this.objects.get(key);
		if (
			condition === "absent"
				? current !== undefined
				: current?.etag !== condition.etag
		) {
			throw Object.assign(new Error("Conditional write conflict"), {
				name: "PreconditionFailed",
			});
		}
		return this.set(key, body);
	}

	async upload(key: string, path: string): Promise<string> {
		return this.set(key, readFileSync(path));
	}
}
