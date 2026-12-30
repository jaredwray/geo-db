import { spawn } from "node:child_process";
import { resolve } from "node:path";
import type { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { errorMessage } from "../errors.js";

export const exporterPath = resolve(
	import.meta.dirname,
	"../../dist/geoip-exporter",
);

// Without a soft limit, Go lets the heap grow far more than the live data needs.
const goMemoryLimit = "2GiB";

/** Drain all pipes concurrently, keep diagnostics bounded, and reap the child on every failure. */
export async function worker<T>(
	args: string[],
	input: Readable,
	consume: (output: Readable) => Promise<T>,
	executable = exporterPath,
): Promise<T> {
	const child = spawn(executable, args, {
		stdio: ["pipe", "pipe", "pipe"],
		env: { GOMEMLIMIT: goMemoryLimit, ...process.env },
	});
	let diagnostic = "";
	child.stderr.setEncoding("utf8");
	const diagnostics = pipeline(child.stderr, async (stream) => {
		for await (const chunk of stream)
			diagnostic = `${diagnostic}${chunk}`.slice(-8192);
	});
	const completion = new Promise<void>((resolve, reject) => {
		child.once("error", reject);
		child.once("close", (code, signal) => {
			if (code === 0) resolve();
			else
				reject(
					new Error(
						`MMDB worker failed (${code ?? signal}): ${diagnostic.trim()}`,
					),
				);
		});
	});
	const tasks = [
		pipeline(input, child.stdin),
		Promise.resolve().then(() => consume(child.stdout)),
		completion,
		diagnostics,
	] as const;
	try {
		const [, result] = await Promise.all(tasks);
		return result;
	} catch (error) {
		// A worker that closes stdin may still be flushing its failure diagnostic.
		// Give it a bounded grace period before terminating a stuck child.
		const termination = setTimeout(() => child.kill(), 250);
		try {
			const [, , completed] = await Promise.allSettled(tasks);
			if (completed.status === "rejected" && completed.reason !== error)
				throw new AggregateError(
					[error, completed.reason],
					`${errorMessage(error)}; ${errorMessage(completed.reason)}`,
				);
			throw error;
		} finally {
			clearTimeout(termination);
		}
	}
}

export async function* jsonLines(stream: Readable): AsyncGenerator<unknown> {
	stream.setEncoding("utf8");
	let pending = "";
	for await (const chunk of stream) {
		const lines = `${pending}${chunk}`.split("\n");
		pending = lines.pop() as string;
		for (const line of lines) yield JSON.parse(line);
	}
	if (pending) throw new Error("Truncated MMDB inspection output");
}
