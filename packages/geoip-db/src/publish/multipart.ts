import { createHash, randomUUID } from "node:crypto";
import { open } from "node:fs/promises";
import {
	AbortMultipartUploadCommand,
	CompleteMultipartUploadCommand,
	CreateMultipartUploadCommand,
	type S3Client,
	UploadPartCommand,
} from "@aws-sdk/client-s3";
import { identifier } from "@geo-db/contracts";
import { z } from "zod";
import { filePinSchema } from "../validate/release/inputs.js";
import { assertEqual } from "./bundle.js";
import { encode, type RecordStore } from "./records.js";

const partBytes = 10 * 1024 * 1024;
/** The object key has two long hashes. A browser saves the file with this name. */
const downloadNames = {
	cityMmdb: ["geo-db-city", "mmdb"],
	asnMmdb: ["geo-db-asn", "mmdb"],
	sqliteGzip: ["geo-db", "sqlite.gz"],
} as const;
const inputSchema = z.strictObject({
	releaseId: identifier,
	name: z.enum(["cityMmdb", "asnMmdb", "sqliteGzip"]),
	file: filePinSchema.extend({
		bytes: filePinSchema.shape.bytes.max(partBytes * 10000),
	}),
});
export type UploadInput = z.infer<typeof inputSchema>;
export interface ReleaseUploader {
	upload(input: UploadInput): Promise<{ objectKey: string; etag: string }>;
}

/** Every invocation owns a fresh physical key. No retry reuses or resumes a committed key. */
export class R2MultipartUploader implements ReleaseUploader {
	constructor(
		private readonly client: S3Client,
		private readonly bucket: string,
		private readonly journal: RecordStore,
	) {}

	async upload(input: UploadInput) {
		const { releaseId, name, file } = inputSchema.parse(input);
		const attemptId = randomUUID();
		const [label, suffix] = downloadNames[name];
		const objectKey = `releases/${releaseId}/${name}.${file.sha256}.${attemptId}.${suffix}`;
		const prefix = `runs/${releaseId}/uploads/${attemptId}`;
		const params = { Bucket: this.bucket, Key: objectKey };
		// This record also identifies orphaned CreateMultipartUpload responses.
		await this.journal.put(
			`${prefix}/intent.json`,
			encode({
				schemaVersion: "1",
				objectKey,
				sha256: file.sha256,
				bytes: file.bytes,
				createdAt: new Date().toISOString(),
			}),
			"absent",
		);
		const created = await this.client.send(
			new CreateMultipartUploadCommand({
				...params,
				ContentType:
					name === "sqliteGzip"
						? "application/gzip"
						: "application/octet-stream",
				ContentDisposition: `attachment; filename="${label}-${releaseId}.${suffix}"`,
				CacheControl: "public, max-age=31536000, immutable",
			}),
		);
		const UploadId = z.string().min(1).parse(created.UploadId);
		try {
			await this.journal.put(
				`${prefix}/created.json`,
				encode({ UploadId, objectKey }),
				"absent",
			);
			const handle = await open(file.path, "r");
			const parts: { PartNumber: number; ETag: string }[] = [];
			const digest = createHash("sha256");
			try {
				for (let position = 0; position < file.bytes; position += partBytes) {
					const body = Buffer.allocUnsafe(
						Math.min(partBytes, file.bytes - position),
					);
					let offset = 0;
					while (offset < body.length) {
						const { bytesRead } = await handle.read(
							body,
							offset,
							body.length - offset,
							position + offset,
						);
						if (bytesRead === 0) throw new Error("Upload input was truncated");
						offset += bytesRead;
					}
					digest.update(body);
					const PartNumber = parts.length + 1;
					const response = await this.client.send(
						new UploadPartCommand({
							...params,
							UploadId,
							PartNumber,
							Body: body,
							ContentLength: body.length,
						}),
					);
					const part = {
						PartNumber,
						ETag: z.string().min(1).parse(response.ETag),
					};
					await this.journal.put(
						`${prefix}/part-${PartNumber}.json`,
						encode(part),
						"absent",
					);
					parts.push(part);
				}
				const tail = await handle.read(Buffer.alloc(1), 0, 1, file.bytes);
				assertEqual(tail.bytesRead, 0, "upload input size");
				assertEqual(digest.digest("hex"), file.sha256, "upload input SHA-256");
			} finally {
				await handle.close();
			}
			const completed = await this.client.send(
				new CompleteMultipartUploadCommand({
					...params,
					UploadId,
					MultipartUpload: { Parts: parts },
				}),
			);
			const etag = z.string().min(1).parse(completed.ETag);
			await this.journal.put(
				`${prefix}/completed.json`,
				encode({ objectKey, UploadId, etag }),
				"absent",
			);
			return { objectKey, etag };
		} catch (error) {
			try {
				await this.client.send(
					new AbortMultipartUploadCommand({ ...params, UploadId }),
				);
			} catch (abortError) {
				throw new AggregateError(
					[error, abortError],
					"Upload failed; abort could not be confirmed. Inspect the private upload journal.",
				);
			}
			throw error;
		}
	}
}
