import { assertEqual } from "../publish/bundle.js";
import { readRecord } from "../publish/records.js";
import { readState, requestStateKey } from "../publish/state.js";
import type { ObjectStore } from "../release/objects.js";
import { readExecution } from "./inputs.js";
import { ticketSchema } from "./schema.js";

/** This record shows that a private build is complete. It does not permit a publication. */
export const privateCompletionKey = (releaseId: string) =>
	`runs/${releaseId}/private-build-completed.json`;

/** A readiness receipt alone does not prove that its build finished durably. */
export async function readyBuildCompleted(
	store: ObjectStore,
	releaseId: string,
	requestSha256: string,
	attemptId: string,
) {
	const outcome = await readRecord(
		store,
		`runs/${releaseId}/builds/${attemptId}/outcome.json`,
	);
	if (outcome === null) return false;
	const value = JSON.parse(outcome.text);
	assertEqual(
		[value.releaseId, value.requestSha256, value.attemptId],
		[releaseId, requestSha256, attemptId],
		"completed build outcome",
	);
	return value.status === "ready";
}

/** Detect a lost executor even when admission succeeded and no failure reporter ran. */
export async function scheduledCompletion(
	store: ObjectStore,
	key: string,
	now: Date,
) {
	const raw = await readRecord(store, key);
	if (raw === null) throw new Error("Scheduled request disappeared");
	const ticket = ticketSchema.parse(JSON.parse(raw.text));
	const execution = await readExecution(store, ticket);
	const state = await readState(
		store,
		requestStateKey(ticket.releaseId),
		ticket.requestSha256,
	);
	let completed = state.value.state === "finished";
	if (
		execution.request.mode !== "publish" &&
		state.value.state === "active" &&
		state.value.readyBuild !== undefined
	) {
		completed = await readyBuildCompleted(
			store,
			ticket.releaseId,
			ticket.requestSha256,
			state.value.readyBuild.attemptId,
		);
	}
	if (!completed && execution.request.mode !== "publish") {
		const record = await readRecord(
			store,
			privateCompletionKey(ticket.releaseId),
		);
		if (record !== null) {
			assertEqual(JSON.parse(record.text), ticket, "completed private build");
			completed = true;
		}
	}
	const stages = execution.request.mode === "publish" ? 2 : 1;
	// Six hours of queue grace plus the hard limits for builder and optional publisher.
	const deadline =
		Date.parse(execution.request.order.createdAt) +
		6 * 3600000 +
		stages * execution.settings.resources.timeoutSeconds * 1000;
	return {
		releaseId: ticket.releaseId,
		state: state.value.state,
		completed,
		overdue: !completed && now.getTime() > deadline,
	};
}
