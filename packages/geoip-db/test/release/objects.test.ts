import { createHash } from "node:crypto";
import {
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Readable } from "node:stream";
import {
	GetObjectCommand,
	PutObjectCommand,
	type S3Client,
} from "@aws-sdk/client-s3";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	R2ObjectStore,
	readObjectJson,
	restoreObject,
} from "../../src/release/objects.js";
import { MemoryStore } from "./memory-store.js";

const upload = vi.hoisted(() => ({ done: vi.fn() }));
vi.mock("@aws-sdk/lib-storage", () => ({
	Upload: class {
		constructor(private options: unknown) {}
		done() {
			return upload.done(this.options);
		}
	},
}));

const directories: string[] = [];
function temporaryFile(): string {
	const dir = mkdtempSync(join(tmpdir(), "release-objects-"));
	directories.push(dir);
	return join(dir, "artifact");
}
afterEach(() => {
	for (const dir of directories.splice(0))
		rmSync(dir, { recursive: true, force: true });
	vi.restoreAllMocks();
});

describe("R2 storage adapter", () => {
	function client() {
		const send = vi.fn();
		return {
			send,
			store: new R2ObjectStore({ send } as unknown as S3Client, "geo-db"),
		};
	}

	it("streams objects while preserving their opaque ETags", async () => {
		const { send, store } = client();
		send.mockResolvedValue({
			Body: { transformToWebStream: () => new Response("payload").body },
			ETag: '"opaque"',
		});
		const object = await store.get("release/file");
		expect(object?.etag).toBe('"opaque"');
		expect(await object?.body.toArray()).toEqual([Buffer.from("payload")]);
		expect(send.mock.calls[0][0]).toBeInstanceOf(GetObjectCommand);
		expect(send.mock.calls[0][0].input).toEqual({
			Bucket: "geo-db",
			Key: "release/file",
		});
	});

	it("reuses native Node response streams without converting them", async () => {
		const { send, store } = client();
		const body = Readable.from([Buffer.from("payload")]);
		const transformToWebStream = vi.fn(() => Readable.toWeb(body));
		send.mockResolvedValue({
			Body: Object.assign(body, { transformToWebStream }),
			ETag: '"native"',
		});
		const object = await store.get("file");
		expect(object?.body).toBe(body);
		expect(object?.etag).toBe('"native"');
		expect(await object?.body.toArray()).toEqual([Buffer.from("payload")]);
		expect(transformToWebStream).not.toHaveBeenCalled();
	});

	it.each([{ ETag: "etag" }, { Body: {} }])(
		"rejects incomplete object responses %#",
		async (response) => {
			const { send, store } = client();
			send.mockResolvedValue(response);
			await expect(store.get("file")).rejects.toThrow("Incomplete R2 object");
		},
	);

	it("distinguishes missing keys from denied or failed reads", async () => {
		const { send, store } = client();
		send.mockRejectedValueOnce({ name: "NoSuchKey" });
		expect(await store.get("missing")).toBeUndefined();
		const denied = new Error("Denied");
		send.mockRejectedValueOnce(denied);
		await expect(store.get("private")).rejects.toBe(denied);
	});

	it.each([null, undefined, "unavailable", 42, {}])(
		"rethrows non-Error failures unchanged %#",
		async (failure) => {
			const { send, store } = client();
			send.mockRejectedValue(failure);
			await expect(store.get("file")).rejects.toBe(failure);
		},
	);

	it.each([
		["absent" as const, { IfNoneMatch: "*" }],
		[{ etag: '"old"' }, { IfMatch: '"old"' }],
	])(
		"enforces the requested write condition %#",
		async (condition, expected) => {
			const { send, store } = client();
			send.mockResolvedValue({ ETag: '"new"' });
			expect(await store.put("latest.json", "{}", condition)).toBe('"new"');
			expect(send.mock.calls[0][0]).toBeInstanceOf(PutObjectCommand);
			expect(send.mock.calls[0][0].input).toEqual({
				Bucket: "geo-db",
				Key: "latest.json",
				Body: "{}",
				ContentType: "application/json",
				CacheControl: "no-store",
				...expected,
			});
		},
	);

	it("propagates conflicts and refuses an unidentifiable write", async () => {
		const { send, store } = client();
		const conflict = new Error("PreconditionFailed");
		send.mockRejectedValueOnce(conflict).mockResolvedValueOnce({});
		await expect(store.put("manifest", "{}", "absent")).rejects.toBe(conflict);
		await expect(store.put("manifest", "{}", "absent")).rejects.toThrow(
			"Missing R2 write ETag",
		);
	});

	it.each([true, false])(
		"streams large artifacts and requires an upload ETag (%s)",
		async (success) => {
			const { store } = client();
			const path = temporaryFile();
			writeFileSync(path, "artifact");
			upload.done.mockImplementation(
				async (options: {
					params: { Body: Readable; Key: string };
					queueSize: number;
					leavePartsOnError: boolean;
				}) => {
					expect(options.params.Key).toBe("unique-artifact-key");
					expect(options.queueSize).toBe(1);
					expect(options.leavePartsOnError).toBe(false);
					expect(
						Buffer.concat(await options.params.Body.toArray()).toString(),
					).toBe("artifact");
					return success ? { ETag: '"upload"' } : {};
				},
			);
			if (success)
				expect(await store.upload("unique-artifact-key", path)).toBe(
					'"upload"',
				);
			else
				await expect(store.upload("unique-artifact-key", path)).rejects.toThrow(
					"Missing R2 upload ETag",
				);
		},
	);
});

describe("verified object reads", () => {
	it("reads bounded JSON and handles an absent record", async () => {
		const store = new MemoryStore();
		expect(await readObjectJson(store, "absent")).toBeUndefined();
		const etag = store.set("record", '{"value":42}');
		expect(await readObjectJson(store, "record")).toEqual({
			value: { value: 42 },
			etag,
		});
		store.set("bad", "not-json");
		await expect(readObjectJson(store, "bad")).rejects.toThrow();
		store.set("large", Buffer.alloc(5 * 1024 * 1024 + 1));
		await expect(readObjectJson(store, "large")).rejects.toThrow(
			"exceeds 5 MiB",
		);
	});

	it("atomically restores exactly the recorded artifact", async () => {
		const store = new MemoryStore();
		const path = temporaryFile();
		writeFileSync(path, "previous");
		const etag = store.set("file", "bytes");
		const sha256 = createHash("sha256").update("bytes").digest("hex");
		expect(await restoreObject(store, "file", path, { sha256, bytes: 5 })).toBe(
			etag,
		);
		expect(readFileSync(path, "utf8")).toBe("bytes");
		await expect(
			restoreObject(store, "file", path, { sha256: "bad", bytes: 5 }),
		).rejects.toThrow("recorded bytes");
		await expect(
			restoreObject(store, "file", path, { sha256, bytes: 6 }),
		).rejects.toThrow("recorded bytes");
		await expect(
			restoreObject(store, "absent", path, { sha256, bytes: 5 }),
		).rejects.toThrow("does not exist");
		expect(readFileSync(path, "utf8")).toBe("bytes");
	});

	it("preserves the existing file when a download is truncated", async () => {
		const store = new MemoryStore();
		const body = Readable.from(
			(async function* () {
				yield "partial";
				throw new Error("interrupted");
			})(),
		);
		vi.spyOn(store, "get").mockResolvedValue({
			etag: "etag",
			body,
		});
		const path = temporaryFile();
		writeFileSync(path, "previous");
		await expect(
			restoreObject(store, "file", path, { sha256: "hash", bytes: 5 }),
		).rejects.toThrow("interrupted");
		expect(readFileSync(path, "utf8")).toBe("previous");
		expect(body.destroyed).toBe(true);
		expect(readdirSync(dirname(path))).toEqual(["artifact"]);
	});
});
