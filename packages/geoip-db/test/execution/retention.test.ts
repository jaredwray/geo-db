import { expect, it } from "vitest";
import manifestFixture from "../../../contracts/fixtures/release-manifest-v2.json";
import {
	auditRetention,
	type InventoryObject,
} from "../../src/execution/retention.js";
import { encode, hash } from "../../src/publish/records.js";
import { fixture } from "./fixture.js";

const now = new Date("2026-09-21T00:00:00Z");
const item = (key: string, age = 40): InventoryObject => ({
	key,
	bytes: 1,
	modifiedAt: new Date(now.getTime() - age * 86400000).toISOString(),
});
it("protects retained releases, sources, metadata and unknown/active requests; only reports old terminal debris", async () => {
	const env = fixture(),
		manifest = structuredClone(manifestFixture),
		id = manifest.releaseId;
	env.api.set(`releases/${id}/manifest.json`, encode(manifest));
	for (const name of [id, "failed", "active"])
		env.control.set(
			`runs/${name}/publication.json`,
			encode(
				name === "active"
					? {
							schemaVersion: "1",
							state: "active",
							bindingSha256: "a".repeat(64),
						}
					: {
							schemaVersion: "1",
							state: "cancelled",
							bindingSha256: "a".repeat(64),
							reason: "test",
							cancelledAt: "2026-08-01T00:00:00Z",
						},
			),
		);
	const inventory = {
		private: [
			item(`runs/${id}/builds/one/file`),
			item("sources/shared.gz"),
			item("runs/unknown/builds/one/file"),
			item("runs/active/builds/one/file"),
			item("runs/failed/inputs/policy.json"),
			item("runs/failed/builds/old/file"),
			item("runs/failed/builds/new/file", 1),
		],
		public: [
			item(`releases/${id}/manifest.json`),
			item(manifest.artifacts.cityMmdb.objectKey),
			item(`releases/${id}/details.json`),
			item(`releases/${id}/notices.txt`),
			item(`releases/${id}/new.bin`, 1),
			item(`releases/${id}/orphan.bin`),
		],
	};
	const report = await auditRetention(env, inventory, now);
	expect(report.deletedObjects).toBe(0);
	expect(report.candidates.map((row) => row.key)).toEqual([
		"runs/failed/builds/old/file",
		`releases/${id}/orphan.bin`,
	]);
	expect(report.inventoryBytes).toEqual({ private: 7, public: 6 });
	expect(env.api.objects.has(`releases/${id}/manifest.json`)).toBe(true);
});
it.each(["missing", "identity"])(
	"rejects %s manifest during inventory",
	async (reason) => {
		const env = fixture();
		if (reason === "identity")
			env.api.set("releases/other/manifest.json", encode(manifestFixture));
		await expect(
			auditRetention(
				env,
				{ private: [], public: [item("releases/other/manifest.json")] },
				now,
			),
		).rejects.toThrow();
	},
);

it.each([
	"build",
	"replay",
	"publish",
	"missing-request",
	"missing-receipt",
	"missing-outcome",
	"failed-outcome",
	"request-digest",
	"request-identity",
	"outcome-release",
	"outcome-request",
	"outcome-attempt",
])(
	"retention verifies %s private completion and retains its proof",
	async (kind) => {
		const env = fixture();
		const request = structuredClone(env.execution.request);
		request.mode =
			kind === "publish" ? "publish" : kind === "replay" ? "replay" : "build";
		request.replayReleaseId = kind === "replay" ? "original" : null;
		const id = request.releaseId;
		if (kind === "request-identity") request.releaseId = "other";
		const body = encode(request);
		const binding = hash(body);
		if (kind !== "missing-request")
			env.control.set(`runs/${id}/request.json`, body);
		env.control.set(
			`runs/${id}/publication.json`,
			encode({
				schemaVersion: "1",
				state: "active",
				bindingSha256: kind === "request-digest" ? "0".repeat(64) : binding,
				...(kind === "missing-receipt"
					? {}
					: {
							readyBuild: {
								attemptId: "attempt",
								handoffSha256: "f".repeat(64),
							},
						}),
			}),
		);
		const proof = `runs/${id}/builds/attempt/outcome.json`;
		if (kind !== "missing-outcome")
			env.control.set(
				proof,
				encode({
					releaseId: kind === "outcome-release" ? "wrong" : id,
					requestSha256: kind === "outcome-request" ? "0".repeat(64) : binding,
					attemptId: kind === "outcome-attempt" ? "wrong" : "attempt",
					status: kind === "failed-outcome" ? "failed" : "ready",
				}),
			);
		const files = [
			`runs/${id}/builds/attempt/files/data`,
			`runs/${id}/executions/build/attempt/outcome.json`,
		];
		const inventory = {
			private: [
				...files,
				proof,
				`runs/${id}/request.json`,
				`runs/${id}/inputs/policy.json`,
			].map((key) => item(key)),
			public: [],
		};
		const originalObjects = new Map(env.control.objects);
		const report = auditRetention(env, inventory, now);
		if (kind.startsWith("request-") || kind.startsWith("outcome-")) {
			await expect(report).rejects.toThrow();
		} else {
			expect((await report).candidates.map((row) => row.key)).toEqual(
				kind === "build" || kind === "replay" ? files : [],
			);
		}
		expect(env.control.objects).toEqual(originalObjects);
	},
);
