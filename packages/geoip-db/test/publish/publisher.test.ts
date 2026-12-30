import {
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { releaseIndexSchema } from "@geo-db/contracts";
import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	expect,
	it,
	vi,
} from "vitest";
import type { PublicationOptions } from "../../src/publish/prepare.js";
import {
	publishRelease,
	recoverPublication,
	registerRequest,
	rollbackRelease,
} from "../../src/publish/publisher.js";
import {
	encode,
	hash,
	readLatest,
	readRecord,
} from "../../src/publish/records.js";
import {
	cancelPublication,
	readState,
	requestStateKey,
} from "../../src/publish/state.js";
import { writePin } from "../validate/release/fixtures.js";
import { type Fixture, releaseFixture } from "./fixture.js";
import {
	installPrior,
	nextFixture,
	publicationOptions,
	publishedPointer,
	rollbackBinding,
	stores,
} from "./publisher-fixture.js";

let root: string, directory: string, scratch: string;
let initial: Fixture, prior: Fixture, next: Fixture;
let env: ReturnType<typeof stores>, options: PublicationOptions;
beforeAll(async () => {
	root = mkdtempSync(join(tmpdir(), "publisher-test-"));
	for (const name of ["initial", "prior", "next"]) mkdirSync(join(root, name));
	initial = await releaseFixture(join(root, "initial"));
	prior = await releaseFixture(join(root, "prior"), "2026-09-19");
	next = await nextFixture(join(root, "next"), prior);
});
beforeEach(async () => {
	vi.useFakeTimers({ toFake: ["Date"] });
	vi.setSystemTime(new Date("2026-09-20T02:30:00Z"));
	directory = mkdtempSync(join(root, "case-"));
	scratch = join(directory, "scratch");
	mkdirSync(scratch);
	env = stores();
	options = await publicationOptions(initial, scratch);
});
afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
	expect(readdirSync(scratch)).toEqual([]);
	rmSync(directory, { recursive: true, force: true });
});
afterAll(() => rmSync(root, { recursive: true, force: true }));
const stateKey = () => requestStateKey(initial.manifest.releaseId);
const manifestKey = () =>
	`releases/${initial.manifest.releaseId}/manifest.json`;
const recover = () =>
	recoverPublication(env, {
		kind: "publish",
		id: initial.manifest.releaseId,
		bindingSha256: options.request.sha256,
		scratchDirectory: scratch,
		limits: options.limits,
	});
const readIndex = async () =>
	releaseIndexSchema.parse(
		JSON.parse((await readRecord(env.api, "index.json"))?.text as string),
	);
const noCommit = () => {
	expect(env.api.objects.has(manifestKey())).toBe(false);
	expect(env.api.objects.has("latest.json")).toBe(false);
};

it("publishes only after local, R2, and public-endpoint verification, then retries without uploading or promoting again", async () => {
	const readPublic = vi.spyOn(env.publicReader, "get");
	const write = vi.spyOn(env.api, "put");
	const result = await publishRelease(env, options);
	expect(result.outcome).toBe("published");
	expect((await readLatest(env.api))?.value).toEqual(result.pointer);
	expect(hash((await readRecord(env.api, manifestKey()))?.text as string)).toBe(
		result.pointer.manifestSha256,
	);
	expect(readPublic.mock.calls.map(([key]) => key)).toContain(manifestKey());
	const manifestCall = write.mock.calls.findIndex(
		([key]) => key === manifestKey(),
	);
	const latestCall = write.mock.calls.findIndex(
		([key]) => key === "latest.json",
	);
	expect(latestCall).toBeGreaterThan(manifestCall);
	expect(write.mock.calls[manifestCall][2]).toBe("absent");
	expect(write.mock.calls[latestCall][2]).toBe("absent");
	const upload = vi.spyOn(env.uploader, "upload");
	expect(await publishRelease(env, options)).toEqual(result);
	expect(await recover()).toEqual(result);
	expect(upload).not.toHaveBeenCalled();
	expect(
		write.mock.calls.filter(([key]) => key === "latest.json"),
	).toHaveLength(1);
});

it("advances a nonempty pointer only with the exact verified current baseline and captured ETag", async () => {
	const previous = installPrior(env, prior);
	const oldEtag = env.api.objects.get("latest.json")?.etag;
	options = await publicationOptions(next, scratch);
	const put = vi.spyOn(env.api, "put");
	const result = await publishRelease(env, options);
	expect(result.outcome).toBe("published");
	expect(result.pointer.previousReleaseId).toBe(previous.releaseId);
	expect(put.mock.calls.find(([key]) => key === "latest.json")?.[2]).toEqual({
		etag: oldEtag,
	});
});

it("lists each published release for the site, newest first, with its download files", async () => {
	// This state has no list. A stopped publisher can also leave it.
	const previous = installPrior(env, prior);
	options = await publicationOptions(next, scratch);
	const { pointer } = await publishRelease(env, options);
	const index = await readIndex();
	expect(index).toMatchObject({
		updatedAt: pointer.publishedAt,
		currentReleaseId: next.manifest.releaseId,
	});
	expect(index.releases.map((release) => release.releaseId)).toEqual([
		next.manifest.releaseId,
		prior.manifest.releaseId,
	]);
	expect(index.releases[1].publishedAt).toBe(previous.publishedAt);
	for (const release of index.releases) {
		const key = (url: string) => url.replace("https://releases.example/", "");
		const stored = (url: string) =>
			env.api.objects.get(key(url))?.bytes as Buffer;
		expect(hash(stored(release.manifestUrl))).toBe(release.manifestSha256);
		for (const file of Object.values(release.files)) {
			expect(stored(file.url).length).toBe(file.bytes);
			expect(hash(stored(file.url))).toBe(file.sha256);
		}
	}
});
it("keeps each release in the list after two consecutive publishers stop", async () => {
	// The first publisher stopped after `latest.json`, thus no list exists.
	installPrior(env, prior);
	options = await publicationOptions(next, scratch);
	const put = env.api.put.bind(env.api);
	vi.spyOn(env.api, "put").mockImplementation(async (key, body, condition) => {
		if (key === "index.json" && body.includes(next.manifest.releaseId))
			throw new Error("stopped");
		return put(key, body, condition);
	});
	await expect(publishRelease(env, options)).rejects.toThrow("stopped");
	expect((await readLatest(env.api))?.value.releaseId).toBe(
		next.manifest.releaseId,
	);
	expect((await readIndex()).currentReleaseId).toBe(prior.manifest.releaseId);
});
it("writes the list again after a competing write, and stops after three conflicts", async () => {
	const put = env.api.put.bind(env.api);
	let conflicts = 0;
	const compete = (limit: number) =>
		vi
			.spyOn(env.api, "put")
			.mockImplementation(async (key, body, condition) => {
				if (key === "index.json" && conflicts++ < limit)
					throw new Error("conflict");
				return put(key, body, condition);
			});
	const spy = compete(3);
	await expect(publishRelease(env, options)).rejects.toThrow("conflict");
	expect(env.api.objects.has("index.json")).toBe(false);
	spy.mockRestore();
	conflicts = 0;
	compete(2);
	expect((await recover()).outcome).toBe("published");
	expect((await readIndex()).currentReleaseId).toBe(initial.manifest.releaseId);
});
it("leaves the list to the publisher of a later pointer", async () => {
	const later = publishedPointer(prior, "later-operation");
	const get = env.api.get.bind(env.api);
	vi.spyOn(env.api, "get").mockImplementation(async (key) => {
		if (key === "index.json") env.api.set("latest.json", encode(later));
		return get(key);
	});
	await publishRelease(env, options);
	expect(env.api.objects.has("index.json")).toBe(false);
});
it("refuses arbitrary older baseline evidence before upload", async () => {
	installPrior(env, prior);
	const upload = vi.spyOn(env.uploader, "upload");
	await expect(publishRelease(env, options)).rejects.toThrow(
		"current baseline release",
	);
	expect(upload).not.toHaveBeenCalled();
	expect(env.api.objects.has(manifestKey())).toBe(false);
});
it("rejects an escaped intent that cannot fit its control record before public writes, including retries", async () => {
	const fixture = {
		...initial,
		manifest: structuredClone(initial.manifest),
		report: structuredClone(initial.report),
		details: structuredClone(initial.details),
	};
	fixture.manifest.sources[0].url = `https://example.test/${"\\".repeat(1400000)}`;
	options.sources = await writePin(join(directory, "sources.json"), {
		schemaVersion: "1",
		releaseId: fixture.manifest.releaseId,
		sourceSetSha256: fixture.manifest.sourceSetSha256,
		sources: fixture.manifest.sources,
	});
	fixture.details.publicFiles["sources.json"] = {
		sha256: options.sources.sha256,
		bytes: options.sources.bytes,
	};
	options.details = await writePin(
		join(directory, "details.json"),
		fixture.details,
	);
	const binding = fixture.report.checks.find(
		(check) => check.id === "details-sha256",
	);
	if (binding) binding.reason = options.details.sha256;
	options.report = await writePin(
		join(directory, "report.json"),
		fixture.report,
	);
	expect(Buffer.byteLength(encode(fixture.manifest))).toBeLessThan(
		options.limits.metadataBytes,
	);
	expect(
		Buffer.byteLength(encode({ manifest: encode(fixture.manifest) })),
	).toBeGreaterThan(5 * 1024 * 1024);
	const upload = vi.spyOn(env.uploader, "upload");
	const put = vi.spyOn(env.api, "put");
	for (let attempt = 0; attempt < 2; attempt++)
		await expect(publishRelease(env, options)).rejects.toThrow(
			"publication intent size",
		);
	expect(upload).not.toHaveBeenCalled();
	expect(put).not.toHaveBeenCalled();
	expect(env.api.objects.size).toBe(0);
});
it("reserves final metadata growth before any public upload", async () => {
	options.limits.metadataBytes = 64 * 1024;
	const upload = vi.spyOn(env.uploader, "upload");
	await expect(publishRelease(env, options)).rejects.toThrow(
		"publication manifest size",
	);
	expect(upload).not.toHaveBeenCalled();
	expect(env.api.objects.size).toBe(0);
});
it("rejects equal or older release ordering", async () => {
	const pointer = publishedPointer(initial);
	env.api.set("latest.json", encode(pointer));
	await expect(publishRelease(env, options)).rejects.toThrow(
		"newer release order",
	);
});
it("fails closed on a corrupt current manifest", async () => {
	installPrior(env, prior);
	env.api.set(`releases/${prior.manifest.releaseId}/manifest.json`, "bad");
	await expect(publishRelease(env, options)).rejects.toThrow("SHA-256");
});
it("rejects discovery whose order disagrees with its pinned manifest", async () => {
	const pointer = installPrior(env, prior);
	pointer.order = { ...pointer.order, createdAt: "2026-09-19T01:00:00Z" };
	env.api.set("latest.json", encode(pointer));
	options = await publicationOptions(next, scratch);
	await expect(publishRelease(env, options)).rejects.toThrow("latest order");
});

it.each(["past", "future"])(
	"rejects %s assessments before any public upload",
	async (time) => {
		vi.setSystemTime(
			new Date(
				time === "past" ? "2026-09-21T00:00:00Z" : "2026-09-20T01:00:00Z",
			),
		);
		await expect(publishRelease(env, options)).rejects.toThrow(
			"recent assessment",
		);
		noCommit();
	},
);
it("rechecks the assessment age after lengthy uploads", async () => {
	const upload = env.uploader.upload;
	vi.spyOn(env.uploader, "upload").mockImplementation(async (input) => {
		const result = await upload(input);
		vi.setSystemTime(new Date("2026-09-21T00:00:00Z"));
		return result;
	});
	await expect(publishRelease(env, options)).rejects.toThrow(
		"recent assessment at ownership",
	);
	noCommit();
});

it("serializes cancellation against ownership and never publishes a cancelled request", async () => {
	await registerRequest(
		env.control,
		readFileSync(options.request.path, "utf8"),
	);
	await cancelPublication(
		env.control,
		initial.manifest.releaseId,
		options.request.sha256,
		"cancel before upload",
	);
	await expect(publishRelease(env, options)).rejects.toThrow("cancelled");
	noCommit();
});
it("lets cancellation win during upload without creating a manifest", async () => {
	const upload = env.uploader.upload;
	vi.spyOn(env.uploader, "upload").mockImplementationOnce(async (input) => {
		const result = await upload(input);
		await cancelPublication(
			env.control,
			initial.manifest.releaseId,
			options.request.sha256,
			"cancel during upload",
		);
		return result;
	});
	await expect(publishRelease(env, options)).rejects.toThrow("conflict");
	noCommit();
});
it("does not allow cancellation to revoke acquired ownership", async () => {
	const put = env.api.put.bind(env.api);
	vi.spyOn(env.api, "put").mockImplementation(async (key, body, condition) => {
		if (key === manifestKey())
			await expect(
				cancelPublication(
					env.control,
					initial.manifest.releaseId,
					options.request.sha256,
					"too late",
				),
			).rejects.toThrow("already acquired");
		return put(key, body, condition);
	});
	expect((await publishRelease(env, options)).outcome).toBe("published");
});
it("gives duplicate workers one ownership winner", async () => {
	await registerRequest(
		env.control,
		readFileSync(options.request.path, "utf8"),
	);
	const results = await Promise.allSettled([
		publishRelease(env, options),
		publishRelease(env, options),
	]);
	expect(
		results.filter((result) => result.status === "fulfilled"),
	).toHaveLength(1);
	expect(results.filter((result) => result.status === "rejected")).toHaveLength(
		1,
	);
	expect(
		(await readState(env.control, stateKey(), options.request.sha256)).value
			.state,
	).toBe("finished");
});

it.each(["api", "public"])(
	"rejects corrupted %s read-back before the manifest commit",
	async (endpoint) => {
		const reader = endpoint === "api" ? env.api : env.publicReader;
		const get = reader.get.bind(reader);
		vi.spyOn(reader, "get").mockImplementation(async (key) => {
			const object = await get(key);
			if (key.includes("cityMmdb.") && object) {
				const { Readable } = await import("node:stream");
				return { ...object, body: Readable.from(["corrupt"]) };
			}
			return object;
		});
		await expect(publishRelease(env, options)).rejects.toThrow("SHA-256");
		noCommit();
	},
);
it("preserves an existing immutable manifest without claiming it", async () => {
	env.api.set(manifestKey(), "existing");
	await expect(publishRelease(env, options)).rejects.toThrow(
		"without this request",
	);
	expect(env.api.objects.get(manifestKey())?.bytes.toString()).toBe("existing");
});
it("archives a valid sealed release if discovery changed after capture", async () => {
	const upload = env.uploader.upload;
	const competing = publishedPointer(prior, "competing");
	vi.spyOn(env.uploader, "upload").mockImplementationOnce(async (input) => {
		env.api.set("latest.json", encode(competing));
		return upload(input);
	});
	const result = await publishRelease(env, options);
	expect(result.outcome).toBe("archived");
	expect((await readLatest(env.api))?.value).toEqual(competing);
	expect(env.api.objects.has(manifestKey())).toBe(true);
});
it("does not refresh the ETag after a pointer CAS race", async () => {
	const put = env.api.put.bind(env.api);
	const competing = publishedPointer(prior, "race-winner");
	const spy = vi
		.spyOn(env.api, "put")
		.mockImplementation(async (key, body, condition) => {
			if (key === "latest.json") env.api.set(key, encode(competing));
			return put(key, body, condition);
		});
	expect((await publishRelease(env, options)).outcome).toBe("archived");
	expect(spy.mock.calls.filter(([key]) => key === "latest.json")).toHaveLength(
		1,
	);
	expect((await readLatest(env.api))?.value).toEqual(competing);
});
it("recognizes a lost successful pointer response", async () => {
	const put = env.api.put.bind(env.api);
	vi.spyOn(env.api, "put").mockImplementation(async (key, body, condition) => {
		const etag = await put(key, body, condition);
		if (key === "latest.json") throw new Error("response lost");
		return etag;
	});
	expect((await publishRelease(env, options)).outcome).toBe("published");
});

it("retains a concurrent recovery worker's durable result when completion records race", async () => {
	const put = env.control.put.bind(env.control);
	vi.spyOn(env.control, "put").mockImplementation(
		async (key, body, condition) => {
			const record = JSON.parse(body);
			if (key === stateKey() && record.state === "finished") {
				// Another recovery worker observed a later promotion before recording completion.
				env.api.set(
					"latest.json",
					encode(publishedPointer(prior, "later-operation")),
				);
				env.control.set(key, encode({ ...record, outcome: "archived" }));
			}
			return put(key, body, condition);
		},
	);
	const result = await publishRelease(env, options);
	expect(result.outcome).toBe("archived");
	expect((await readLatest(env.api))?.value.publicationId).toBe(
		"later-operation",
	);
});

async function interruptAt(point: "manifest" | "latest" | "index" | "finish") {
	const store = point === "finish" ? env.control : env.api;
	const put = store.put.bind(store);
	const spy = vi
		.spyOn(store, "put")
		.mockImplementation(async (key, body, condition) => {
			if (
				(point === "manifest" && key === manifestKey()) ||
				(point === "latest" && key === "latest.json") ||
				(point === "index" && key === "index.json") ||
				(point === "finish" &&
					key === stateKey() &&
					JSON.parse(body).state === "finished")
			)
				throw new Error("interrupted");
			return put(key, body, condition);
		});
	await expect(publishRelease(env, options)).rejects.toThrow("interrupted");
	spy.mockRestore();
	expect(
		(await readState(env.control, stateKey(), options.request.sha256)).value
			.state,
	).toBe("publishing");
}
it.each(["manifest", "latest", "index", "finish"] as const)(
	"recovers an interruption at %s using the original frozen intent",
	async (point) => {
		await interruptAt(point);
		const before = (
			await readState(env.control, stateKey(), options.request.sha256)
		).value;
		const result = await recover();
		expect(result.outcome).toBe("published");
		expect("intent" in before && before.intent.pointer).toEqual(result.pointer);
		expect((await readIndex()).currentReleaseId).toBe(
			initial.manifest.releaseId,
		);
	},
);
it("concurrent recovery never changes the frozen pointer", async () => {
	await interruptAt("manifest");
	const results = await Promise.all([recover(), recover()]);
	expect(results[0]).toEqual(results[1]);
});
it("archives expired ownership on recovery rather than promoting stale data", async () => {
	await interruptAt("manifest");
	vi.setSystemTime(new Date("2026-09-22T00:00:00Z"));
	expect((await recover()).outcome).toBe("archived");
	expect(env.api.objects.has("latest.json")).toBe(false);
	expect(env.api.objects.has(manifestKey())).toBe(true);
});
it("does not hide a changed immutable manifest during recovery", async () => {
	await interruptAt("latest");
	env.api.set(manifestKey(), "different");
	await expect(recover()).rejects.toThrow("immutable manifest");
});
it("requires finished retries to verify all remotely stored files again", async () => {
	await publishRelease(env, options);
	env.api.objects.delete(manifestKey());
	await expect(recover()).rejects.toThrow("Published manifest is missing");
});
it("leaves discovery untouched when the public manifest probe is stale or missing", async () => {
	const get = env.publicReader.get;
	const spy = vi
		.spyOn(env.publicReader, "get")
		.mockImplementation(async (key) =>
			key === manifestKey() ? undefined : get(key),
		);
	await expect(publishRelease(env, options)).rejects.toThrow("missing");
	expect(env.api.objects.has(manifestKey())).toBe(true);
	expect(env.api.objects.has("latest.json")).toBe(false);
	spy.mockRestore();
	expect((await recover()).outcome).toBe("published");
});
it("rejects recovery of active and cancelled requests", async () => {
	await registerRequest(
		env.control,
		readFileSync(options.request.path, "utf8"),
	);
	await expect(recover()).rejects.toThrow("active");
	await cancelPublication(
		env.control,
		initial.manifest.releaseId,
		options.request.sha256,
		"cancel",
	);
	await expect(recover()).rejects.toThrow("cancelled");
});

it.each(["size", "hash", "mode", "origin"])(
	"rejects invalid local %s before public writes",
	async (field) => {
		if (field === "size") options.limits.metadataBytes = 1;
		if (field === "hash")
			options.request = { ...options.request, sha256: "0".repeat(64) };
		if (field === "origin") options.origin = "http://insecure.example/";
		if (field === "mode") {
			const request = JSON.parse(readFileSync(options.request.path, "utf8"));
			options.request = await writePin(join(directory, "build-request.json"), {
				...request,
				mode: "build",
			});
		}
		await expect(publishRelease(env, options)).rejects.toThrow();
		noCommit();
	},
);
it("rejects build-only request registration", async () => {
	const request = JSON.parse(readFileSync(options.request.path, "utf8"));
	request.mode = "build";
	await expect(registerRequest(env.control, encode(request))).rejects.toThrow(
		"publication request mode",
	);
});
it("requires present matching details bytes during preparation", async () => {
	options.details = { ...options.details, sha256: "0".repeat(64) };
	await expect(publishRelease(env, options)).rejects.toThrow(
		"publication input details",
	);
	noCommit();
});

it("rejects a valid local details pin that differs from the report's bound details", async () => {
	options.details = options.sources;
	await expect(publishRelease(env, options)).rejects.toThrow(
		"Release object is missing",
	);
	noCommit();
});

async function rollbackOptions() {
	const target = installPrior(env, prior);
	options = await publicationOptions(next, scratch);
	const current = await publishRelease(env, options);
	return {
		operationId: "rollback-operation",
		target: {
			releaseId: target.releaseId,
			manifestSha256: target.manifestSha256,
		},
		expectedPublicationId: current.pointer.publicationId,
		reason: "Reviewed incident rollback",
		scratchDirectory: scratch,
		limits: options.limits,
	};
}
it("rolls back explicitly, binds the expected current publication, and retries without re-promoting", async () => {
	const rollback = await rollbackOptions();
	const result = await rollbackRelease(env, rollback);
	expect(result.outcome).toBe("published");
	expect(result.pointer).toMatchObject({
		action: "rollback",
		reason: rollback.reason,
		publicationId: expect.any(String),
		releaseId: prior.manifest.releaseId,
		previousReleaseId: next.manifest.releaseId,
	});
	const index = await readIndex();
	expect(index.currentReleaseId).toBe(prior.manifest.releaseId);
	expect(index.releases).toHaveLength(2);
	expect(await rollbackRelease(env, rollback)).toEqual(result);
	expect(
		await recoverPublication(env, {
			kind: "rollback",
			id: rollback.operationId,
			bindingSha256: rollbackBinding(rollback),
			scratchDirectory: scratch,
			limits: options.limits,
		}),
	).toEqual(result);
});
it.each(["empty", "current", "pin", "missing", "order", "reason", "identity"])(
	"rejects rollback with invalid %s evidence",
	async (problem) => {
		const rollback = await rollbackOptions();
		if (problem === "empty") env.api.objects.delete("latest.json");
		if (problem === "current") rollback.expectedPublicationId = "other";
		if (problem === "pin") rollback.target.manifestSha256 = "0".repeat(64);
		if (problem === "missing")
			env.api.objects.delete(
				`releases/${prior.manifest.releaseId}/manifest.json`,
			);
		if (problem === "reason") rollback.reason = "";
		if (problem === "order") {
			const current = await readLatest(env.api);
			if (current)
				rollback.target = {
					releaseId: current.value.releaseId,
					manifestSha256: current.value.manifestSha256,
				};
		}
		if (problem === "identity") {
			const key = `releases/${prior.manifest.releaseId}/manifest.json`;
			const body = env.api.objects.get(key)?.bytes as Buffer;
			rollback.target.releaseId = "2026-09-18.123456789.1";
			env.api.set(`releases/${rollback.target.releaseId}/manifest.json`, body);
		}
		await expect(rollbackRelease(env, rollback)).rejects.toThrow();
	},
);
