import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import {
	compareReleaseOrder,
	identifier,
	latestReleaseSchema,
	r2ReleaseManifestSchema,
	releaseRequestSchema,
	text,
} from "@geo-db/contracts";
import type { z } from "zod";
import {
	assertEqual,
	type DownloadLimits,
	downloadObject,
	type ReleaseReader,
	readReleaseBundle,
	releasePinSchema,
} from "./bundle.js";
import type { ReleaseUploader } from "./multipart.js";
import { preparePublication, publicationOptionsSchema } from "./prepare.js";
import {
	encode,
	hash,
	type RecordStore,
	readLatest,
	readRecord,
	samePointer,
	writeExact,
} from "./records.js";
import { updateReleaseIndex } from "./release-index.js";
import {
	type PublicationIntent,
	readState,
	registerState,
	requestStateKey,
	stateSchema,
} from "./state.js";
import { verifyRemote } from "./verification.js";

export interface PublicationStores {
	control: RecordStore;
	api: RecordStore;
	publicReader: ReleaseReader;
}
export interface VerificationOptions {
	scratchDirectory: string;
	limits: DownloadLimits;
}

export async function registerRequest(control: RecordStore, body: string) {
	const request = releaseRequestSchema.parse(JSON.parse(body));
	assertEqual(request.mode, "publish", "publication request mode");
	const binding = hash(body);
	await writeExact(
		control,
		`runs/${request.releaseId}/request.json`,
		body,
		"absent",
	);
	return registerState(control, requestStateKey(request.releaseId), binding);
}

function recent(assessedAt: string, maximum: number) {
	const age = Date.now() - Date.parse(assessedAt);
	return age >= 0 && age <= maximum;
}

/** A frozen intent is never taken over or rebound to a new latest ETag. */
async function finalize(
	stores: PublicationStores,
	key: string,
	state: Awaited<ReturnType<typeof readState>>,
	intent: PublicationIntent,
	assessedAt: string,
	directory: string,
	limits: DownloadLimits,
) {
	const { api, control, publicReader } = stores;
	const manifest = r2ReleaseManifestSchema.parse(JSON.parse(intent.manifest));
	assertEqual(
		hash(intent.manifest),
		intent.pointer.manifestSha256,
		"intent manifest digest",
	);
	assertEqual(
		[manifest.releaseId, manifest.order],
		[intent.pointer.releaseId, intent.pointer.order],
		"intent release",
	);
	assertEqual(
		intent.pointer.previousReleaseId,
		intent.base?.value.releaseId ?? null,
		"intent previous release",
	);
	if (intent.pointer.action === "publish")
		assertEqual(
			manifest.requestSha256,
			state.value.bindingSha256,
			"intent request",
		);
	const pointer = intent.pointer;
	// Only this exact immutable intent may be completed, even by recovery workers.
	await writeExact(api, pointer.manifestKey, intent.manifest, "absent");
	await downloadObject(
		publicReader,
		pointer.manifestKey,
		join(directory, "public-manifest.json"),
		{
			sha256: pointer.manifestSha256,
			bytes: Buffer.byteLength(intent.manifest),
		},
		limits.metadataBytes,
	);
	let current = await readLatest(api);
	let outcome: "published" | "archived" = "archived";
	if (samePointer(current?.value, pointer)) outcome = "published";
	else if (
		samePointer(current, intent.base) &&
		(pointer.action === "rollback" ||
			recent(assessedAt, intent.maxAssessmentAgeMs))
	) {
		// A stopped publisher can leave the current release out of the list.
		if (intent.base !== null) await updateReleaseIndex(api, intent.base.value);
		try {
			await api.put(
				"latest.json",
				encode(pointer),
				intent.base === null ? "absent" : { etag: intent.base.etag },
			);
			outcome = "published";
		} catch (error) {
			// The write may have committed despite a lost response. Never refresh and retry.
			current = await readLatest(api);
			if (samePointer(current?.value, pointer)) outcome = "published";
			else if (samePointer(current, intent.base)) throw error;
		}
	}
	// Before the completion record, thus a recovery also completes the list.
	if (outcome === "published") await updateReleaseIndex(api, pointer);
	const finished = stateSchema.parse({
		...state.value,
		state: "finished",
		intent,
		outcome,
	});
	try {
		await writeExact(control, key, encode(finished), { etag: state.etag });
	} catch (error) {
		const saved = await readState(control, key, state.value.bindingSha256);
		if (saved.value.state !== "finished") throw error;
		assertEqual(saved.value.intent, intent, "finished publication intent");
		return { outcome: saved.value.outcome, pointer };
	}
	return { outcome, pointer };
}

async function recoverAt(
	stores: PublicationStores,
	key: string,
	binding: string,
	directory: string,
	limits: DownloadLimits,
) {
	const state = await readState(stores.control, key, binding);
	if (state.value.state !== "publishing" && state.value.state !== "finished")
		throw new Error(
			`Publication is ${state.value.state}; there is no frozen intent to recover`,
		);
	const intent = state.value.intent;
	const verified = await verifyRemote(
		stores.api,
		stores.publicReader,
		intent.manifest,
		directory,
		limits,
		state.value.state === "publishing" && intent.pointer.action === "publish",
	);
	if (state.value.state === "finished")
		return { outcome: state.value.outcome, pointer: intent.pointer };
	return finalize(
		stores,
		key,
		state,
		intent,
		verified.report.createdAt,
		directory,
		limits,
	);
}

export async function recoverPublication(
	stores: PublicationStores,
	input: {
		kind: "publish" | "rollback";
		id: string;
		bindingSha256: string;
	} & VerificationOptions,
) {
	const key =
		input.kind === "publish"
			? requestStateKey(input.id)
			: `rollbacks/${identifier.parse(input.id)}.json`;
	const directory = mkdtempSync(join(input.scratchDirectory, ".recover-"));
	try {
		return await recoverAt(
			stores,
			key,
			input.bindingSha256,
			directory,
			input.limits,
		);
	} finally {
		rmSync(directory, { recursive: true, force: true });
	}
}

export async function publishRelease(
	stores: PublicationStores & { uploader: ReleaseUploader },
	input: unknown,
) {
	const options = publicationOptionsSchema.parse(input);
	const directory = mkdtempSync(join(options.scratchDirectory, ".publish-"));
	try {
		const prepared = await preparePublication(options, directory);
		const { manifest, verified } = prepared;
		const state = await registerRequest(
			stores.control,
			prepared.read("request"),
		);
		const key = requestStateKey(manifest.releaseId);
		if (state.value.state === "cancelled")
			throw new Error("Publication request was cancelled");
		if (state.value.state !== "active")
			return await recoverAt(
				stores,
				key,
				manifest.requestSha256,
				directory,
				options.limits,
			);
		assertEqual(
			recent(verified.report.createdAt, options.maxAssessmentAgeMs),
			true,
			"recent assessment",
		);
		const base = await readLatest(stores.api);
		if (base !== null) {
			assertEqual(
				compareReleaseOrder(manifest.order, base.value.order) > 0,
				true,
				"newer release order",
			);
			const folder = mkdtempSync(join(directory, ".baseline-"));
			const prior = await readReleaseBundle(
				stores.api,
				{
					releaseId: base.value.releaseId,
					manifestSha256: base.value.manifestSha256,
				},
				folder,
				options.limits.metadataBytes,
			);
			assertEqual(prior.manifest.order, base.value.order, "latest order");
			assertEqual(
				prepared.baselineReleaseId,
				prior.manifest.releaseId,
				"current baseline release",
			);
			for (const [name, expected] of Object.entries({
				baselineManifest: base.value.manifestSha256,
				baselineReport: prior.manifest.verification.artifact.sha256,
				baselineDetails: prior.detailsSha256,
				baselineCandidate: prior.manifest.candidateSha256,
			}))
				assertEqual(verified.details.inputs[name], expected, `current ${name}`);
			for (const id of ["published-baseline", "range-churn"]) {
				const check = verified.report.checks.find((check) => check.id === id);
				assertEqual(
					[check?.required, check?.status],
					[true, "pass"],
					`required ${id}`,
				);
			}
		} else {
			assertEqual(prepared.baselineReleaseId, null, "initial baseline release");
			for (const name of [
				"baselineManifest",
				"baselineReport",
				"baselineDetails",
				"baselineCandidate",
			])
				assertEqual(verified.details.inputs[name], null, `initial ${name}`);
			const check = verified.report.checks.find(
				(check) => check.id === "published-baseline",
			);
			assertEqual(
				[check?.required, check?.status],
				[false, "incomplete"],
				"reviewed initial release",
			);
		}
		const preview = encode(manifest);
		// Six final ETags can each contain 1024 JSON-escaped characters. Reserve
		// 64 KiB for them and the uploader's UUID keys, then 128 KiB for their
		// nested encoding plus the fixed intent/pointer/completion envelope.
		assertEqual(
			Buffer.byteLength(preview) + 64 * 1024 <= options.limits.metadataBytes,
			true,
			"publication manifest size with upload headroom",
		);
		assertEqual(
			Buffer.byteLength(
				encode({ manifest: preview, base, order: manifest.order }),
			) +
				128 * 1024 <=
				5 * 1024 * 1024,
			true,
			"publication intent size with upload headroom",
		);
		if (
			await readRecord(
				stores.api,
				`releases/${manifest.releaseId}/manifest.json`,
			)
		)
			throw new Error(
				"Manifest exists without this request's publication ownership",
			);
		for (const name of ["cityMmdb", "asnMmdb", "sqliteGzip"] as const) {
			const uploaded = await stores.uploader.upload({
				releaseId: manifest.releaseId,
				name,
				file: { ...options.artifacts[name], path: prepared.paths[name] },
			});
			manifest.artifacts[name] = {
				...manifest.artifacts[name],
				...uploaded,
				url: new URL(uploaded.objectKey, options.origin).href,
			};
		}
		for (const [name, descriptor] of [
			["report", manifest.verification.artifact],
			["sources", manifest.sourceManifest],
			["notices", manifest.notices],
		] as const)
			descriptor.etag = await writeExact(
				stores.api,
				descriptor.objectKey,
				prepared.read(name),
				"absent",
			);
		await writeExact(
			stores.api,
			prepared.detailsKey,
			prepared.read("details"),
			"absent",
		);
		const body = encode(r2ReleaseManifestSchema.parse(manifest));
		await verifyRemote(
			stores.api,
			stores.publicReader,
			body,
			directory,
			options.limits,
			true,
		);
		assertEqual(
			recent(verified.report.createdAt, options.maxAssessmentAgeMs),
			true,
			"recent assessment at ownership",
		);
		const owner = randomUUID();
		const pointer = latestReleaseSchema.parse({
			schemaVersion: "2",
			publicationId: owner,
			publishedAt: new Date().toISOString(),
			releaseId: manifest.releaseId,
			order: manifest.order,
			manifestKey: `releases/${manifest.releaseId}/manifest.json`,
			manifestSha256: hash(body),
			previousReleaseId: base?.value.releaseId ?? null,
			action: "publish",
			reason: null,
		});
		const intent: PublicationIntent = {
			owner,
			manifest: body,
			base,
			pointer,
			maxAssessmentAgeMs: options.maxAssessmentAgeMs,
		};
		const owned = stateSchema.parse({
			...state.value,
			state: "publishing",
			intent,
		});
		const etag = await writeExact(stores.control, key, encode(owned), {
			etag: state.etag,
		});
		return await finalize(
			stores,
			key,
			{ value: owned, etag },
			intent,
			verified.report.createdAt,
			directory,
			options.limits,
		);
	} finally {
		rmSync(directory, { recursive: true, force: true });
	}
}

export async function rollbackRelease(
	stores: PublicationStores,
	input: {
		operationId: string;
		target: z.infer<typeof releasePinSchema>;
		expectedPublicationId: string;
		reason: string;
	} & VerificationOptions,
) {
	const operationId = identifier.parse(input.operationId);
	const target = releasePinSchema.parse(input.target);
	const reason = text.parse(input.reason);
	const expectedPublicationId = identifier.parse(input.expectedPublicationId);
	const binding = hash(encode({ target, reason, expectedPublicationId }));
	const key = `rollbacks/${operationId}.json`;
	const directory = mkdtempSync(join(input.scratchDirectory, ".rollback-"));
	try {
		const state = await registerState(stores.control, key, binding);
		if (state.value.state !== "active")
			return await recoverAt(stores, key, binding, directory, input.limits);
		const base = await readLatest(stores.api);
		if (base === null)
			throw new Error("Cannot roll back an empty discovery pointer");
		assertEqual(
			base.value.publicationId,
			expectedPublicationId,
			"rollback current publication",
		);
		const saved = await readRecord(
			stores.api,
			`releases/${target.releaseId}/manifest.json`,
		);
		if (saved === null) throw new Error("Rollback target manifest is missing");
		assertEqual(
			hash(saved.text),
			target.manifestSha256,
			"rollback manifest pin",
		);
		const verified = await verifyRemote(
			stores.api,
			stores.publicReader,
			saved.text,
			directory,
			input.limits,
			false,
		);
		assertEqual(
			verified.manifest.releaseId,
			target.releaseId,
			"rollback release",
		);
		assertEqual(
			compareReleaseOrder(verified.manifest.order, base.value.order) < 0,
			true,
			"older rollback release",
		);
		const owner = randomUUID();
		const pointer = latestReleaseSchema.parse({
			schemaVersion: "2",
			publicationId: owner,
			publishedAt: new Date().toISOString(),
			releaseId: target.releaseId,
			order: verified.manifest.order,
			manifestKey: `releases/${target.releaseId}/manifest.json`,
			manifestSha256: target.manifestSha256,
			previousReleaseId: base.value.releaseId,
			action: "rollback",
			reason,
		});
		const intent: PublicationIntent = {
			owner,
			manifest: saved.text,
			base,
			pointer,
			maxAssessmentAgeMs: 86400000,
		};
		const owned = stateSchema.parse({
			...state.value,
			state: "publishing",
			intent,
		});
		const etag = await writeExact(stores.control, key, encode(owned), {
			etag: state.etag,
		});
		return await finalize(
			stores,
			key,
			{ value: owned, etag },
			intent,
			verified.report.createdAt,
			directory,
			input.limits,
		);
	} finally {
		rmSync(directory, { recursive: true, force: true });
	}
}
