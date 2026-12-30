import * as subprocess from "node:child_process";
import { Readable } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import { jsonLines, worker } from "../../src/export/worker.js";

vi.mock("node:child_process", async (importOriginal) => ({
	...(await importOriginal<typeof import("node:child_process")>()),
}));

const collect = async (stream: Readable) =>
	Buffer.concat(await Array.fromAsync(stream)).toString();
afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllEnvs();
});

describe("MMDB worker lifecycle", () => {
	it("streams input and output with a real child", async () => {
		expect(
			await worker(
				["-e", "process.stdin.pipe(process.stdout)"],
				Readable.from(["hello"]),
				collect,
				process.execPath,
			),
		).toBe("hello");
	});
	it.each([undefined, "3GiB"])(
		"limits the Go heap when the environment has the limit %s",
		async (limit) => {
			vi.stubEnv("GOMEMLIMIT", limit);
			expect(
				await worker(
					["-e", "process.stdout.write(process.env.GOMEMLIMIT)"],
					Readable.from([]),
					collect,
					process.execPath,
				),
			).toBe(limit ?? "2GiB");
		},
	);
	it("bounds stderr and propagates nonzero exits", async () => {
		const error = await worker(
			["-e", "process.stderr.write('x'.repeat(10000)); process.exitCode=7"],
			Readable.from([]),
			collect,
			process.execPath,
		).catch((error) => error as Error);
		expect(error.message).toContain("MMDB worker failed (7)");
		expect(error.message.length).toBeLessThan(8300);
	});
	it("preserves worker diagnostics when rejected input breaks its pipe", async () => {
		await expect(
			worker(
				["-e", "process.stderr.write('invalid header'); process.exitCode=7"],
				Readable.from(
					(function* () {
						for (let index = 0; index < 1000; index++)
							yield Buffer.alloc(65536);
					})(),
				),
				collect,
				process.execPath,
			),
		).rejects.toThrow("MMDB worker failed (7): invalid header");
	});
	it("propagates stderr read failures and reaps the worker", async () => {
		const spawn = subprocess.spawn;
		vi.spyOn(subprocess, "spawn").mockImplementation((...args) => {
			const child = spawn(...args);
			child.once("spawn", () =>
				child.stderr?.destroy(new Error("stderr failure")),
			);
			return child;
		});
		await expect(
			worker(
				["-e", "setInterval(()=>{},1000)"],
				Readable.from([]),
				collect,
				process.execPath,
			),
		).rejects.toThrow("stderr failure");
	});
	it("lets a worker flush its diagnostic after closing the input pipe", async () => {
		await expect(
			worker(
				[
					"-e",
					"require('node:fs').closeSync(0); setTimeout(() => { process.stderr.write('late diagnostic'); process.exitCode = 7; }, 75)",
				],
				Readable.from(
					(function* () {
						for (let index = 0; index < 1000; index++)
							yield Buffer.alloc(65536);
					})(),
				),
				collect,
				process.execPath,
			),
		).rejects.toThrow("MMDB worker failed (7): late diagnostic");
	});
	it("retains fatal signal diagnostics when the input pipe breaks", async () => {
		await expect(
			worker(
				[
					"-e",
					"process.stderr.write('fatal worker', () => process.kill(process.pid, 'SIGKILL'))",
				],
				Readable.from(
					(function* () {
						for (let index = 0; index < 1000; index++)
							yield Buffer.alloc(65536);
					})(),
				),
				collect,
				process.execPath,
			),
		).rejects.toThrow("MMDB worker failed (SIGKILL): fatal worker");
	});
	it("preserves a late consumer failure after a successful worker exit", async () => {
		const spawn = subprocess.spawn;
		let closed: Promise<void>;
		vi.spyOn(subprocess, "spawn").mockImplementation((...args) => {
			const child = spawn(...args);
			closed = new Promise((resolve) => child.once("close", () => resolve()));
			return child;
		});
		await expect(
			worker(
				["-e", "process.stdout.write('complete')"],
				Readable.from([]),
				async (stream) => {
					await collect(stream);
					await closed;
					throw new Error("late consumer failure");
				},
				process.execPath,
			),
		).rejects.toThrow("late consumer failure");
	});
	it("propagates termination signals and spawn failures", async () => {
		await expect(
			worker(
				["-e", "process.kill(process.pid, 'SIGTERM')"],
				Readable.from([]),
				collect,
				process.execPath,
			),
		).rejects.toThrow("SIGTERM");
		await expect(
			worker([], Readable.from([]), collect, "/missing-geoip-exporter"),
		).rejects.toThrow();
	});
	it("reaps a waiting child when input or the consumer fails", async () => {
		const input = new Readable({
			read() {
				this.destroy(new Error("source failure"));
			},
		});
		await expect(
			worker(
				["-e", "setInterval(()=>{},1000)"],
				input,
				collect,
				process.execPath,
			),
		).rejects.toThrow("source failure");
		await expect(
			worker(
				["-e", "setInterval(()=>{},1000)"],
				Readable.from([]),
				() => {
					throw new Error("sink failure");
				},
				process.execPath,
			),
		).rejects.toThrow("sink failure");
	});
	it("decodes fragmented UTF-8 JSON lines and rejects malformed or truncated output", async () => {
		const bytes = Buffer.from('{"city":"Montréal"}\n{}\n');
		expect(
			await Array.fromAsync(
				jsonLines(
					Readable.from([...bytes].map((value) => Buffer.from([value]))),
				),
			),
		).toEqual([{ city: "Montréal" }, {}]);
		expect(await Array.fromAsync(jsonLines(Readable.from([])))).toEqual([]);
		expect(
			await Array.fromAsync(
				jsonLines(Readable.from([' {"city":"Paris"} \r\n'])),
			),
		).toEqual([{ city: "Paris" }]);
		await expect(
			Array.fromAsync(jsonLines(Readable.from(["\n"]))),
		).rejects.toThrow();
		await expect(
			Array.fromAsync(jsonLines(Readable.from(['{"incomplete":']))),
		).rejects.toThrow("Truncated");
		await expect(
			Array.fromAsync(jsonLines(Readable.from(["invalid\n"]))),
		).rejects.toThrow();
	});
});
