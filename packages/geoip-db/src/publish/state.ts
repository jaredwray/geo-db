import {
	count,
	identifier,
	latestReleaseSchema,
	sha256,
	text,
	timestamp,
} from "@geo-db/contracts";
import { z } from "zod";
import { assertEqual } from "./bundle.js";
import { encode, type RecordStore, readRecord, writeExact } from "./records.js";

export const intentSchema = z.strictObject({
	owner: identifier,
	manifest: z.string().min(1),
	base: z
		.strictObject({ value: latestReleaseSchema, etag: z.string().min(1) })
		.nullable(),
	pointer: latestReleaseSchema,
	maxAssessmentAgeMs: count.positive().max(86400000),
});
const common = {
	schemaVersion: z.literal("1"),
	bindingSha256: sha256,
	// Historical receipt; actionable only while the request remains active.
	readyBuild: z
		.strictObject({ attemptId: identifier, handoffSha256: sha256 })
		.optional(),
};
export const stateSchema = z.discriminatedUnion("state", [
	z.strictObject({ ...common, state: z.literal("active") }),
	z.strictObject({
		...common,
		state: z.literal("cancelled"),
		reason: text,
		cancelledAt: timestamp,
	}),
	z.strictObject({
		...common,
		state: z.literal("publishing"),
		intent: intentSchema,
	}),
	z.strictObject({
		...common,
		state: z.literal("finished"),
		intent: intentSchema,
		outcome: z.enum(["published", "archived"]),
	}),
]);
export type PublicationIntent = z.infer<typeof intentSchema>;
export type PublicationState = z.infer<typeof stateSchema>;

export async function readState(
	store: RecordStore,
	key: string,
	bindingSha256: string,
) {
	const object = await readRecord(store, key);
	if (object === null) throw new Error("Publication request is not registered");
	const value = stateSchema.parse(JSON.parse(object.text));
	assertEqual(
		value.bindingSha256,
		sha256.parse(bindingSha256),
		"publication request",
	);
	return { value, etag: object.etag };
}

export async function registerState(
	store: RecordStore,
	key: string,
	bindingSha256: string,
) {
	const existing = await readRecord(store, key);
	if (existing === null) {
		await writeExact(
			store,
			key,
			encode(
				stateSchema.parse({
					schemaVersion: "1",
					state: "active",
					bindingSha256,
				}),
			),
			"absent",
		);
	}
	return readState(store, key, bindingSha256);
}

export const requestStateKey = (releaseId: string) =>
	`runs/${identifier.parse(releaseId)}/publication.json`;

export async function cancelPublication(
	store: RecordStore,
	releaseId: string,
	bindingSha256: string,
	reason: string,
) {
	const key = requestStateKey(releaseId);
	const state = await readState(store, key, bindingSha256);
	if (state.value.state === "cancelled") return state.value;
	if (state.value.state !== "active")
		throw new Error(
			"Publication ownership is already acquired; cancellation cannot revoke it",
		);
	const value = stateSchema.parse({
		...state.value,
		state: "cancelled",
		reason,
		cancelledAt: new Date().toISOString(),
	});
	await writeExact(store, key, encode(value), { etag: state.etag });
	return value;
}
