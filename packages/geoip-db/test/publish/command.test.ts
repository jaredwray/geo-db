import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, expect, it, vi } from "vitest";
import { runPublisherCommand } from "../../src/publish/command.js";
import { limits } from "./fixture.js";

const mocks = vi.hoisted(() => ({
	construct: vi.fn(),
	destroy: vi.fn(),
	publish: vi.fn(),
	recover: vi.fn(),
	rollback: vi.fn(),
	cancel: vi.fn(),
	discover: vi.fn(),
}));
vi.mock("@aws-sdk/client-s3", async (importOriginal) => ({
	...(await importOriginal<typeof import("@aws-sdk/client-s3")>()),
	S3Client: class {
		constructor(input: unknown) {
			mocks.construct(input);
		}
		destroy = mocks.destroy;
	},
}));
vi.mock("../../src/publish/publisher.js", () => ({
	publishRelease: mocks.publish,
	recoverPublication: mocks.recover,
	rollbackRelease: mocks.rollback,
}));
vi.mock("../../src/publish/state.js", () => ({
	cancelPublication: mocks.cancel,
}));
vi.mock("../../src/publish/records.js", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../src/publish/records.js")>()),
	readLatest: mocks.discover,
}));
afterEach(() => vi.resetAllMocks());
const storage = {
	endpoint: `https://${"a".repeat(32)}.r2.cloudflarestorage.com`,
	bucket: "geo-db",
	origin: "https://releases.example/",
};
const credentials = {
	R2_ACCESS_KEY_ID: "test-access",
	R2_SECRET_ACCESS_KEY: "test-secret",
};
const file = { path: "/trusted/file", sha256: "a".repeat(64), bytes: 1 };
const verification = { scratchDirectory: "/trusted/scratch", limits };
const operations = [
	{
		action: "publish",
		request: file,
		report: file,
		details: file,
		sources: file,
		notices: file,
		artifacts: { cityMmdb: file, asnMmdb: file, sqliteGzip: file },
		...verification,
		maxAssessmentAgeMs: 3600000,
	},
	{
		action: "recover",
		kind: "publish",
		id: "release",
		bindingSha256: file.sha256,
		...verification,
	},
	{
		action: "rollback",
		operationId: "rollback",
		target: { releaseId: "release", manifestSha256: file.sha256 },
		expectedPublicationId: "previous",
		reason: "reviewed rollback",
		...verification,
	},
	{
		action: "cancel",
		releaseId: "release",
		requestSha256: file.sha256,
		reason: "operator cancelled",
	},
	{ action: "discover" },
];
it.each(operations)(
	"runs the $action operation and closes the SDK client",
	async (operation) => {
		for (const fn of [
			mocks.publish,
			mocks.recover,
			mocks.rollback,
			mocks.cancel,
			mocks.discover,
		])
			fn.mockResolvedValue({ result: operation.action });
		expect(
			await runPublisherCommand({ storage, operation }, credentials),
		).toEqual({ result: operation.action });
		expect(mocks.construct).toHaveBeenCalledWith({
			region: "auto",
			endpoint: storage.endpoint,
			credentials: {
				accessKeyId: "test-access",
				secretAccessKey: "test-secret",
			},
			maxAttempts: 1,
			requestHandler: {
				requestTimeout: 1800000,
				throwOnRequestTimeout: true,
				socketTimeout: 1800000,
			},
		});
		expect(mocks.destroy).toHaveBeenCalledOnce();
		if (operation.action === "publish")
			expect(mocks.publish).toHaveBeenCalledWith(
				expect.objectContaining({
					uploader: expect.any(Object),
					publicReader: expect.any(Object),
				}),
				expect.objectContaining({ origin: storage.origin }),
			);
	},
);
it("requires an explicit public bucket instead of inferring a deployment target", async () => {
	const { bucket: _bucket, ...partial } = storage;
	await expect(
		runPublisherCommand(
			{ storage: partial, operation: { action: "discover" } },
			credentials,
		),
	).rejects.toThrow();
	expect(mocks.construct).not.toHaveBeenCalled();
});
it("uses a real SDK handler that rejects stalled requests with the configured timeout policy", async () => {
	const { S3Client, GetObjectCommand } =
		await vi.importActual<typeof import("@aws-sdk/client-s3")>(
			"@aws-sdk/client-s3",
		);
	await runPublisherCommand(
		{ storage, operation: { action: "discover" } },
		credentials,
	);
	const configuration = mocks.construct.mock.calls[0][0];
	const server = createServer(() => {});
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	const client = new S3Client({
		...configuration,
		endpoint: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
		forcePathStyle: true,
		requestHandler: {
			...configuration.requestHandler,
			requestTimeout: 30,
			socketTimeout: 1000,
		},
	});
	try {
		await expect(
			client.send(
				new GetObjectCommand({ Bucket: "test-bucket", Key: "stalled" }),
				{ abortSignal: AbortSignal.timeout(3000) },
			),
		).rejects.toMatchObject({ name: "TimeoutError" });
	} finally {
		client.destroy();
		server.closeAllConnections();
		await new Promise<void>((resolve) => server.close(() => resolve()));
	}
});
it("closes the client when a publication fails", async () => {
	mocks.publish.mockRejectedValue(new Error("publication failed"));
	await expect(
		runPublisherCommand({ storage, operation: operations[0] }, credentials),
	).rejects.toThrow("publication failed");
	expect(mocks.destroy).toHaveBeenCalledOnce();
});
it.each(["credentials", "endpoint", "origin", "operation"])(
	"rejects invalid %s before creating a client",
	async (invalid) => {
		const config = {
			storage: { ...storage },
			operation: { action: "discover" },
		};
		if (invalid === "endpoint")
			config.storage.endpoint = "https://untrusted.example/";
		if (invalid === "origin")
			config.storage.origin = "http://insecure.example/";
		if (invalid === "operation") config.operation.action = "unknown";
		await expect(
			runPublisherCommand(config, invalid === "credentials" ? {} : credentials),
		).rejects.toThrow();
		expect(mocks.construct).not.toHaveBeenCalled();
	},
);
