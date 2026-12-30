import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { exporterPath } from "../export/worker.js";
import { assertEqual, downloadObject } from "../publish/bundle.js";
import { encode, hash, readRecord } from "../publish/records.js";
import type { ObjectStore } from "../release/objects.js";
import { snapshotFile } from "../sources/snapshot.js";
import {
	type ExecutionTicket,
	executionKey,
	executionSchema,
	runtimeSchema,
	ticketSchema,
} from "./schema.js";

export async function readExecution(store: ObjectStore, input: unknown) {
	const ticket = ticketSchema.parse(input);
	const record = await readRecord(store, executionKey(ticket.releaseId));
	if (record === null) throw new Error("Execution request is missing");
	assertEqual(hash(record.text), ticket.executionSha256, "execution digest");
	const execution = executionSchema.parse(JSON.parse(record.text));
	assertEqual(
		execution.request.releaseId,
		ticket.releaseId,
		"execution release",
	);
	assertEqual(
		hash(encode(execution.request)),
		ticket.requestSha256,
		"execution request",
	);
	return execution;
}

/** Each job uses its own checkout. The identity proves that all jobs use the same code. */
export async function readRuntime(root: string) {
	const git = (...args: string[]) =>
		execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
	assertEqual(
		git("status", "--porcelain", "--untracked-files=no"),
		"",
		"clean checkout",
	);
	return runtimeSchema.parse({
		commit: git("rev-parse", "HEAD"),
		lockfileSha256: (await snapshotFile(join(root, "pnpm-lock.yaml"))).sha256,
		exporterSha256: (await snapshotFile(exporterPath)).sha256,
	});
}

export async function restoreInputs(
	store: ObjectStore,
	ticket: ExecutionTicket,
	directory: string,
) {
	const execution = await readExecution(store, ticket);
	mkdirSync(directory, { mode: 0o700 });
	const local = async (name: string, value: unknown) => {
		const path = join(directory, `${name}.json`);
		const body = encode(value);
		writeFileSync(path, body, { flag: "wx" });
		return { path, sha256: hash(body), bytes: Buffer.byteLength(body) };
	};
	const remote = async (name: string, pin: typeof execution.policy) => {
		const path = join(directory, `${name}.json`);
		await downloadObject(store, pin.key, path, pin, pin.bytes);
		return { path, sha256: pin.sha256, bytes: pin.bytes };
	};
	return {
		execution,
		build: {
			request: await local("request", execution.request),
			configuration: await local("configuration", execution.configuration),
			policy: await remote("policy", execution.policy),
			benchmark: await remote("benchmark", execution.benchmark),
			replayArchive:
				execution.replayArchive === null
					? null
					: await remote("replay-archive", execution.replayArchive),
			baseline: execution.baseline,
			origin: execution.settings.storage.origin,
			outputDirectory: join(directory, "build"),
			limits: execution.settings.limits,
			intake: execution.settings.intake,
			budgets: execution.settings.budgets,
			maxAssessmentAgeMs: execution.settings.maxAssessmentAgeMs,
		},
	};
}
