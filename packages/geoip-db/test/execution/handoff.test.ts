import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { restoreHandoff } from "../../src/execution/handoff.js";
import { encode, hash } from "../../src/publish/records.js";
import { fixture } from "./fixture.js";

let root: string, env: ReturnType<typeof fixture>;
const attemptId = "private-attempt";
let files: Record<
	string,
	{ objectKey: string; sha256: string; bytes: number; etag: string }
>;
let prefix: string;
function seal() {
	const body = encode({
		schemaVersion: "1",
		releaseId: env.ticket.releaseId,
		requestSha256: env.ticket.requestSha256,
		files,
	});
	env.control.set(`${prefix}/handoff.json`, body);
	env.control.set(
		`runs/${env.ticket.releaseId}/publication.json`,
		encode({
			schemaVersion: "1",
			state: "active",
			bindingSha256: env.ticket.requestSha256,
			readyBuild: { attemptId, handoffSha256: hash(body) },
		}),
	);
	env.control.set(
		`${prefix}/outcome.json`,
		encode({
			schemaVersion: "1",
			kind: "release-build-outcome",
			status: "ready",
			releaseId: env.ticket.releaseId,
			attemptId,
			requestSha256: env.ticket.requestSha256,
			files,
		}),
	);
}
beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "execution-handoff-"));
	env = fixture();
	prefix = `runs/${env.ticket.releaseId}/builds/${attemptId}`;
	files = {};
	for (const name of [
		"request.json",
		"validation.json",
		"validation-details.json",
		"sources.json",
		"notices.txt",
		"cityMmdb",
		"asnMmdb",
		"sqliteGzip",
	]) {
		const body = name === "request.json" ? encode(env.execution.request) : name;
		const sha256 = hash(body),
			objectKey = `${prefix}/files/${name}.${sha256}`;
		files[name] = {
			objectKey,
			sha256,
			bytes: Buffer.byteLength(body),
			etag: env.control.set(objectKey, body),
		};
	}
	seal();
});
afterEach(() => {
	vi.restoreAllMocks();
	rmSync(root, { recursive: true, force: true });
});
const restore = () =>
	restoreHandoff(
		env.control,
		env.ticket,
		env.execution,
		join(root, "restored"),
	);
it("restores only the publisher allowlist after verifying receipt, durable outcome and all file pins", async () => {
	const input = await restore();
	expect(input.origin).toBe(env.settings.storage.origin);
	expect(readFileSync(input.artifacts.cityMmdb.path, "utf8")).toBe("cityMmdb");
	expect(input.request.sha256).toBe(env.ticket.requestSha256);
});
it.each([
	"mode",
	"disabled",
	"cancelled",
	"receipt",
	"handoff",
	"digest",
	"outcome",
	"failed",
	"files",
	"key",
	"content",
	"request",
	"limits",
	"race",
])("rejects a %s handoff", async (reason) => {
	const stateKey = `runs/${env.ticket.releaseId}/publication.json`;
	if (reason === "mode") env.execution.request.mode = "build";
	if (reason === "disabled") env.execution.settings.publicationEnabled = false;
	if (reason === "cancelled")
		env.control.set(
			stateKey,
			encode({
				schemaVersion: "1",
				state: "cancelled",
				bindingSha256: env.ticket.requestSha256,
				reason: "cancelled",
				cancelledAt: "2026-09-20T01:00:00Z",
			}),
		);
	if (reason === "receipt")
		env.control.set(
			stateKey,
			encode({
				schemaVersion: "1",
				state: "active",
				bindingSha256: env.ticket.requestSha256,
			}),
		);
	if (reason === "handoff")
		env.control.objects.delete(`${prefix}/handoff.json`);
	if (reason === "digest") env.control.set(`${prefix}/handoff.json`, "changed");
	if (reason === "outcome")
		env.control.objects.delete(`${prefix}/outcome.json`);
	if (reason === "failed" || reason === "files") {
		const body = JSON.parse(
			env.control.objects.get(`${prefix}/outcome.json`)?.bytes.toString(),
		);
		if (reason === "failed") body.status = "failed";
		else body.files = {};
		env.control.set(`${prefix}/outcome.json`, encode(body));
	}
	if (reason === "key") {
		files.cityMmdb.objectKey = "another-request/city";
		seal();
	}
	if (reason === "content")
		env.control.set(files.cityMmdb.objectKey, "corrupted");
	if (reason === "request") {
		const body = "another request",
			sha256 = hash(body),
			objectKey = `${prefix}/files/request.json.${sha256}`;
		files["request.json"] = {
			objectKey,
			sha256,
			bytes: body.length,
			etag: env.control.set(objectKey, body),
		};
		seal();
	}
	if (reason === "limits") env.execution.settings.limits.artifactBytes = 1;
	if (reason === "race") {
		const get = env.control.get.bind(env.control);
		let reads = 0;
		vi.spyOn(env.control, "get").mockImplementation(async (key) => {
			if (key === stateKey && ++reads === 2)
				env.control.set(
					stateKey,
					encode({
						schemaVersion: "1",
						state: "cancelled",
						bindingSha256: env.ticket.requestSha256,
						reason: "cancelled",
						cancelledAt: "2026-09-20T01:00:00Z",
					}),
				);
			return get(key);
		});
	}
	await expect(restore()).rejects.toThrow();
});
