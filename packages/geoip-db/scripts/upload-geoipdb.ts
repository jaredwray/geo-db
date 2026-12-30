import { parseArgs } from "node:util";
import fs from "node:fs";
import { basename } from "node:path";
import { S3Client } from "@aws-sdk/client-s3";
import { Upload } from "@aws-sdk/lib-storage";
import dotenv from "dotenv";
import { getDbPath } from "../src/db.js";
import { assertPublishable } from "../src/upload/guard.js";

dotenv.config({ quiet: true });

if (!process.env.R2_ACCESS_KEY_ID || !process.env.R2_SECRET_ACCESS_KEY) {
	console.error("Please set R2_ACCESS_KEY_ID and R2_SECRET_ACCESS_KEY");
	process.exit(1);
}

const { values } = parseArgs({
	options: {
		"data-dir": { type: "string" },
		db: { type: "string" },
	},
	strict: true,
});

const dataDir = values["data-dir"];
const dbPath = values.db ?? getDbPath(dataDir);

const client = new S3Client({
	region: "auto",
	endpoint:
		process.env.R2_ENDPOINT ??
		"https://e5146df3269d748421cee3ff9d6fa02a.r2.cloudflarestorage.com",
	credentials: {
		accessKeyId: process.env.R2_ACCESS_KEY_ID ?? "",
		secretAccessKey: process.env.R2_SECRET_ACCESS_KEY ?? "",
	},
	maxAttempts: 5,
});

const fileName = basename(dbPath);
const bucket = process.env.R2_BUCKET ?? "geoip-hyphen-ai";

if (!fs.existsSync(dbPath)) {
	console.error(`Database file not found: ${dbPath}`);
	process.exit(1);
}

try {
	// A published release is never replaced, and only date-named keys are discoverable.
	await assertPublishable(client, bucket, fileName);
	const upload = new Upload({
		client,
		queueSize: 1,
		partSize: 10 * 1024 * 1024,
		leavePartsOnError: false,
		params: {
			Bucket: bucket,
			Key: fileName,
			Body: fs.createReadStream(dbPath),
		},
	});

	const totalBytes = fs.statSync(dbPath).size;
	upload.on("httpUploadProgress", (progress) => {
		const loaded = progress.loaded ?? 0;
		const pct = totalBytes > 0 ? ((loaded / totalBytes) * 100).toFixed(1) : "?";
		console.log(`Uploading ${fileName}: ${pct}% (${loaded} / ${totalBytes} bytes)`);
	});

	await upload.done();
	console.log(`Uploaded ${fileName}`);
} catch (err) {
	console.error(`Error uploading ${dbPath}: ${err}`);
	process.exit(1);
}
