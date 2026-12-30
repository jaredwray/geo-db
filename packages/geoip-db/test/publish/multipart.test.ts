import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { S3Client } from "@aws-sdk/client-s3";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
	R2MultipartUploader,
	type UploadInput,
} from "../../src/publish/multipart.js";
import { MemoryStore } from "../release/memory-store.js";

vi.mock("node:fs/promises", async (importOriginal) => {
	const actual = await importOriginal<typeof import("node:fs/promises")>();
	return { ...actual, open: vi.fn(actual.open) };
});

let directory: string, input: UploadInput, journal: MemoryStore;
let send: ReturnType<typeof vi.fn>, uploader: R2MultipartUploader;
beforeEach(() => {
	directory = mkdtempSync(join(tmpdir(), "release-multipart-"));
	const path = join(directory, "input");
	writeFileSync(path, "content");
	input = {
		releaseId: "2026-09-20.123.1",
		name: "cityMmdb",
		file: {
			path,
			bytes: 7,
			sha256: createHash("sha256").update("content").digest("hex"),
		},
	};
	journal = new MemoryStore();
	send = vi.fn(async (command) => {
		switch (command.constructor.name) {
			case "CreateMultipartUploadCommand":
				return { UploadId: "upload-id" };
			case "UploadPartCommand":
				expect(
					[...journal.objects.keys()].some((key) =>
						key.endsWith("/created.json"),
					),
				).toBe(true);
				return { ETag: `part-${command.input.PartNumber}` };
			case "CompleteMultipartUploadCommand":
				return { ETag: '"complete"' };
			case "AbortMultipartUploadCommand":
				return {};
			default:
				throw new Error("Unexpected command");
		}
	});
	uploader = new R2MultipartUploader(
		{ send } as unknown as S3Client,
		"geo-db-staging",
		journal,
	);
});
afterEach(() => {
	vi.restoreAllMocks();
	rmSync(directory, { recursive: true, force: true });
});
const calls = (name: string) =>
	send.mock.calls
		.map(([command]) => command)
		.filter((command) => command.constructor.name === name);

it.each([
	["cityMmdb", "geo-db-city-RELEASE.mmdb"],
	["asnMmdb", "geo-db-asn-RELEASE.mmdb"],
	["sqliteGzip", "geo-db-RELEASE.sqlite.gz"],
] as const)(
	"journals %s and uses a fresh immutable physical key for every retry",
	async (name, filename) => {
		input.name = name;
		const first = await uploader.upload(input),
			second = await uploader.upload(input);
		expect(first.objectKey).not.toBe(second.objectKey);
		expect(first.objectKey).toContain(
			`releases/${input.releaseId}/${name}.${input.file.sha256}.`,
		);
		expect(first.etag).toBe('"complete"');
		expect(journal.objects.size).toBe(8);
		const create = calls("CreateMultipartUploadCommand")[0].input;
		expect(create).toEqual({
			Bucket: "geo-db-staging",
			Key: first.objectKey,
			ContentType:
				name === "sqliteGzip" ? "application/gzip" : "application/octet-stream",
			ContentDisposition: `attachment; filename="${filename.replace("RELEASE", input.releaseId)}"`,
			CacheControl: "public, max-age=31536000, immutable",
		});
		expect(calls("CompleteMultipartUploadCommand")[0].input).toEqual({
			Bucket: "geo-db-staging",
			Key: first.objectKey,
			UploadId: "upload-id",
			MultipartUpload: { Parts: [{ PartNumber: 1, ETag: "part-1" }] },
		});
		expect(calls("AbortMultipartUploadCommand")).toHaveLength(0);
	},
);
it("streams bounded sequential parts with durable part ETags before completion", async () => {
	const bytes = Buffer.alloc(10 * 1024 * 1024 + 17, 42);
	writeFileSync(input.file.path, bytes);
	input.file.bytes = bytes.length;
	input.file.sha256 = createHash("sha256").update(bytes).digest("hex");
	await uploader.upload(input);
	const parts = calls("UploadPartCommand").map((command) => command.input);
	expect(parts.map((part) => part.Body.length)).toEqual([10 * 1024 * 1024, 17]);
	expect(
		Buffer.compare(Buffer.concat(parts.map((part) => part.Body)), bytes),
	).toBe(0);
	expect(
		[...journal.objects.keys()].filter((key) => key.includes("/part-")),
	).toHaveLength(2);
});
it.each([false, true])(
	"never sends unfilled buffer bytes after short reads (read failure: %s)",
	async (fail) => {
		const bytes = Buffer.from("content");
		const close = vi.fn().mockResolvedValue(undefined);
		const read = vi.fn(
			async (
				buffer: Buffer,
				offset: number,
				length: number,
				position: number,
			) => {
				if (fail && position > 0)
					throw new Error("read failed after partial fill");
				const count = Math.min(2, length, bytes.length - position);
				bytes.copy(buffer, offset, position, position + count);
				return { bytesRead: count, buffer };
			},
		);
		vi.mocked(fs.open).mockResolvedValueOnce({
			read,
			close,
		} as unknown as Awaited<ReturnType<typeof fs.open>>);
		if (fail) {
			await expect(uploader.upload(input)).rejects.toThrow(
				"read failed after partial fill",
			);
			expect(calls("UploadPartCommand")).toHaveLength(0);
			expect(calls("CompleteMultipartUploadCommand")).toHaveLength(0);
			expect(calls("AbortMultipartUploadCommand")).toHaveLength(1);
		} else {
			await uploader.upload(input);
			expect(calls("UploadPartCommand")[0].input.Body).toEqual(bytes);
			expect(read.mock.calls.map(([, , , position]) => position)).toEqual([
				0, 2, 4, 6, 7,
			]);
		}
		expect(close).toHaveBeenCalledOnce();
	},
);
it.each(["intent", "created", "part-1", "completed"])(
	"never silently continues after the %s journal write fails",
	async (record) => {
		const put = journal.put.bind(journal);
		vi.spyOn(journal, "put").mockImplementation(
			async (key, body, condition) => {
				if (key.endsWith(`/${record}.json`))
					throw new Error("journal unavailable");
				return put(key, body, condition);
			},
		);
		await expect(uploader.upload(input)).rejects.toThrow("journal unavailable");
		expect(calls("AbortMultipartUploadCommand")).toHaveLength(
			record === "intent" ? 0 : 1,
		);
	},
);
it.each([
	"CreateMultipartUploadCommand",
	"UploadPartCommand",
	"CompleteMultipartUploadCommand",
])("rejects missing provider identifiers from %s", async (name) => {
	const original = send.getMockImplementation();
	send.mockImplementation(async (command) =>
		command.constructor.name === name ? {} : original?.(command),
	);
	await expect(uploader.upload(input)).rejects.toThrow();
	expect(calls("AbortMultipartUploadCommand")).toHaveLength(
		name === "CreateMultipartUploadCommand" ? 0 : 1,
	);
});
it.each(["truncated", "grown", "changed", "missing"])(
	"aborts %s local inputs before committing",
	async (mode) => {
		if (mode === "truncated") input.file.bytes++;
		if (mode === "grown") input.file.bytes--;
		if (mode === "changed") input.file.sha256 = "0".repeat(64);
		if (mode === "missing") rmSync(input.file.path);
		await expect(uploader.upload(input)).rejects.toThrow();
		expect(calls("CompleteMultipartUploadCommand")).toHaveLength(0);
		expect(calls("AbortMultipartUploadCommand")).toHaveLength(1);
	},
);
it("preserves both failures when abort cannot be confirmed", async () => {
	send.mockImplementation(async (command) => {
		if (command.constructor.name === "CreateMultipartUploadCommand")
			return { UploadId: "upload-id" };
		throw new Error(command.constructor.name);
	});
	await expect(uploader.upload(input)).rejects.toMatchObject({
		name: "AggregateError",
		errors: [
			expect.objectContaining({ message: "UploadPartCommand" }),
			expect.objectContaining({ message: "AbortMultipartUploadCommand" }),
		],
	});
});
it("rejects invalid identifiers and excessive part counts before contacting storage", async () => {
	await expect(
		uploader.upload({ ...input, releaseId: "../escape" }),
	).rejects.toThrow();
	input.file.bytes = 10 * 1024 * 1024 * 10000 + 1;
	await expect(uploader.upload(input)).rejects.toThrow();
	expect(send).not.toHaveBeenCalled();
	expect(journal.objects.size).toBe(0);
});
