import { createHash } from "node:crypto";
import {
	mkdtempSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { prepareWorker } from "../../src/export/toolchain.js";

const state = vi.hoisted(() => ({ source: "", worker: vi.fn() }));
vi.mock("../../src/export/worker.js", () => ({
	get exporterPath() {
		return state.source;
	},
	worker: state.worker,
}));
const version = {
	exporterVersion: "1",
	go: "go1.26.12",
	modules: {
		"github.com/maxmind/mmdbwriter": "v1.2.0",
		"github.com/oschwald/maxminddb-golang/v2": "v2.9.1",
		"go4.org/netipx": "frozen-dependency",
	},
};
let directory: string;
beforeEach(() => {
	directory = mkdtempSync(join(tmpdir(), "worker-provenance-"));
	state.source = join(directory, "source-worker");
	writeFileSync(state.source, "original executable");
	state.worker
		.mockReset()
		.mockImplementation(async (_args, _input, consume) =>
			consume(Readable.from([Buffer.from(JSON.stringify(version))])),
		);
});
afterEach(() => rmSync(directory, { recursive: true, force: true }));
it("hashes a private executable and validates versions from that same immutable copy", async () => {
	state.worker.mockImplementation(async (_args, _input, consume) => {
		writeFileSync(state.source, "another checkout's executable");
		return consume(Readable.from([Buffer.from(JSON.stringify(version))]));
	});
	const runtime = await prepareWorker(directory);
	expect(readFileSync(runtime.path, "utf8")).toBe("original executable");
	expect(statSync(runtime.path).mode & 0o777).toBe(0o700);
	expect(runtime.version).toEqual(version);
	expect(runtime.executable).toEqual({
		sha256: createHash("sha256").update("original executable").digest("hex"),
		bytes: 19,
	});
	expect(state.worker).toHaveBeenCalledWith(
		["version"],
		expect.any(Readable),
		expect.any(Function),
		runtime.path,
	);
});
it.each([
	{ ...version, exporterVersion: "2" },
	{ ...version, go: "go1.25.0" },
	{
		...version,
		modules: { ...version.modules, "github.com/maxmind/mmdbwriter": "v1.1.0" },
	},
	{
		...version,
		modules: {
			...version.modules,
			"github.com/oschwald/maxminddb-golang/v2": "v2.5.0",
		},
	},
])("rejects stale or mismatched worker provenance %j", async (reported) => {
	state.worker.mockImplementation(async (_args, _input, consume) =>
		consume(Readable.from([Buffer.from(JSON.stringify(reported))])),
	);
	await expect(prepareWorker(directory)).rejects.toThrow("Invalid input");
});
it("rejects a worker that does not support the version handshake", async () => {
	state.worker.mockRejectedValue(new Error("unknown command: version"));
	await expect(prepareWorker(directory)).rejects.toThrow("unknown command");
});
