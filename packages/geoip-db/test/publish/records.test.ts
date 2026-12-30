import { Readable } from "node:stream";
import { setTimeout } from "node:timers/promises";
import { expect, it, vi } from "vitest";
import {
	encode,
	hash,
	readLatest,
	readRecord,
	writeExact,
} from "../../src/publish/records.js";
import {
	cancelPublication,
	readState,
	registerState,
	requestStateKey,
} from "../../src/publish/state.js";
import { MemoryStore } from "../release/memory-store.js";

vi.mock("node:timers/promises", () => ({
	setTimeout: vi.fn().mockResolvedValue(undefined),
}));

it("bounds small records and preserves exact bytes and opaque ETags", async () => {
	const store = new MemoryStore();
	expect(await readRecord(store, "missing")).toBeNull();
	const body = encode({ message: "Montréal" });
	const etag = store.set("record", body);
	expect(await readRecord(store, "record")).toEqual({ text: body, etag });
	store.set("invalid-utf8", Buffer.from([255]));
	await expect(readRecord(store, "invalid-utf8")).rejects.toThrow("UTF-8");
	store.set("large", Buffer.alloc(5 * 1024 * 1024 + 1));
	await expect(readRecord(store, "large")).rejects.toThrow("5 MiB");
	const put = vi.spyOn(store, "put");
	await expect(
		writeExact(store, "large", "x".repeat(5 * 1024 * 1024 + 1), "absent"),
	).rejects.toThrow("5 MiB");
	expect(put).not.toHaveBeenCalled();
});
it("propagates interrupted record streams", async () => {
	const body = Readable.from(
		(async function* () {
			yield "partial";
			throw new Error("interrupted");
		})(),
	);
	await expect(
		readRecord({ get: async () => ({ body, etag: "opaque" }) }, "key"),
	).rejects.toThrow("interrupted");
});
it("reconciles exact immutable retries and lost write responses without replacing a conflicting record", async () => {
	const store = new MemoryStore();
	const etag = await writeExact(store, "key", "first", "absent");
	expect(await writeExact(store, "key", "first", "absent")).toBe(etag);
	await expect(writeExact(store, "key", "different", "absent")).rejects.toThrow(
		"conflict",
	);
	expect(store.objects.get("key")?.bytes.toString()).toBe("first");
	vi.spyOn(store, "put").mockImplementationOnce(async (key, value) => {
		store.set(key, value);
		throw new Error("lost response");
	});
	expect(await writeExact(store, "other", "new", "absent")).toBe(
		store.objects.get("other")?.etag,
	);
	vi.spyOn(store, "put").mockRejectedValueOnce(new Error("offline"));
	await expect(writeExact(store, "absent", "new", "absent")).rejects.toThrow(
		"offline",
	);
});
it("parses discovery or fails closed instead of inferring a release", async () => {
	const store = new MemoryStore();
	expect(await readLatest(store)).toBeNull();
	store.set("latest.json", "{}");
	await expect(readLatest(store)).rejects.toThrow();
});

it("backs off boundedly on R2 key throttling without refreshing a conditional-write token", async () => {
	vi.mocked(setTimeout).mockClear();
	const store = new MemoryStore();
	const etag = store.set("key", "before");
	const throttle = Object.assign(new Error("rate limited"), {
		$metadata: { httpStatusCode: 429 },
	});
	const put = vi
		.spyOn(store, "put")
		.mockRejectedValueOnce(throttle)
		.mockRejectedValueOnce(throttle);
	await writeExact(store, "key", "after", { etag });
	expect(put.mock.calls).toEqual(
		Array.from({ length: 3 }, () => ["key", "after", { etag }]),
	);
	expect(vi.mocked(setTimeout).mock.calls).toEqual([[1100], [2200]]);
	put.mockRejectedValue(throttle);
	await expect(writeExact(store, "other", "value", "absent")).rejects.toBe(
		throttle,
	);
	expect(put.mock.calls).toHaveLength(6);
});

it.each([null, { $metadata: {} }, { $metadata: { httpStatusCode: 500 } }])(
	"does not retry non-throttle failures: %j",
	async (error) => {
		const store = new MemoryStore();
		const put = vi.spyOn(store, "put").mockRejectedValue(error);
		await expect(writeExact(store, "key", "value", "absent")).rejects.toBe(
			error,
		);
		expect(put).toHaveBeenCalledOnce();
	},
);
it("registers request identity once and serializes cancellation", async () => {
	const store = new MemoryStore(),
		binding = hash("request"),
		key = requestStateKey("release");
	await expect(readState(store, key, binding)).rejects.toThrow(
		"not registered",
	);
	const initial = await registerState(store, key, binding);
	expect((await registerState(store, key, binding)).etag).toBe(initial.etag);
	await expect(registerState(store, key, hash("other"))).rejects.toThrow(
		"publication request",
	);
	await expect(
		cancelPublication(store, "release", binding, ""),
	).rejects.toThrow();
	const cancelled = await cancelPublication(
		store,
		"release",
		binding,
		"Operator cancellation",
	);
	expect(cancelled.state).toBe("cancelled");
	expect(await cancelPublication(store, "release", binding, "again")).toEqual(
		cancelled,
	);
	await expect(
		store.put(key, encode({ ...initial.value, state: "publishing" }), {
			etag: initial.etag,
		}),
	).rejects.toThrow("conflict");
});
