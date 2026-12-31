import { randomUUID } from "node:crypto";
import { createReadStream, existsSync, readFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import {
	benchmarkSchema,
	createReleaseId,
	releaseRequestSchema,
	releaseValidationPolicySchema,
} from "@geo-db/contracts";
import { writeHashedStream } from "../hashed-stream.js";
import { assertEqual, downloadObject } from "../publish/bundle.js";
import { HttpReleaseReader } from "../publish/http.js";
import {
	encode,
	hash,
	readLatest,
	readRecord,
	writeExact,
} from "../publish/records.js";
import { registerState, requestStateKey } from "../publish/state.js";
import type { ObjectStore } from "../release/objects.js";
import { sqliteSchemaVersion } from "../release/schema.js";
import { releaseSourcesFor, sourceArchiveSchema } from "../sources/archive.js";
import { digestJson } from "../validate/release/sources.js";
import { prepareBenchmark } from "./benchmark.js";
import { weeklySlot } from "./monitor.js";
import {
	type Execution,
	type ExecutionTicket,
	executionKey,
	executionSchema,
	invocationSchema,
	runtimeSchema,
	settingsSchema,
} from "./schema.js";

const configurationDirectory = resolve(import.meta.dirname, "../../config");

/** Use a committed file when its name agrees with the key. Else use the bucket. */
async function copyConfiguration(
	store: ObjectStore,
	pin: Execution["policy"],
	path: string,
) {
	const committed = join(configurationDirectory, basename(pin.key));
	if (!existsSync(committed))
		return downloadObject(store, pin.key, path, pin, pin.bytes);
	assertEqual(
		await writeHashedStream(createReadStream(committed), path),
		{ sha256: pin.sha256, bytes: pin.bytes },
		`committed ${basename(pin.key)}`,
	);
}

export async function admitExecution(
	stores: { control: ObjectStore; api: ObjectStore },
	input: { settings: unknown; invocation: unknown; runtime: unknown },
	directory: string,
	diagnostic: (message: string) => void,
): Promise<ExecutionTicket> {
	const settings = settingsSchema.parse(input.settings);
	new HttpReleaseReader(settings.storage.origin);
	const invocation = invocationSchema.parse(input.invocation);
	const runtime = runtimeSchema.parse(input.runtime);
	if (invocation.mode === "publish" && !settings.publicationEnabled)
		throw new Error("Publication is not enabled for this environment");
	const releaseId = createReleaseId(invocation.order);
	const ticketFor = async (execution: Execution, body: string) => {
		const ticket = {
			releaseId,
			requestSha256: hash(encode(execution.request)),
			executionSha256: hash(body),
		};
		if (invocation.trigger === "schedule") {
			const slot = weeklySlot(new Date(invocation.order.createdAt))
				.toISOString()
				.slice(0, 10);
			await writeExact(
				stores.control,
				`schedules/${settings.environment}/${slot}/${releaseId}.json`,
				encode(ticket),
				"absent",
			);
		}
		return ticket;
	};
	const key = executionKey(releaseId);
	const existing = await readRecord(stores.control, key);
	if (existing !== null) {
		const frozen = executionSchema.parse(JSON.parse(existing.text));
		assertEqual(
			[
				frozen.settings,
				frozen.request.order,
				frozen.request.mode,
				frozen.request.replayReleaseId,
				frozen.trigger,
			],
			[
				settings,
				invocation.order,
				invocation.mode,
				invocation.replayReleaseId,
				invocation.trigger,
			],
			"duplicate execution",
		);
		assertEqual(
			[
				frozen.request.build.commit,
				frozen.request.build.lockfileSha256,
				frozen.configuration.exporterSha256,
			],
			[runtime.commit, runtime.lockfileSha256, runtime.exporterSha256],
			"duplicate runtime",
		);
		return ticketFor(frozen, existing.text);
	}
	let measured = true;
	const pathOf = (name: string) => join(directory, `${name}.json`);
	const retain = async (
		name: "policy" | "benchmark",
		pin: { sha256: string; bytes: number },
	) => {
		const path = pathOf(name);
		if (name === "policy") {
			const policy = releaseValidationPolicySchema.parse(
				JSON.parse(readFileSync(path, "utf8")),
			);
			if (invocation.mode === "publish" && policy.review.state !== "approved")
				throw new Error("Publication requires a reviewed release policy");
			measured = policy.quality.accuracyStatus === "measured";
		} else {
			const benchmark = benchmarkSchema.parse(
				JSON.parse(readFileSync(path, "utf8")),
			);
			if (
				invocation.mode === "publish" &&
				(benchmark.kind !== "independent" ||
					benchmark.observations.length > 0 !== measured)
			)
				throw new Error(
					"Publication requires independent benchmark observations, or none if the policy does not measure accuracy",
				);
		}
		const objectKey = `runs/${releaseId}/inputs/${name}.${pin.sha256}.${randomUUID()}.json`;
		await stores.control.upload(objectKey, path);
		await downloadObject(
			stores.control,
			objectKey,
			join(directory, `${name}-verified.json`),
			pin,
			pin.bytes,
		);
		return { key: objectKey, sha256: pin.sha256, bytes: pin.bytes };
	};
	await copyConfiguration(stores.control, settings.policy, pathOf("policy"));
	const policy = await retain("policy", settings.policy);
	let benchmark: Execution["benchmark"];
	if ("source" in settings.benchmark) {
		const prepared = await prepareBenchmark(
			stores.control,
			settings.benchmark,
			{ releaseId, directory, path: pathOf("benchmark") },
			diagnostic,
		);
		benchmark = await retain("benchmark", prepared.pin);
		await prepared.saveAsLatest?.(benchmark);
	} else {
		await copyConfiguration(
			stores.control,
			settings.benchmark,
			pathOf("benchmark"),
		);
		benchmark = await retain("benchmark", settings.benchmark);
	}
	let replayArchive: Execution["replayArchive"] = null;
	let sourceDefinitionSha256 = digestJson(
		releaseSourcesFor(invocation.order.createdAt),
	);
	if (invocation.replayReleaseId !== null) {
		const archiveKey = `runs/${invocation.replayReleaseId}/sources.json`;
		const record = await readRecord(stores.control, archiveKey);
		if (record === null) throw new Error("Replay source archive is missing");
		const archive = sourceArchiveSchema.parse(JSON.parse(record.text));
		assertEqual(
			archive.releaseId,
			invocation.replayReleaseId,
			"replay archive",
		);
		sourceDefinitionSha256 = archive.definitionSha256;
		replayArchive = {
			key: archiveKey,
			sha256: hash(record.text),
			bytes: Buffer.byteLength(record.text),
		};
	}
	const configuration = {
		schemaVersion: "1" as const,
		sourceDefinitionSha256,
		benchmarkSha256: benchmark.sha256,
		validationPolicySha256: policy.sha256,
		exporterSha256: runtime.exporterSha256,
	};
	const request = releaseRequestSchema.parse({
		schemaVersion: "2",
		releaseId,
		order: invocation.order,
		build: {
			commit: runtime.commit,
			lockfileSha256: runtime.lockfileSha256,
			configSha256: hash(encode(configuration)),
			sqliteSchemaVersion,
			mmdbSchemaVersion: "1",
			exporterVersion: "1",
		},
		mode: invocation.mode,
		environment: settings.environment,
		replayReleaseId: invocation.replayReleaseId,
	});
	const current = await readLatest(stores.api);
	const execution = executionSchema.parse({
		schemaVersion: "1",
		trigger: invocation.trigger,
		request,
		configuration,
		settings,
		policy,
		benchmark,
		replayArchive,
		baseline:
			current === null
				? null
				: {
						releaseId: current.value.releaseId,
						manifestSha256: current.value.manifestSha256,
					},
	});
	const requestBody = encode(request),
		body = encode(execution);
	const requestSha256 = hash(requestBody);
	await writeExact(
		stores.control,
		`runs/${releaseId}/request.json`,
		requestBody,
		"absent",
	);
	await registerState(
		stores.control,
		requestStateKey(releaseId),
		requestSha256,
	);
	await writeExact(stores.control, key, body, "absent");
	return ticketFor(execution, body);
}
