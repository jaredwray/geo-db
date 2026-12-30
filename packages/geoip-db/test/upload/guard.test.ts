import { HeadObjectCommand, type S3Client } from "@aws-sdk/client-s3";
import { describe, expect, it, vi } from "vitest";
import { assertPublishable } from "../../src/upload/guard.js";

function mockClient(send: ReturnType<typeof vi.fn>): S3Client {
	return { send } as unknown as S3Client;
}

// An object name, not a credential; hoisted so secret scanners do not misread it.
const RELEASE_KEY = "geoip-2026-09-12.db";

describe("assertPublishable", () => {
	it("allows a date-named key that does not exist yet", async () => {
		const send = vi
			.fn()
			.mockRejectedValue(
				Object.assign(new Error("Not Found"), { name: "NotFound" }),
			);
		await expect(
			assertPublishable(mockClient(send), "bucket", RELEASE_KEY),
		).resolves.toBeUndefined();
		expect(send).toHaveBeenCalledTimes(1);
		const command = send.mock.calls[0][0] as HeadObjectCommand;
		expect(command).toBeInstanceOf(HeadObjectCommand);
		expect(command.input).toEqual({ Bucket: "bucket", Key: RELEASE_KEY });
	});

	it.each([
		"geoip-2026-09-12.2.db",
		"geoip-custom.db",
		"geoip-2026-09-12.db.gz",
		"2026-09-12.db",
	])("refuses %s before contacting the bucket", async (key) => {
		const send = vi.fn();
		await expect(
			assertPublishable(mockClient(send), "bucket", key),
		).rejects.toThrow(
			`Refusing to publish ${key}: legacy release discovery requires geoip-YYYY-MM-DD.db`,
		);
		expect(send).not.toHaveBeenCalled();
	});

	it("refuses to replace a release that already exists", async () => {
		const send = vi.fn().mockResolvedValue({ ContentLength: 1 });
		await expect(
			assertPublishable(mockClient(send), "bucket", RELEASE_KEY),
		).rejects.toThrow(
			`Refusing to replace published release ${RELEASE_KEY} in bucket`,
		);
	});

	it("surfaces other lookup failures unchanged", async () => {
		const failure = Object.assign(new Error("Access Denied"), {
			name: "AccessDenied",
		});
		const send = vi.fn().mockRejectedValue(failure);
		await expect(
			assertPublishable(mockClient(send), "bucket", RELEASE_KEY),
		).rejects.toBe(failure);
	});

	it("surfaces non-Error lookup failures unchanged", async () => {
		const send = vi.fn().mockRejectedValue(undefined);
		await expect(
			assertPublishable(mockClient(send), "bucket", RELEASE_KEY),
		).rejects.toBeUndefined();
	});
});
