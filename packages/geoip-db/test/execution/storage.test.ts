import { S3Client } from "@aws-sdk/client-s3";
import { afterEach, expect, it, vi } from "vitest";
import { executionStores, listObjects } from "../../src/execution/storage.js";
import { fixture } from "./fixture.js";

afterEach(() => vi.restoreAllMocks());
it("uses one key and one bucket for the private records and the releases", async () => {
	const stores = executionStores(fixture().settings, {
		R2_ACCESS_KEY_ID: "access",
		R2_SECRET_ACCESS_KEY: "secret",
	});
	expect(await stores.client.config.credentials()).toMatchObject({
		accessKeyId: "access",
		secretAccessKey: "secret",
	});
	expect(stores.control.bucket).toBe("geo-db");
	expect(stores.api.bucket).toBe("geo-db");
	stores.client.destroy();
});
it("rejects missing credentials", () => {
	expect(() =>
		executionStores(fixture().settings, { R2_ACCESS_KEY_ID: "access" }),
	).toThrow();
});
it("lists all pages and handles an empty final page", async () => {
	const client = new S3Client({ region: "auto" });
	const send = vi
		.spyOn(client, "send")
		.mockResolvedValueOnce({
			Contents: [
				{ Key: "file", Size: 2, LastModified: new Date("2026-09-20") },
			],
			IsTruncated: true,
			NextContinuationToken: "next",
		} as never)
		.mockResolvedValueOnce({} as never);
	expect(await listObjects(client, "bucket", "prefix")).toEqual([
		{ key: "file", bytes: 2, modifiedAt: "2026-09-20T00:00:00.000Z" },
	]);
	expect(send.mock.calls[1][0].input).toMatchObject({
		ContinuationToken: "next",
	});
	client.destroy();
});
it.each(["key", "size", "date", "missing-token", "repeated-token", "limit"])(
	"rejects %s inventory",
	async (reason) => {
		const client = new S3Client({ region: "auto" });
		const object = { Key: "key", Size: 1, LastModified: new Date() };
		if (reason === "key") Object.assign(object, { Key: undefined });
		if (reason === "size") Object.assign(object, { Size: undefined });
		if (reason === "date") Object.assign(object, { LastModified: undefined });
		vi.spyOn(client, "send").mockResolvedValue({
			Contents: reason === "limit" ? Array(100001).fill(object) : [object],
			IsTruncated: reason.includes("token"),
			NextContinuationToken: reason === "repeated-token" ? "same" : undefined,
		} as never);
		await expect(listObjects(client, "bucket", "")).rejects.toThrow();
		client.destroy();
	},
);
