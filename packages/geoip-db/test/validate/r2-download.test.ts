import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { S3Client } from "@aws-sdk/client-s3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	createR2Client,
	downloadFromR2,
	ensureGeoipDb,
	ensureMaxmindDb,
	findLatestGeoipKey,
} from "../../src/validate/r2-download.js";

function mockClient(send: ReturnType<typeof vi.fn>): S3Client {
	return { send } as unknown as S3Client;
}

const TEST_DIR = path.resolve(import.meta.dirname, "../.test-data-r2");

beforeEach(() => {
	mkdirSync(TEST_DIR, { recursive: true });
});

afterEach(() => {
	rmSync(TEST_DIR, { recursive: true, force: true });
});

describe("createR2Client", () => {
	it("should create an S3Client with provided credentials", () => {
		const client = createR2Client({
			accessKeyId: "test-key",
			secretAccessKey: "test-secret",
		});
		expect(client).toBeDefined();
	});

	it("should use custom endpoint when provided", () => {
		const client = createR2Client({
			accessKeyId: "test-key",
			secretAccessKey: "test-secret",
			endpoint: "https://custom.endpoint.com",
		});
		expect(client).toBeDefined();
	});
});

describe("findLatestGeoipKey", () => {
	it("should return the latest geoip key sorted by name", async () => {
		const mockSend = vi.fn().mockResolvedValue({
			Contents: [
				{ Key: "geoip-2026-01-01.db" },
				{ Key: "geoip-2026-03-15.db" },
				{ Key: "geoip-2026-02-10.db" },
				{ Key: "GeoIP2-City.mmdb" },
				{ Key: "geoip-backup.db.bak" },
			],
		});
		const client = mockClient(mockSend);

		const key = await findLatestGeoipKey(client, "test-bucket");
		expect(key).toBe("geoip-2026-03-15.db");
	});

	it("should return undefined when no matching files", async () => {
		const mockSend = vi.fn().mockResolvedValue({
			Contents: [{ Key: "GeoIP2-City.mmdb" }],
		});
		const client = mockClient(mockSend);

		const key = await findLatestGeoipKey(client);
		expect(key).toBeUndefined();
	});

	it("should return undefined when Contents is empty", async () => {
		const mockSend = vi.fn().mockResolvedValue({ Contents: [] });
		const client = mockClient(mockSend);

		const key = await findLatestGeoipKey(client);
		expect(key).toBeUndefined();
	});

	it("should return undefined when Contents is missing", async () => {
		const mockSend = vi.fn().mockResolvedValue({});
		const client = mockClient(mockSend);

		const key = await findLatestGeoipKey(client);
		expect(key).toBeUndefined();
	});

	it("should handle entries with undefined Key", async () => {
		const mockSend = vi.fn().mockResolvedValue({
			Contents: [{ Key: undefined }, { Key: "geoip-2026-01-01.db" }],
		});
		const client = mockClient(mockSend);

		const key = await findLatestGeoipKey(client);
		expect(key).toBe("geoip-2026-01-01.db");
	});

	it("should paginate when IsTruncated is true", async () => {
		const mockSend = vi
			.fn()
			.mockResolvedValueOnce({
				Contents: [{ Key: "geoip-2026-01-01.db" }],
				IsTruncated: true,
				NextContinuationToken: "token123",
			})
			.mockResolvedValueOnce({
				Contents: [{ Key: "geoip-2026-06-01.db" }],
				IsTruncated: false,
			});
		const client = mockClient(mockSend);

		const key = await findLatestGeoipKey(client, "test-bucket");
		expect(key).toBe("geoip-2026-06-01.db");
		expect(mockSend).toHaveBeenCalledTimes(2);
	});
});

describe("downloadFromR2", () => {
	it("should skip download if file already exists", async () => {
		const destPath = path.join(TEST_DIR, "existing.db");
		writeFileSync(destPath, "existing data");

		const mockSend = vi.fn();
		const client = mockClient(mockSend);

		const result = await downloadFromR2(client, "test.db", destPath);
		expect(result).toBe(destPath);
		expect(mockSend).not.toHaveBeenCalled();
	});

	it("should download file from R2", async () => {
		const destPath = path.join(TEST_DIR, "downloaded.db");
		const mockBody = {
			transformToWebStream: () =>
				new ReadableStream({
					start(controller) {
						controller.enqueue(new TextEncoder().encode("test content"));
						controller.close();
					},
				}),
		};
		const mockSend = vi.fn().mockResolvedValue({ Body: mockBody });
		const client = mockClient(mockSend);

		const result = await downloadFromR2(
			client,
			"test.db",
			destPath,
			"my-bucket",
		);
		expect(result).toBe(destPath);
		expect(existsSync(destPath)).toBe(true);
	});

	it("should create parent directories", async () => {
		const destPath = path.join(TEST_DIR, "sub", "dir", "new.db");
		const mockBody = {
			transformToWebStream: () =>
				new ReadableStream({
					start(controller) {
						controller.enqueue(new TextEncoder().encode("data"));
						controller.close();
					},
				}),
		};
		const mockSend = vi.fn().mockResolvedValue({ Body: mockBody });
		const client = mockClient(mockSend);

		await downloadFromR2(client, "new.db", destPath);
		expect(existsSync(destPath)).toBe(true);
	});

	it("should throw when response body is empty", async () => {
		const destPath = path.join(TEST_DIR, "empty.db");
		const mockSend = vi.fn().mockResolvedValue({ Body: undefined });
		const client = mockClient(mockSend);

		await expect(downloadFromR2(client, "empty.db", destPath)).rejects.toThrow(
			"Empty response body for key: empty.db",
		);
	});
});

describe("ensureGeoipDb", () => {
	it("should find and download the latest geoip db", async () => {
		const mockBody = {
			transformToWebStream: () =>
				new ReadableStream({
					start(controller) {
						controller.enqueue(new TextEncoder().encode("db content"));
						controller.close();
					},
				}),
		};
		const mockSend = vi
			.fn()
			.mockResolvedValueOnce({
				Contents: [{ Key: "geoip-2026-04-01.db" }],
			})
			.mockResolvedValueOnce({ Body: mockBody });
		const client = mockClient(mockSend);

		const result = await ensureGeoipDb(client, TEST_DIR);
		expect(result).toBe(path.join(TEST_DIR, "geoip-2026-04-01.db"));
		expect(existsSync(result)).toBe(true);
	});

	it("should throw when no geoip db exists in R2", async () => {
		const mockSend = vi.fn().mockResolvedValue({ Contents: [] });
		const client = mockClient(mockSend);

		await expect(ensureGeoipDb(client, TEST_DIR)).rejects.toThrow(
			"No geoip-*.db files found in R2 bucket",
		);
	});

	it("should pass bucket through", async () => {
		const mockBody = {
			transformToWebStream: () =>
				new ReadableStream({
					start(controller) {
						controller.enqueue(new TextEncoder().encode("data"));
						controller.close();
					},
				}),
		};
		const mockSend = vi
			.fn()
			.mockResolvedValueOnce({
				Contents: [{ Key: "geoip-2026-01-01.db" }],
			})
			.mockResolvedValueOnce({ Body: mockBody });
		const client = mockClient(mockSend);

		await ensureGeoipDb(client, TEST_DIR, "custom-bucket");
		// Verify the ListObjects call used the custom bucket
		const listCall = mockSend.mock.calls[0][0];
		expect(listCall.input.Bucket).toBe("custom-bucket");
	});
});

describe("ensureMaxmindDb", () => {
	it("should download GeoIP2-City.mmdb", async () => {
		const mockBody = {
			transformToWebStream: () =>
				new ReadableStream({
					start(controller) {
						controller.enqueue(new TextEncoder().encode("mmdb content"));
						controller.close();
					},
				}),
		};
		const mockSend = vi.fn().mockResolvedValue({ Body: mockBody });
		const client = mockClient(mockSend);

		const result = await ensureMaxmindDb(client, TEST_DIR);
		expect(result).toBe(path.join(TEST_DIR, "GeoIP2-City.mmdb"));
		expect(existsSync(result)).toBe(true);
	});

	it("should skip download if mmdb already exists", async () => {
		const destPath = path.join(TEST_DIR, "GeoIP2-City.mmdb");
		writeFileSync(destPath, "existing mmdb");

		const mockSend = vi.fn();
		const client = mockClient(mockSend);

		const result = await ensureMaxmindDb(client, TEST_DIR);
		expect(result).toBe(destPath);
		expect(mockSend).not.toHaveBeenCalled();
	});

	it("should pass bucket through", async () => {
		const mockBody = {
			transformToWebStream: () =>
				new ReadableStream({
					start(controller) {
						controller.enqueue(new TextEncoder().encode("data"));
						controller.close();
					},
				}),
		};
		const mockSend = vi.fn().mockResolvedValue({ Body: mockBody });
		const client = mockClient(mockSend);

		await ensureMaxmindDb(client, TEST_DIR, "my-bucket");
		const getCall = mockSend.mock.calls[0][0];
		expect(getCall.input.Bucket).toBe("my-bucket");
	});
});
