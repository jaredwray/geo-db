import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { count, identifier, sha256 } from "@geo-db/contracts";
import { z } from "zod";
import { assertEqual, downloadObject } from "../publish/bundle.js";
import { publicationOptionsSchema } from "../publish/prepare.js";
import { hash, readRecord } from "../publish/records.js";
import { readState, requestStateKey } from "../publish/state.js";
import type { ObjectStore } from "../release/objects.js";
import type { Execution, ExecutionTicket } from "./schema.js";

const fileSchema = z.strictObject({
	objectKey: z.string(),
	sha256,
	bytes: count.positive(),
	etag: z.string().min(1),
});
const handoffSchema = z.object({
	schemaVersion: z.literal("1"),
	releaseId: identifier,
	requestSha256: sha256,
	files: z.record(z.string(), fileSchema),
});

/** Restore only the allowlisted publisher files after verifying current readiness. */
export async function restoreHandoff(
	store: ObjectStore,
	ticket: ExecutionTicket,
	execution: Execution,
	directory: string,
) {
	assertEqual(execution.request.mode, "publish", "publish execution mode");
	assertEqual(
		execution.settings.publicationEnabled,
		true,
		"publication enabled",
	);
	const state = await readState(
		store,
		requestStateKey(ticket.releaseId),
		ticket.requestSha256,
	);
	if (state.value.state !== "active" || state.value.readyBuild === undefined)
		throw new Error("Build is not currently ready for publication");
	const receipt = state.value.readyBuild;
	const prefix = `runs/${ticket.releaseId}/builds/${receipt.attemptId}`;
	const raw = await readRecord(store, `${prefix}/handoff.json`);
	if (raw === null) throw new Error("Build handoff is missing");
	assertEqual(hash(raw.text), receipt.handoffSha256, "build handoff digest");
	const handoff = handoffSchema.parse(JSON.parse(raw.text));
	assertEqual(
		[handoff.releaseId, handoff.requestSha256],
		[ticket.releaseId, ticket.requestSha256],
		"handoff request",
	);
	const outcome = await readRecord(store, `${prefix}/outcome.json`);
	if (outcome === null) throw new Error("Durable build outcome is missing");
	const completed = z
		.object({
			schemaVersion: z.literal("1"),
			kind: z.literal("release-build-outcome"),
			status: z.literal("ready"),
			releaseId: identifier,
			attemptId: identifier,
			requestSha256: sha256,
			files: z.record(z.string(), fileSchema),
		})
		.parse(JSON.parse(outcome.text));
	assertEqual(
		[
			completed.releaseId,
			completed.attemptId,
			completed.requestSha256,
			completed.files,
		],
		[ticket.releaseId, receipt.attemptId, ticket.requestSha256, handoff.files],
		"durable build outcome",
	);
	mkdirSync(directory, { mode: 0o700 });
	const restore = async (name: string, maximum: number) => {
		const file = fileSchema.parse(handoff.files[name]);
		assertEqual(
			file.objectKey,
			`${prefix}/files/${name}.${file.sha256}`,
			"private handoff key",
		);
		const path = join(directory, name);
		await downloadObject(store, file.objectKey, path, file, maximum);
		return { path, sha256: file.sha256, bytes: file.bytes };
	};
	const { limits } = execution.settings;
	const request = await restore("request.json", limits.metadataBytes);
	assertEqual(request.sha256, ticket.requestSha256, "restored request");
	const report = await restore("validation.json", limits.metadataBytes);
	const details = await restore(
		"validation-details.json",
		limits.metadataBytes,
	);
	const sources = await restore("sources.json", limits.metadataBytes);
	const notices = await restore("notices.txt", limits.metadataBytes);
	const artifacts = {
		cityMmdb: await restore("cityMmdb", limits.artifactBytes),
		asnMmdb: await restore("asnMmdb", limits.artifactBytes),
		sqliteGzip: await restore("sqliteGzip", limits.artifactBytes),
	};
	const current = await readState(
		store,
		requestStateKey(ticket.releaseId),
		ticket.requestSha256,
	);
	assertEqual(
		[current.value.state, current.value.readyBuild],
		["active", receipt],
		"current build readiness",
	);
	const scratchDirectory = join(directory, "scratch");
	mkdirSync(scratchDirectory, { mode: 0o700 });
	return publicationOptionsSchema.parse({
		request,
		report,
		details,
		sources,
		notices,
		artifacts,
		origin: execution.settings.storage.origin,
		scratchDirectory,
		limits,
		maxAssessmentAgeMs: execution.settings.maxAssessmentAgeMs,
	});
}
