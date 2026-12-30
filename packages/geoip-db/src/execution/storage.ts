import { ListObjectsV2Command, S3Client } from "@aws-sdk/client-s3";
import { z } from "zod";
import { R2ObjectStore } from "../release/objects.js";
import type { ExecutionSettings } from "./schema.js";

export function executionStores(
	settings: ExecutionSettings,
	environment: NodeJS.ProcessEnv,
) {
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
		endpoint: settings.storage.endpoint,
		credentials,
		maxAttempts: 1,
		requestHandler: {
			requestTimeout: 1800000,
			throwOnRequestTimeout: true,
			socketTimeout: 1800000,
		},
	});
	// One bucket holds the private records and the public releases.
	const store = new R2ObjectStore(client, settings.storage.bucket);
	return { client, control: store, api: store };
}

export async function listObjects(
	client: S3Client,
	bucket: string,
	prefix: string,
) {
	const objects: { key: string; bytes: number; modifiedAt: string }[] = [];
	let token: string | undefined;
	const seen = new Set<string>();
	do {
		const result = await client.send(
			new ListObjectsV2Command({
				Bucket: bucket,
				Prefix: prefix,
				ContinuationToken: token,
			}),
		);
		for (const object of result.Contents ?? []) {
			if (!object.Key || object.Size === undefined || !object.LastModified)
				throw new Error("Incomplete object inventory");
			objects.push({
				key: object.Key,
				bytes: object.Size,
				modifiedAt: object.LastModified.toISOString(),
			});
		}
		if (objects.length > 100000)
			throw new Error("Object inventory exceeds its safety limit");
		token = result.IsTruncated ? result.NextContinuationToken : undefined;
		if (result.IsTruncated && (!token || seen.has(token)))
			throw new Error("Invalid inventory continuation");
		if (token !== undefined) seen.add(token);
	} while (token !== undefined);
	return objects;
}
