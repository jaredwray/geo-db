import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { S3Client } from "@aws-sdk/client-s3";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { downloadObject } from "../../src/publish/bundle.js";
import { publisherCommandSchema } from "../../src/publish/command.js";
import { HttpReleaseReader } from "../../src/publish/http.js";
import { R2MultipartUploader } from "../../src/publish/multipart.js";
import { encode, hash, readRecord } from "../../src/publish/records.js";
import { R2ObjectStore } from "../../src/release/objects.js";

// Explicit opt-in. All public writes stay under a fresh unlisted staging release ID.
// This drill never writes a release manifest or the bucket's root latest.json.
const configuration = process.env.GEO_DB_R2_STAGING_CONFIG;
describe.skipIf(!configuration)("live R2 publication transport", () => {
	let client: S3Client, api: R2ObjectStore, control: R2ObjectStore;
	let publicReader: HttpReleaseReader, uploader: R2MultipartUploader;
	let directory: string, reportPath: string;
	const releaseId = `staging-${randomUUID()}`;
	const checks: string[] = [];
	const keys: string[] = [];
	beforeAll(() => {
		const config = z
			.strictObject({
				storage: publisherCommandSchema.shape.storage,
				reportPath: z.string().min(1),
			})
			.parse(JSON.parse(readFileSync(configuration as string, "utf8")));
		const credentials = z
			.object({
				accessKeyId: z.string().min(1),
				secretAccessKey: z.string().min(1),
			})
			.parse({
				accessKeyId: process.env.R2_ACCESS_KEY_ID,
				secretAccessKey: process.env.R2_SECRET_ACCESS_KEY,
			});
		publicReader = new HttpReleaseReader(config.storage.origin);
		client = new S3Client({
			region: "auto",
			endpoint: config.storage.endpoint,
			credentials,
			maxAttempts: 1,
		});
		api = new R2ObjectStore(client, config.storage.bucket);
		control = new R2ObjectStore(client, config.storage.bucket);
		uploader = new R2MultipartUploader(client, config.storage.bucket, control);
		directory = mkdtempSync(join(tmpdir(), "r2-publication-live-"));
		reportPath = config.reportPath;
	});
	afterAll(() => {
		if (reportPath)
			writeFileSync(
				reportPath,
				encode({
					schemaVersion: "1",
					kind: "r2-publication-transport-drill",
					releaseId,
					completedAt: new Date().toISOString(),
					passed: checks.length === 2,
					checks,
					publicKeys: keys,
					privateJournalPrefix: `runs/${releaseId}/uploads/`,
					limitations:
						"Transport drill only. Full-size release publication, recovery, cancellation, and rollback still require staging validation.",
				}),
				{ flag: "wx" },
			);
		client?.destroy();
		if (directory) rmSync(directory, { recursive: true, force: true });
	});
	it("enforces absent/ETag conditions, competing writes, and an explicit older-value restoration", async () => {
		const key = `releases/${releaseId}/discovery-probe.json`;
		keys.push(key);
		const first = await api.put(key, encode({ revision: 1 }), "absent");
		await setTimeout(1200);
		await expect(
			api.put(key, encode({ revision: 99 }), "absent"),
		).rejects.toMatchObject({ $metadata: { httpStatusCode: 412 } });
		await setTimeout(1200);
		const outcomes = await Promise.allSettled([
			api.put(key, encode({ revision: 2 }), { etag: first }),
			api.put(key, encode({ revision: 3 }), { etag: first }),
		]);
		expect(
			outcomes.filter((outcome) => outcome.status === "fulfilled"),
		).toHaveLength(1);
		const latest = await readRecord(api, key);
		expect(latest?.etag).not.toBe(first);
		await setTimeout(1200);
		await expect(
			api.put(key, encode({ revision: 4 }), { etag: first }),
		).rejects.toMatchObject({ $metadata: { httpStatusCode: 412 } });
		await setTimeout(1200);
		await api.put(key, encode({ revision: 1, reason: "staging restoration" }), {
			etag: latest?.etag as string,
		});
		expect(
			JSON.parse((await readRecord(api, key))?.text as string).revision,
		).toBe(1);
		checks.push(
			"conditional writes, concurrent winner, stale-token rejection, explicit restoration",
		);
	}, 60000);
	it("journals real multipart IDs, retries with fresh keys, and verifies API/public bytes and corruption rejection", async () => {
		const path = join(directory, "multipart-fixture");
		const bytes = Buffer.alloc(10 * 1024 * 1024 + 17, 42);
		writeFileSync(path, bytes);
		const file = { path, sha256: hash(bytes), bytes: bytes.length };
		const first = await uploader.upload({ releaseId, name: "cityMmdb", file });
		const retry = await uploader.upload({ releaseId, name: "cityMmdb", file });
		keys.push(first.objectKey, retry.objectKey);
		expect(first.objectKey).not.toBe(retry.objectKey);
		for (const [index, reader] of [api, publicReader].entries())
			await downloadObject(
				reader,
				first.objectKey,
				join(directory, `download-${index}`),
				file,
				file.bytes,
			);
		await setTimeout(1200);
		await api.put(first.objectKey, "deliberate staging corruption", {
			etag: first.etag,
		});
		await expect(
			downloadObject(
				api,
				first.objectKey,
				join(directory, "corrupt"),
				file,
				file.bytes,
			),
		).rejects.toThrow("SHA-256");
		await downloadObject(
			api,
			retry.objectKey,
			join(directory, "retry"),
			file,
			file.bytes,
		);
		checks.push(
			"durable multipart journal, unique retry keys, full API/public hashes, corruption rejection",
		);
	}, 180000);
});
