import { HeadObjectCommand, type S3Client } from "@aws-sdk/client-s3";

/** Legacy R2 discovery sorts date-named keys, so only that shape can be published there. */
export const PUBLISHABLE_KEY_PATTERN = /^geoip-\d{4}-\d{2}-\d{2}\.db$/;

/** Refuse keys that discovery cannot order and keys that already exist in the bucket. */
export async function assertPublishable(
	client: S3Client,
	bucket: string,
	key: string,
): Promise<void> {
	if (!PUBLISHABLE_KEY_PATTERN.test(key)) {
		throw new Error(
			`Refusing to publish ${key}: legacy release discovery requires geoip-YYYY-MM-DD.db`,
		);
	}
	try {
		await client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
	} catch (error) {
		if ((error as { name?: string } | undefined)?.name === "NotFound") {
			return;
		}
		throw error;
	}
	throw new Error(`Refusing to replace published release ${key} in ${bucket}`);
}
