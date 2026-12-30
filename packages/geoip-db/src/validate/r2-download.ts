import { createWriteStream, existsSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import {
	type _Object,
	GetObjectCommand,
	ListObjectsV2Command,
	S3Client,
} from "@aws-sdk/client-s3";

export interface R2Config {
	accessKeyId: string;
	secretAccessKey: string;
	endpoint?: string;
	bucket?: string;
}

const DEFAULT_ENDPOINT =
	"https://e5146df3269d748421cee3ff9d6fa02a.r2.cloudflarestorage.com";
const DEFAULT_BUCKET = "geoip-hyphen-ai";

export function createR2Client(config: R2Config): S3Client {
	return new S3Client({
		region: "auto",
		endpoint: config.endpoint ?? DEFAULT_ENDPOINT,
		credentials: {
			accessKeyId: config.accessKeyId,
			secretAccessKey: config.secretAccessKey,
		},
		maxAttempts: 3,
	});
}

export async function findLatestGeoipKey(
	client: S3Client,
	bucket?: string,
): Promise<string | undefined> {
	const resolvedBucket = bucket ?? DEFAULT_BUCKET;

	// ListObjectsV2 caps at 1000 objects per page, so we must paginate via
	// ContinuationToken to find the latest key in buckets with long history.
	// Since our keys are `geoip-YYYY-MM-DD.db`, lexicographic max == latest date,
	// so we track the max-so-far across pages instead of collecting everything.
	let latestKey: string | undefined;
	let continuationToken: string | undefined;
	do {
		const command = new ListObjectsV2Command({
			Bucket: resolvedBucket,
			Prefix: "geoip-",
			ContinuationToken: continuationToken,
		});
		const response = await client.send(command);

		for (const obj of (response.Contents ?? []) as _Object[]) {
			const key = obj.Key;
			if (!key?.match(/^geoip-\d{4}-\d{2}-\d{2}\.db$/)) {
				continue;
			}

			if (!latestKey || key.localeCompare(latestKey) > 0) {
				latestKey = key;
			}
		}

		continuationToken = response.IsTruncated
			? response.NextContinuationToken
			: undefined;
	} while (continuationToken);

	return latestKey;
}

export async function downloadFromR2(
	client: S3Client,
	key: string,
	destPath: string,
	bucket?: string,
): Promise<string> {
	const resolvedBucket = bucket ?? DEFAULT_BUCKET;

	if (existsSync(destPath)) {
		console.log(`Already exists: ${destPath}`);
		return destPath;
	}

	mkdirSync(dirname(destPath), { recursive: true });

	console.log(`Downloading ${key} from R2...`);
	const command = new GetObjectCommand({
		Bucket: resolvedBucket,
		Key: key,
	});
	const response = await client.send(command);

	if (!response.Body) {
		throw new Error(`Empty response body for key: ${key}`);
	}

	const webStream = response.Body.transformToWebStream();
	const nodeStream = Readable.fromWeb(
		webStream as Parameters<typeof Readable.fromWeb>[0],
	);
	await pipeline(nodeStream, createWriteStream(destPath));

	console.log(`Downloaded to ${destPath}`);
	return destPath;
}

export async function ensureGeoipDb(
	client: S3Client,
	dataDir: string,
	bucket?: string,
): Promise<string> {
	const key = await findLatestGeoipKey(client, bucket);
	if (!key) {
		throw new Error("No geoip-*.db files found in R2 bucket");
	}

	const destPath = `${dataDir}/${key}`;
	return downloadFromR2(client, key, destPath, bucket);
}

export async function ensureMaxmindDb(
	client: S3Client,
	dataDir: string,
	bucket?: string,
): Promise<string> {
	const key = "GeoIP2-City.mmdb";
	const destPath = `${dataDir}/${key}`;
	return downloadFromR2(client, key, destPath, bucket);
}
