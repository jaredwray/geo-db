import {
	r2ReleaseManifestSchema,
	releaseRequestSchema,
} from "@geo-db/contracts";
import { assertEqual } from "../publish/bundle.js";
import { hash, readRecord } from "../publish/records.js";
import { stateSchema } from "../publish/state.js";
import type { ObjectStore } from "../release/objects.js";
import { readyBuildCompleted } from "./completion.js";

export interface InventoryObject {
	key: string;
	bytes: number;
	modifiedAt: string;
}

/** Report only. Unknown/active requests and every retained release remain protected. */
export async function auditRetention(
	stores: { control: ObjectStore; api: ObjectStore },
	inventory: { private: InventoryObject[]; public: InventoryObject[] },
	now: Date,
) {
	const referenced = new Set<string>();
	const published = new Set<string>();
	for (const object of inventory.public) {
		if (!/^releases\/[^/]+\/manifest\.json$/.test(object.key)) continue;
		const raw = await readRecord(stores.api, object.key);
		if (raw === null) throw new Error("Manifest disappeared during inventory");
		const manifest = r2ReleaseManifestSchema.parse(JSON.parse(raw.text));
		if (object.key !== `releases/${manifest.releaseId}/manifest.json`)
			throw new Error("Inventory manifest identity mismatch");
		published.add(manifest.releaseId);
		for (const artifact of [
			...Object.values(manifest.artifacts),
			manifest.sourceManifest,
			manifest.notices,
			manifest.verification.artifact,
		])
			referenced.add(artifact.objectKey);
		// Detailed evidence is digest-bound inside the report. Keep every immutable
		// metadata object, rather than risk collecting an indirectly referenced one.
	}
	const inactive = new Set<string>();
	const completionEvidence = new Set<string>();
	const ids = new Set(
		[...inventory.private, ...inventory.public].flatMap((object) => {
			const match = /^(?:runs|releases)\/([^/]+)\//.exec(object.key);
			return match ? [match[1]] : [];
		}),
	);
	for (const id of ids) {
		const raw = await readRecord(stores.control, `runs/${id}/publication.json`);
		if (raw === null) continue;
		const state = stateSchema.parse(JSON.parse(raw.text));
		if (state.state === "cancelled" || state.state === "finished")
			inactive.add(id);
		else if (state.state === "active" && state.readyBuild !== undefined) {
			const rawRequest = await readRecord(
				stores.control,
				`runs/${id}/request.json`,
			);
			if (rawRequest === null) continue;
			assertEqual(
				hash(rawRequest.text),
				state.bindingSha256,
				"retention request digest",
			);
			const request = releaseRequestSchema.parse(JSON.parse(rawRequest.text));
			assertEqual(request.releaseId, id, "retention request identity");
			if (
				request.mode !== "publish" &&
				(await readyBuildCompleted(
					stores.control,
					id,
					state.bindingSha256,
					state.readyBuild.attemptId,
				))
			) {
				inactive.add(id);
				// Keep the proof used by subsequent inventories and health checks.
				completionEvidence.add(
					`runs/${id}/builds/${state.readyBuild.attemptId}/outcome.json`,
				);
			}
		}
	}
	const candidates: {
		bucket: "private" | "public";
		key: string;
		bytes: number;
		reason: string;
	}[] = [];
	for (const bucket of ["private", "public"] as const) {
		for (const object of inventory[bucket]) {
			const match = /^(?:runs|releases)\/([^/]+)\//.exec(object.key);
			if (!match || !inactive.has(match[1])) continue;
			const age = now.getTime() - Date.parse(object.modifiedAt);
			if (bucket === "private") {
				if (
					!published.has(match[1]) &&
					!completionEvidence.has(object.key) &&
					/^runs\/[^/]+\/(?:builds|executions)\//.test(object.key) &&
					age > 30 * 86400000
				)
					candidates.push({
						bucket,
						key: object.key,
						bytes: object.bytes,
						reason: "terminal unpublished attempt older than 30 days",
					});
			} else if (
				!referenced.has(object.key) &&
				!object.key.endsWith(".json") &&
				!object.key.endsWith(".txt") &&
				age > 7 * 86400000
			) {
				candidates.push({
					bucket,
					key: object.key,
					bytes: object.bytes,
					reason:
						"unreferenced data upload older than 7 days on a terminal request",
				});
			}
		}
	}
	return {
		schemaVersion: "1",
		checkedAt: now.toISOString(),
		mode: "report-only",
		deletedObjects: 0,
		candidates,
		inventoryBytes: {
			private: inventory.private.reduce((sum, item) => sum + item.bytes, 0),
			public: inventory.public.reduce((sum, item) => sum + item.bytes, 0),
		},
	};
}
