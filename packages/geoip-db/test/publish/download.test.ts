import {
	copyFileSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	readlinkSync,
	rmSync,
	symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { gzipSync } from "node:zlib";
import Database from "better-sqlite3";
import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	expect,
	it,
	vi,
} from "vitest";
import { downloadObject, readReleaseBundle } from "../../src/publish/bundle.js";
import { fetchRelease } from "../../src/publish/download.js";
import { MemoryStore } from "../release/memory-store.js";
import {
	commit,
	digest,
	type Fixture,
	limits,
	releaseFixture,
	replaceArtifact,
} from "./fixture.js";

let root: string, parent: string, original: Fixture, fixture: Fixture;
beforeAll(async () => {
	root = mkdtempSync(join(tmpdir(), "release-download-test-"));
	original = await releaseFixture(root);
});
beforeEach(() => {
	parent = mkdtempSync(join(root, "output-"));
	fixture = {
		...original,
		...structuredClone({
			manifest: original.manifest,
			report: original.report,
			details: original.details,
		}),
		store: new MemoryStore(),
	};
	for (const [key, value] of original.store.objects)
		fixture.store.set(key, value.bytes);
});
afterEach(() => {
	vi.restoreAllMocks();
	rmSync(parent, { recursive: true, force: true });
});
afterAll(() => rmSync(root, { recursive: true, force: true }));
const options = () => ({
	pin: commit(fixture),
	outputDirectory: parent,
	limits: { ...limits },
});
const fetch = () => fetchRelease(fixture.store, options());
async function rejects(message?: string) {
	await expect(fetch()).rejects.toThrow(message);
	expect(readdirSync(parent)).toEqual([]);
}

it("downloads a complete pinned release, reopens real databases, and atomically exposes one version", async () => {
	const config = options();
	const { path, manifest, report } = await fetchRelease(fixture.store, config);
	expect(path).toBe(
		join(parent, `${config.pin.releaseId}.${config.pin.manifestSha256}`),
	);
	expect(readlinkSync(path)).toMatch(/^\.fetch-/);
	expect(readdirSync(parent)).toHaveLength(2);
	expect(readdirSync(path).sort()).toEqual(
		[
			"asnMmdb",
			"canonical.sqlite",
			"cityMmdb",
			"manifest.json",
			"notices.txt",
			"sources.json",
			"sqliteGzip",
			"validation-details.json",
			"validation.json",
		].sort(),
	);
	expect(digest(readFileSync(join(path, "canonical.sqlite"))).sha256).toBe(
		manifest.candidateSha256,
	);
	expect(report.verdict).toBe("pass");
	const db = new Database(join(path, "canonical.sqlite"), { readonly: true });
	expect(db.pragma("integrity_check")).toEqual([{ integrity_check: "ok" }]);
	db.close();
});

it("downloads a release that has the schema before the postal code and time zone", async () => {
	fixture.manifest.build.sqliteSchemaVersion = "2";
	expect((await fetch()).manifest.build.sqliteSchemaVersion).toBe("2");
});

it("never discovers releases by listing or by following descriptor URLs", async () => {
	fixture.manifest.artifacts.cityMmdb.url =
		"https://untrusted.example/different";
	const spy = vi.spyOn(fixture.store, "get");
	await fetch();
	expect(spy.mock.calls.map(([key]) => key)).toHaveLength(8);
	expect(
		spy.mock.calls.every(([key]) =>
			key.startsWith(`releases/${fixture.manifest.releaseId}/`),
		),
	).toBe(true);
});

it("gives competing installers exactly one winner and cleans the loser", async () => {
	const config = options();
	const result = await Promise.allSettled([
		fetchRelease(fixture.store, config),
		fetchRelease(fixture.store, config),
	]);
	expect(result.map((item) => item.status).sort()).toEqual([
		"fulfilled",
		"rejected",
	]);
	expect(readdirSync(parent)).toHaveLength(2);
	await expect(fetchRelease(fixture.store, config)).rejects.toMatchObject({
		code: "EEXIST",
	});
	expect(readdirSync(parent)).toHaveLength(2);
});

it.each(["directory", "dangling symlink"])(
	"preserves an existing destination (%s)",
	async (kind) => {
		const config = options();
		const target = join(
			parent,
			`${config.pin.releaseId}.${config.pin.manifestSha256}`,
		);
		if (kind === "directory") mkdirSync(target);
		else symlinkSync("missing", target);
		await expect(fetchRelease(fixture.store, config)).rejects.toMatchObject({
			code: "EEXIST",
		});
		expect(readdirSync(parent)).toEqual([
			`${config.pin.releaseId}.${config.pin.manifestSha256}`,
		]);
	},
);

it("requires an explicit well-formed pin before creating scratch files", async () => {
	const config = options();
	config.pin.releaseId = "../escape";
	await expect(fetchRelease(fixture.store, config)).rejects.toThrow();
	expect(readdirSync(parent)).toEqual([]);
});
it("fails when the configured output parent does not exist", async () => {
	await expect(
		fetchRelease(fixture.store, {
			...options(),
			outputDirectory: join(parent, "missing"),
		}),
	).rejects.toMatchObject({ code: "ENOENT" });
});

it("rejects a wrong manifest hash and removes private downloads", async () => {
	const config = options();
	config.pin.manifestSha256 = "0".repeat(64);
	await expect(fetchRelease(fixture.store, config)).rejects.toThrow("SHA-256");
	expect(readdirSync(parent)).toEqual([]);
});
it("rejects a manifest for another pinned release even when its bytes are pinned", async () => {
	const config = options();
	const otherId = "2026-09-19.123456789.1";
	fixture.store.set(
		`releases/${otherId}/manifest.json`,
		fixture.store.objects.get(`releases/${config.pin.releaseId}/manifest.json`)
			?.bytes as Buffer,
	);
	config.pin.releaseId = otherId;
	await expect(fetchRelease(fixture.store, config)).rejects.toThrow(
		"pinned release ID",
	);
});
it("requires a manifest completion record", async () => {
	const config = options();
	fixture.store.objects.delete(
		`releases/${config.pin.releaseId}/manifest.json`,
	);
	await expect(fetchRelease(fixture.store, config)).rejects.toThrow("missing");
	expect(readdirSync(parent)).toEqual([]);
});

it.each(["report", "details", "notices", "city", "asn", "gzip"])(
	"rejects missing %s objects",
	async (name) => {
		const config = options();
		const manifest = fixture.manifest;
		const keys = {
			report: manifest.verification.artifact.objectKey,
			details: `releases/${manifest.releaseId}/validation-details.${fixture.report.checks.find((c) => c.id === "details-sha256")?.reason}.json`,
			notices: manifest.notices.objectKey,
			city: manifest.artifacts.cityMmdb.objectKey,
			asn: manifest.artifacts.asnMmdb.objectKey,
			gzip: manifest.artifacts.sqliteGzip.objectKey,
		};
		fixture.store.objects.delete(keys[name as keyof typeof keys]);
		await expect(fetchRelease(fixture.store, config)).rejects.toThrow(
			"missing",
		);
		expect(readdirSync(parent)).toEqual([]);
	},
);
it.each(["cityMmdb", "asnMmdb", "sqliteGzip"] as const)(
	"rejects corrupt %s bytes before installation",
	async (name) => {
		const config = options();
		const key = fixture.manifest.artifacts[name].objectKey;
		const bytes = Buffer.from(fixture.store.objects.get(key)?.bytes as Buffer);
		bytes[bytes.length - 1] ^= 1;
		fixture.store.set(key, bytes);
		await expect(fetchRelease(fixture.store, config)).rejects.toThrow(
			"SHA-256",
		);
		expect(readdirSync(parent)).toEqual([]);
	},
);
it("rejects a wrong recorded size even with a correct hash", async () => {
	const bytes = Buffer.from("short");
	fixture.store.set("size", bytes);
	await expect(
		downloadObject(
			fixture.store,
			"size",
			join(parent, "out"),
			{ ...digest(bytes), bytes: bytes.length + 1 },
			10,
		),
	).rejects.toThrow("size");
});
it("propagates interrupted transfer errors and removes partial files", async () => {
	const get = fixture.store.get.bind(fixture.store);
	vi.spyOn(fixture.store, "get").mockImplementation(async (key) =>
		key === fixture.manifest.artifacts.cityMmdb.objectKey
			? {
					body: Readable.from(
						(async function* () {
							yield Buffer.from("partial");
							throw new Error("connection lost");
						})(),
					),
					etag: "opaque",
				}
			: get(key),
	);
	await rejects("connection lost");
});
it.each(["metadataBytes", "artifactBytes", "sqliteBytes"] as const)(
	"enforces the %s limit and cleans scratch space",
	async (limit) => {
		const config = options();
		config.limits[limit] = 1;
		await expect(fetchRelease(fixture.store, config)).rejects.toThrow(
			/byte limit/,
		);
		expect(readdirSync(parent)).toEqual([]);
	},
);
it("aborts a stream as soon as it exceeds the descriptor size", async () => {
	const config = options();
	const key = fixture.manifest.artifacts.cityMmdb.objectKey;
	fixture.store.set(
		key,
		Buffer.alloc(fixture.manifest.artifacts.cityMmdb.bytes + 1),
	);
	await expect(fetchRelease(fixture.store, config)).rejects.toThrow(
		"byte limit",
	);
	expect(readdirSync(parent)).toEqual([]);
});

it.each([
	[
		"unsupported format",
		(f: Fixture) => {
			f.manifest.build.sqliteSchemaVersion = "4";
		},
		"supported formats",
	],
	[
		"duplicate check",
		(f: Fixture) => {
			f.report.checks.push(f.report.checks[0]);
		},
		"unique validation checks",
	],
	[
		"missing required check",
		(f: Fixture) => {
			f.report.checks = f.report.checks.filter((c) => c.id !== "source-bytes");
		},
		"required source-bytes",
	],
	[
		"optional check",
		(f: Fixture) => {
			f.report.checks[0].required = false;
		},
		"required release-policy-review",
	],
	[
		"failed check",
		(f: Fixture) => {
			f.report.checks[0].status = "fail";
		},
		"Report counters",
	],
	[
		"details identity",
		(f: Fixture) => {
			f.details.releaseId = "other";
		},
		"details release",
	],
	[
		"details time",
		(f: Fixture) => {
			f.details.assessedAt = "2026-09-21T00:00:00Z";
		},
		"assessment time",
	],
	[
		"details configuration",
		(f: Fixture) => {
			f.details.inputs.configuration = "0".repeat(64);
		},
		"details input configuration",
	],
	[
		"export evidence",
		(f: Fixture) => {
			f.details.artifacts.cityMmdb.bytes++;
		},
		"export evidence",
	],
	[
		"public file evidence",
		(f: Fixture) => {
			f.details.publicFiles["sources.json"].bytes++;
		},
		"public file evidence",
	],
	[
		"missing metrics",
		(f: Fixture) => {
			f.details.buildMetrics = null;
		},
		"expected object",
	],
	[
		"metrics identity",
		(f: Fixture) => {
			if (f.details.buildMetrics) f.details.buildMetrics.releaseId = "other";
		},
		"build measurements",
	],
	[
		"metrics exports",
		(f: Fixture) => {
			if (f.details.buildMetrics)
				f.details.buildMetrics.artifactDigests.cityMmdb = "0".repeat(64);
		},
		"measured exports",
	],
	[
		"late metrics",
		(f: Fixture) => {
			if (f.details.buildMetrics)
				f.details.buildMetrics.completedAt = "2026-09-21T00:00:00Z";
		},
		"measurement time",
	],
	[
		"early metrics",
		(f: Fixture) => {
			if (f.details.buildMetrics)
				f.details.buildMetrics.completedAt = "2026-09-19T00:00:00Z";
		},
		"measurement time",
	],
] as const)(
	"rejects re-pinned inconsistent evidence: %s",
	async (_name, mutate, error) => {
		mutate(fixture);
		await rejects(error);
	},
);
it("rejects a source manifest that disagrees with its release", async () => {
	const bytes = Buffer.from(
		JSON.stringify({ schemaVersion: "1", releaseId: "other" }),
	);
	fixture.store.set(fixture.manifest.sourceManifest.objectKey, bytes);
	Object.assign(fixture.manifest.sourceManifest, digest(bytes));
	fixture.details.publicFiles["sources.json"] = digest(bytes);
	await rejects("source manifest");
});
it("reserves the content-addressed details key against artifact collisions", async () => {
	const config = options();
	fixture.manifest.notices.objectKey = `releases/${fixture.manifest.releaseId}/validation-details.${fixture.report.checks.find((c) => c.id === "details-sha256")?.reason}.json`;
	const text = JSON.stringify(fixture.manifest);
	fixture.store.set(
		`releases/${fixture.manifest.releaseId}/manifest.json`,
		text,
	);
	config.pin.manifestSha256 = digest(text).sha256;
	await expect(fetchRelease(fixture.store, config)).rejects.toThrow(
		"reserved details key",
	);
});
it("rejects malformed manifest JSON even with the correct pin", async () => {
	const config = options();
	fixture.store.set(`releases/${config.pin.releaseId}/manifest.json`, "{");
	config.pin.manifestSha256 = digest("{").sha256;
	await expect(fetchRelease(fixture.store, config)).rejects.toThrow();
});
it("rejects a non-published manifest", async () => {
	const config = options();
	const text = JSON.stringify({ ...fixture.manifest, state: "candidate" });
	fixture.store.set(`releases/${config.pin.releaseId}/manifest.json`, text);
	config.pin.manifestSha256 = digest(text).sha256;
	await expect(fetchRelease(fixture.store, config)).rejects.toThrow();
});
it("rejects malformed details hashes before requesting a derived key", async () => {
	const config = options();
	const check = fixture.report.checks.find((c) => c.id === "details-sha256");
	if (check) check.reason = "../unsafe";
	const report = JSON.stringify(fixture.report);
	fixture.store.set(fixture.manifest.verification.artifact.objectKey, report);
	Object.assign(fixture.manifest.verification.artifact, digest(report));
	const manifest = JSON.stringify(fixture.manifest);
	fixture.store.set(`releases/${config.pin.releaseId}/manifest.json`, manifest);
	config.pin.manifestSha256 = digest(manifest).sha256;
	await expect(fetchRelease(fixture.store, config)).rejects.toThrow();
});

it("rejects missing details evidence before fetching any derived key or artifact", async () => {
	fixture.report.checks = fixture.report.checks.filter(
		(check) => check.id !== "details-sha256",
	);
	const get = vi.spyOn(fixture.store, "get");
	await rejects("expected string");
	expect(get.mock.calls.map(([key]) => key)).toEqual([
		`releases/${fixture.manifest.releaseId}/manifest.json`,
		fixture.manifest.verification.artifact.objectKey,
	]);
});

it.each([
	"invalid gzip",
	"different SQLite",
	"invalid SQLite",
	"wrong release",
])("rejects %s even when download hashes agree", async (kind) => {
	let bytes: Buffer;
	if (kind === "invalid gzip") bytes = Buffer.from("not gzip");
	else if (kind === "wrong release") {
		const path = join(parent, "changed.sqlite");
		copyFileSync(fixture.options.candidate.path, path);
		const db = new Database(path);
		db.prepare(
			"UPDATE release_metadata SET value='wrong' WHERE key='releaseId'",
		).run();
		db.close();
		bytes = gzipSync(readFileSync(path));
		fixture.manifest.candidateSha256 = digest(readFileSync(path)).sha256;
		rmSync(path);
	} else {
		bytes = gzipSync(Buffer.from("not SQLite"));
		if (kind === "invalid SQLite")
			fixture.manifest.candidateSha256 = digest("not SQLite").sha256;
	}
	fixture.details.inputs.candidate = fixture.manifest.candidateSha256;
	fixture.report.candidateSha256 = fixture.manifest.candidateSha256;
	if (fixture.details.buildMetrics)
		fixture.details.buildMetrics.candidateSha256 =
			fixture.manifest.candidateSha256;
	replaceArtifact(fixture, "sqliteGzip", bytes);
	await rejects();
});
it("rejects a gzip bomb within the compressed limit", async () => {
	replaceArtifact(
		fixture,
		"sqliteGzip",
		gzipSync(Buffer.alloc(limits.sqliteBytes + 1)),
	);
	await rejects("byte limit");
});
it.each(["wrong metadata", "invalid MMDB"])(
	"reopens MMDBs and rejects %s",
	async (kind) => {
		const bytes =
			kind === "wrong metadata"
				? (fixture.store.objects.get(
						fixture.manifest.artifacts.asnMmdb.objectKey,
					)?.bytes as Buffer)
				: Buffer.from("not MMDB");
		replaceArtifact(fixture, "cityMmdb", bytes);
		await rejects();
	},
);
it("shares bounded evidence read-back without performing installation", async () => {
	const config = options();
	const result = await readReleaseBundle(
		fixture.store,
		config.pin,
		parent,
		limits.metadataBytes,
	);
	expect(result.manifest).toEqual(fixture.manifest);
	expect(readdirSync(parent)).toHaveLength(5);
});
