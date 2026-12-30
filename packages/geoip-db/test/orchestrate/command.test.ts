import { afterEach, expect, it, vi } from "vitest";
import { runBuildCommand } from "../../src/orchestrate/command.js";

const mocks = vi.hoisted(() => ({
	construct: vi.fn(),
	destroy: vi.fn(),
	run: vi.fn(),
}));
vi.mock("@aws-sdk/client-s3", async (original) => ({
	...(await original<typeof import("@aws-sdk/client-s3")>()),
	S3Client: class {
		constructor(input: unknown) {
			mocks.construct(input);
		}
		destroy = mocks.destroy;
	},
}));
vi.mock("../../src/orchestrate/build.js", () => ({
	runReleaseBuild: mocks.run,
}));
afterEach(() => {
	vi.resetAllMocks();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});
const pin = { path: "/trusted/input", sha256: "a".repeat(64), bytes: 1 };
const config = () => ({
	storage: {
		endpoint: `https://${"a".repeat(32)}.r2.cloudflarestorage.com`,
		bucket: "private-builds",
	},
	build: {
		request: pin,
		configuration: pin,
		policy: pin,
		benchmark: pin,
		replayArchive: null,
		baseline: null,
		origin: "https://releases.example/",
		outputDirectory: "/trusted/build",
		limits: { metadataBytes: 5242880, artifactBytes: 1024, sqliteBytes: 1024 },
		intake: { attempts: 1, timeoutMs: 1000 },
		budgets: { maxDurationMs: 10000, maxRssBytes: 1024, maxScratchBytes: 1024 },
		maxAssessmentAgeMs: 1000,
	},
});
const environment = {
	R2_ACCESS_KEY_ID: "test-access",
	R2_SECRET_ACCESS_KEY: "test-secret",
};
it("uses only the configured private store and builder credentials, with bounded SDK requests", async () => {
	mocks.run.mockResolvedValue({ status: "ready" });
	const diagnostic = vi.fn();
	expect(await runBuildCommand(config(), environment, diagnostic)).toEqual({
		status: "ready",
	});
	expect(mocks.construct).toHaveBeenCalledWith(
		expect.objectContaining({
			credentials: {
				accessKeyId: "test-access",
				secretAccessKey: "test-secret",
			},
			maxAttempts: 1,
			requestHandler: {
				requestTimeout: 1800000,
				socketTimeout: 1800000,
				throwOnRequestTimeout: true,
			},
		}),
	);
	expect(mocks.run).toHaveBeenCalledWith(
		expect.objectContaining({ bucket: "private-builds" }),
		config().build,
		diagnostic,
	);
	expect(mocks.destroy).toHaveBeenCalledOnce();
});
it("closes the client when the build rejects", async () => {
	mocks.run.mockRejectedValue(new Error("failed"));
	await expect(runBuildCommand(config(), environment, vi.fn())).rejects.toThrow(
		"failed",
	);
	expect(mocks.destroy).toHaveBeenCalledOnce();
});
it.each(["credentials", "origin", "endpoint", "platform"])(
	"rejects invalid %s before creating the client",
	async (field) => {
		const input = config();
		if (field === "origin") input.build.origin = "http://invalid/";
		if (field === "endpoint") input.storage.endpoint = "https://invalid/";
		if (field === "platform")
			vi.stubGlobal("process", { ...process, platform: "darwin" });
		await expect(
			runBuildCommand(
				input,
				field === "credentials" ? {} : environment,
				vi.fn(),
			),
		).rejects.toThrow();
		expect(mocks.construct).not.toHaveBeenCalled();
	},
);
