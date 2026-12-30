import { S3Client } from "@aws-sdk/client-s3";
import { identifier, sha256, text } from "@geo-db/contracts";
import { z } from "zod";
import { R2ObjectStore } from "../release/objects.js";
import { downloadLimitsSchema, releasePinSchema } from "./bundle.js";
import { HttpReleaseReader } from "./http.js";
import { R2MultipartUploader } from "./multipart.js";
import { publicationOptionsSchema } from "./prepare.js";
import {
	publishRelease,
	recoverPublication,
	rollbackRelease,
} from "./publisher.js";
import { readLatest } from "./records.js";
import { cancelPublication } from "./state.js";

const verification = {
	scratchDirectory: z.string().min(1),
	limits: downloadLimitsSchema,
};
export const publisherCommandSchema = z.strictObject({
	storage: z.strictObject({
		endpoint: z
			.string()
			.regex(/^https:\/\/[a-f0-9]{32}\.r2\.cloudflarestorage\.com\/?$/),
		bucket: z.string().min(3),
		origin: z.string(),
	}),
	operation: z.discriminatedUnion("action", [
		publicationOptionsSchema
			.omit({ origin: true })
			.extend({ action: z.literal("publish") }),
		z.strictObject({
			action: z.literal("recover"),
			kind: z.enum(["publish", "rollback"]),
			id: identifier,
			bindingSha256: sha256,
			...verification,
		}),
		z.strictObject({
			action: z.literal("rollback"),
			operationId: identifier,
			target: releasePinSchema,
			expectedPublicationId: identifier,
			reason: text,
			...verification,
		}),
		z.strictObject({
			action: z.literal("cancel"),
			releaseId: identifier,
			requestSha256: sha256,
			reason: text,
		}),
		z.strictObject({ action: z.literal("discover") }),
	]),
});

export async function runPublisherCommand(
	input: unknown,
	environment: NodeJS.ProcessEnv,
) {
	const { storage, operation } = publisherCommandSchema.parse(input);
	const publicReader = new HttpReleaseReader(storage.origin);
	const credentials = z
		.object({
			accessKeyId: z.string().min(1),
			secretAccessKey: z.string().min(1),
		})
		.parse({
			accessKeyId: environment.R2_ACCESS_KEY_ID,
			secretAccessKey: environment.R2_SECRET_ACCESS_KEY,
		});
	const client = new S3Client({
		region: "auto",
		endpoint: storage.endpoint,
		credentials,
		maxAttempts: 1,
		requestHandler: {
			requestTimeout: 30 * 60 * 1000,
			throwOnRequestTimeout: true,
			socketTimeout: 30 * 60 * 1000,
		},
	});
	// One bucket holds the private records and the public releases.
	const store = new R2ObjectStore(client, storage.bucket);
	const stores = { control: store, api: store, publicReader };
	try {
		switch (operation.action) {
			case "publish": {
				const { action: _action, ...options } = operation;
				return await publishRelease(
					{
						...stores,
						uploader: new R2MultipartUploader(client, storage.bucket, store),
					},
					{ ...options, origin: storage.origin },
				);
			}
			case "recover":
				return await recoverPublication(stores, operation);
			case "rollback":
				return await rollbackRelease(stores, operation);
			case "cancel":
				return await cancelPublication(
					store,
					operation.releaseId,
					operation.requestSha256,
					operation.reason,
				);
			case "discover":
				return await readLatest(store);
		}
	} finally {
		client.destroy();
	}
}
