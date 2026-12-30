import { createReadStream } from "node:fs";
import { Readable } from "node:stream";
import {
	GetObjectCommand,
	PutObjectCommand,
	type S3Client,
} from "@aws-sdk/client-s3";
import { Upload } from "@aws-sdk/lib-storage";
import { writeFileAtomically } from "../atomic-file.js";
import { writeHashedStream } from "../hashed-stream.js";

export interface StoredObject {
	body: Readable;
	etag: string;
}

/** Small records use conditional writes; large files always get a fresh physical key. */
export interface ObjectStore {
	get(key: string): Promise<StoredObject | undefined>;
	put(
		key: string,
		body: string,
		condition: "absent" | { etag: string },
	): Promise<string>;
	upload(key: string, filePath: string): Promise<string>;
}

export class R2ObjectStore implements ObjectStore {
	constructor(
		private readonly client: S3Client,
		private readonly bucket: string,
	) {}

	async get(key: string): Promise<StoredObject | undefined> {
		try {
			const response = await this.client.send(
				new GetObjectCommand({ Bucket: this.bucket, Key: key }),
			);
			if (!response.Body || !response.ETag)
				throw new Error(`Incomplete R2 object: ${key}`);
			return {
				body:
					response.Body instanceof Readable
						? response.Body
						: Readable.fromWeb(
								response.Body.transformToWebStream() as Parameters<
									typeof Readable.fromWeb
								>[0],
							),
				etag: response.ETag,
			};
		} catch (error) {
			if (
				(error as { name?: unknown } | null | undefined)?.name === "NoSuchKey"
			)
				return undefined;
			throw error;
		}
	}

	async put(
		key: string,
		body: string,
		condition: "absent" | { etag: string },
	): Promise<string> {
		const response = await this.client.send(
			new PutObjectCommand({
				Bucket: this.bucket,
				Key: key,
				Body: body,
				ContentType: "application/json",
				CacheControl: "no-store",
				...(condition === "absent"
					? { IfNoneMatch: "*" }
					: { IfMatch: condition.etag }),
			}),
		);
		if (!response.ETag) throw new Error(`Missing R2 write ETag: ${key}`);
		return response.ETag;
	}

	async upload(key: string, filePath: string): Promise<string> {
		const upload = new Upload({
			client: this.client,
			queueSize: 1,
			partSize: 10 * 1024 * 1024,
			leavePartsOnError: false,
			params: {
				Bucket: this.bucket,
				Key: key,
				Body: createReadStream(filePath),
				CacheControl: "public, max-age=31536000, immutable",
			},
		});
		const result = await upload.done();
		if (!result.ETag) throw new Error(`Missing R2 upload ETag: ${key}`);
		return result.ETag;
	}
}

/** Limit small JSON records before parsing; bulk artifacts are always streamed to disk. */
export async function readObjectJson(
	store: ObjectStore,
	key: string,
): Promise<{ value: unknown; etag: string } | undefined> {
	const object = await store.get(key);
	if (!object) return undefined;
	const chunks: Buffer[] = [];
	let size = 0;
	for await (const chunk of object.body) {
		const bytes = Buffer.from(chunk);
		size += bytes.length;
		if (size > 5 * 1024 * 1024)
			throw new Error(`JSON object exceeds 5 MiB: ${key}`);
		chunks.push(bytes);
	}
	return {
		value: JSON.parse(Buffer.concat(chunks).toString("utf8")),
		etag: object.etag,
	};
}

/** A truncated/corrupt download never replaces an existing local file. */
export async function restoreObject(
	store: ObjectStore,
	key: string,
	destination: string,
	expected: { sha256: string; bytes: number },
): Promise<string> {
	const object = await store.get(key);
	if (!object) throw new Error(`R2 object does not exist: ${key}`);
	await writeFileAtomically(destination, async (temporaryPath) => {
		const actual = await writeHashedStream(object.body, temporaryPath);
		if (actual.sha256 !== expected.sha256 || actual.bytes !== expected.bytes)
			throw new Error(`R2 object does not match its recorded bytes: ${key}`);
	});
	return object.etag;
}
