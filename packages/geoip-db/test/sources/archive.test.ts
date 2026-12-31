import { createHash } from "node:crypto";
import {
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { inspect } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	acquireSourceArchive,
	defaultReleaseSources,
	releaseSourcesFor,
	replaySourceArchive,
	sourceArchiveSchema,
} from "../../src/sources/archive.js";
import { MemoryStore } from "../release/memory-store.js";

vi.mock("node:timers/promises", () => ({
	setTimeout: vi.fn().mockResolvedValue(undefined),
}));

const directories: string[] = [];
function directory() {
	const path = mkdtempSync(join(tmpdir(), "source-archive-"));
	directories.push(path);
	return path;
}
function options() {
	return {
		releaseId: "test-release",
		directory: directory(),
		definitions: defaultReleaseSources(new Date()),
		store: new MemoryStore(),
	};
}
const fetchMock = vi.fn();
beforeEach(() => {
	vi.stubGlobal("fetch", fetchMock);
	fetchMock
		.mockReset()
		.mockImplementation(async () => new Response("archive bytes"));
});
afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	for (const path of directories.splice(0))
		rmSync(path, { recursive: true, force: true });
});

describe("fresh source archive intake", () => {
	it("selects the UTC DB-IP edition and excludes blocked public sources", () => {
		const sources = defaultReleaseSources(new Date("2026-09-01T00:00:00Z"));
		expect(sources.map((source) => source.id)).toEqual([
			"geonames",
			"iptoasn_v4",
			"iptoasn_v6",
			"dbip",
			"geonames_postal",
		]);
		expect(sources[3].url).toContain("2026-09.csv.gz");
		// The full files for Great Britain, Canada, and the Netherlands have other terms.
		expect(sources[4].url).toBe(
			"https://download.geonames.org/export/zip/allCountries.zip",
		);
		expect(sources.every((source) => source.publication === "allowed")).toBe(
			true,
		);
	});

	it.each([
		["2026-12-30T21:00:00Z", "2026-12"],
		["2027-01-01T00:00:00Z", "2026-12"],
		["2027-01-01T23:59:59Z", "2026-12"],
		["2027-01-02T00:00:00Z", "2027-01"],
	])(
		"a build that starts at %s uses the DB-IP edition %s",
		(start, edition) => {
			expect(
				releaseSourcesFor(start).find((source) => source.id === "dbip"),
			).toMatchObject({
				edition,
				url: `https://download.db-ip.com/free/dbip-city-lite-${edition}.csv.gz`,
			});
		},
	);

	it("archives exact current bytes and metadata, then replays without upstream access", async () => {
		const input = options();
		fetchMock.mockImplementation(
			async () =>
				new Response("archive bytes", {
					headers: {
						"content-length": "13",
						"last-modified": "Tue, 01 Sep 2026 00:00:00 GMT",
						etag: '"source"',
					},
				}),
		);
		const archive = await acquireSourceArchive(input);
		expect(archive.definitionSha256).toBe(
			createHash("sha256")
				.update(JSON.stringify(input.definitions))
				.digest("hex"),
		);
		expect(fetchMock).toHaveBeenCalledTimes(5);
		expect(archive.sources.map((entry) => entry.source.id)).toEqual(
			input.definitions.map((source) => source.id),
		);
		const digest = createHash("sha256").update("archive bytes").digest("hex");
		for (const entry of archive.sources) {
			expect(entry.source.sha256).toBe(digest);
			expect(entry.source.bytes).toBe(13);
			expect(entry.source.retrievedAt).toBe(entry.source.checkedAt);
			expect(entry.source.lastModified).toBe("2026-09-01T00:00:00.000Z");
			expect(entry.source.httpEtag).toBe('"source"');
			expect(input.store.objects.get(entry.key)?.bytes.toString()).toBe(
				"archive bytes",
			);
		}
		expect(archive.sources[0].source.edition).toContain(digest);
		expect(archive.sources[3].source.edition).toBe(
			new Date().toISOString().slice(0, 7),
		);
		expect(
			JSON.parse(readFileSync(join(input.directory, "sources.json"), "utf8")),
		).toEqual(archive);
		fetchMock.mockRejectedValue(new Error("Offline"));
		const files = await replaySourceArchive(input.store, archive, directory());
		expect(readFileSync(files.iptoasn_v4, "utf8")).toBe("archive bytes");
		expect(files.iptoasn_v4).toMatch(/iptoasn_v4\.gz$/);
		expect(
			await acquireSourceArchive({ ...input, directory: directory() }),
		).toEqual(archive);
		expect(fetchMock).toHaveBeenCalledTimes(5);
	});

	it("fetches changed files again within the same month for a new release", async () => {
		const input = options();
		const original = await acquireSourceArchive(input);
		fetchMock.mockImplementation(
			async () =>
				new Response("new bytes", { headers: { "last-modified": "unknown" } }),
		);
		const newer = await acquireSourceArchive({
			...input,
			releaseId: "next-release",
			directory: directory(),
		});
		expect(newer.sources[0].source.sha256).not.toBe(
			original.sources[0].source.sha256,
		);
		expect(newer.sources[0].source.lastModified).toBeNull();
		expect(fetchMock).toHaveBeenCalledTimes(10);
	});

	it("rejects duplicate definitions before any download", async () => {
		const input = options();
		await expect(
			acquireSourceArchive({
				...input,
				definitions: [input.definitions[0], input.definitions[0]],
			}),
		).rejects.toThrow("Duplicate source definition");
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("rejects path components in source definitions before any I/O", async () => {
		const input = options();
		const get = vi.spyOn(input.store, "get");
		for (const id of [
			"../outside",
			"/tmp/secret",
			"child/../../outside",
			"..\\outside",
		]) {
			await expect(
				acquireSourceArchive({
					...input,
					definitions: [{ ...input.definitions[0], id }],
				}),
			).rejects.toThrow();
		}
		expect(get).not.toHaveBeenCalled();
		expect(fetchMock).not.toHaveBeenCalled();
		expect(readdirSync(input.directory)).toEqual([]);
	});

	it("uses bounded retries, an abort deadline, and redacts fetch secrets", async () => {
		const input = options();
		input.definitions = [
			{
				...input.definitions[0],
				url: "https://user:password@example.invalid/data.zip?token=secret",
			},
		];
		fetchMock
			.mockRejectedValueOnce(new Error("temporary"))
			.mockImplementationOnce(async () => new Response("retry succeeded"));
		const archive = await acquireSourceArchive({
			...input,
			attempts: 2,
			timeoutMs: 200,
		});
		expect(fetchMock).toHaveBeenCalledTimes(2);
		expect(fetchMock.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal);
		expect(archive.sources[0].source.url).toBe(
			"https://example.invalid/data.zip",
		);
		fetchMock.mockRejectedValue(
			new Error(`Download failed for ${input.definitions[0].url}`, {
				cause: new Error("password secret"),
			}),
		);
		const failed = acquireSourceArchive({
			...input,
			releaseId: "failed",
			directory: directory(),
			attempts: 1,
		});
		await expect(failed).rejects.toThrow(
			"Unable to retrieve source after 1 attempts: https://example.invalid/data.zip",
		);
		const error = await failed.catch((error: unknown) => error);
		expect(inspect(error, { depth: null })).not.toMatch(
			/user:|password|token=|secret/,
		);
	});

	it.each(["", "not-a-number", "13garbage", "Infinity", "0xd", "1.3e1"])(
		"rejects malformed Content-Length %j without replacing local data",
		async (length) => {
			const input = options();
			const path = join(input.directory, "geonames.zip");
			writeFileSync(path, "previous");
			fetchMock.mockImplementation(
				async () =>
					new Response("archive bytes", {
						headers: { "content-length": length },
					}),
			);
			await expect(
				acquireSourceArchive({ ...input, attempts: 1 }),
			).rejects.toThrow("Unable to retrieve source");
			expect(readFileSync(path, "utf8")).toBe("previous");
			expect(readdirSync(input.directory)).toEqual(["geonames.zip"]);
			expect(input.store.objects.has("runs/test-release/sources.json")).toBe(
				false,
			);
		},
	);

	it("discards a failed transfer and hashes only the successful retry's chunks", async () => {
		const input = options();
		input.definitions = [input.definitions[0]];
		const path = join(input.directory, "geonames.zip");
		writeFileSync(path, "previous");
		const broken = Readable.from(
			(async function* () {
				yield Buffer.from("partial");
				throw new Error("interrupted");
			})(),
		);
		fetchMock.mockResolvedValueOnce({ ok: true, body: Readable.toWeb(broken) });
		const chunks = [Buffer.from([0, 255, 128]), Buffer.from("Montréal")];
		const expected = Buffer.concat(chunks);
		fetchMock.mockImplementationOnce(async () => {
			expect(readFileSync(path, "utf8")).toBe("previous");
			expect(readdirSync(input.directory)).toEqual(["geonames.zip"]);
			return {
				ok: true,
				body: Readable.toWeb(Readable.from(chunks)),
				headers: new Headers({ "content-length": String(expected.length) }),
			};
		});
		const archive = await acquireSourceArchive({ ...input, attempts: 2 });
		expect(fetchMock).toHaveBeenCalledTimes(2);
		expect(broken.destroyed).toBe(true);
		expect(archive.sources[0].source).toMatchObject({
			sha256: createHash("sha256").update(expected).digest("hex"),
			bytes: expected.length,
		});
		expect(readFileSync(path)).toEqual(expected);
	});

	it.each([
		() => new Response("failure", { status: 500 }),
		() => new Response(null),
		() => new Response(""),
		() => new Response("truncated", { headers: { "content-length": "100" } }),
	])("refuses missing, empty or incomplete downloads %#", async (response) => {
		const input = options();
		fetchMock.mockImplementation(async () => response());
		await expect(
			acquireSourceArchive({ ...input, attempts: 1 }),
		).rejects.toThrow("Unable to retrieve source");
		expect(input.store.objects.has("runs/test-release/sources.json")).toBe(
			false,
		);
	});

	it("resumes completed source snapshots after an interrupted intake", async () => {
		const input = options();
		fetchMock
			.mockImplementationOnce(async () => new Response("first snapshot"))
			.mockRejectedValueOnce(new Error("down"));
		await expect(
			acquireSourceArchive({ ...input, attempts: 1 }),
		).rejects.toThrow();
		fetchMock.mockImplementation(async () => new Response("later snapshot"));
		const archive = await acquireSourceArchive(input);
		expect(fetchMock).toHaveBeenCalledTimes(6);
		expect(
			input.store.objects.get(archive.sources[0].key)?.bytes.toString(),
		).toBe("first snapshot");
		expect(
			input.store.objects.get(archive.sources[1].key)?.bytes.toString(),
		).toBe("later snapshot");
	});

	it("rejects request changes and an invalid resumed source ID", async () => {
		const input = options();
		fetchMock
			.mockImplementationOnce(async () => new Response("first"))
			.mockRejectedValueOnce(new Error("down"));
		await expect(
			acquireSourceArchive({ ...input, attempts: 1 }),
		).rejects.toThrow();
		await expect(
			acquireSourceArchive({
				...input,
				definitions: [{ ...input.definitions[0], edition: "changed" }],
			}),
		).rejects.toThrow("Source definitions changed");
		const key = "runs/test-release/intake/geonames.json";
		const entry = JSON.parse(
			input.store.objects.get(key)?.bytes.toString() ?? "",
		);
		entry.source.id = "other";
		entry.key = entry.key.replace("sources/geonames/", "sources/other/");
		input.store.set(key, JSON.stringify(entry));
		await expect(acquireSourceArchive(input)).rejects.toThrow(
			"Stored source ID",
		);
	});

	it.each([-1, 24 * 60 * 60 * 1000 + 1])(
		"rejects an intake outside its time window (%s ms)",
		async (age) => {
			const input = options();
			fetchMock.mockRejectedValueOnce(new Error("down"));
			await expect(
				acquireSourceArchive({ ...input, attempts: 1 }),
			).rejects.toThrow();
			const started = JSON.parse(
				input.store.objects
					.get("runs/test-release/intake.json")
					?.bytes.toString() ?? "",
			).startedAt;
			vi.spyOn(Date, "now").mockReturnValue(Date.parse(started) + age);
			await expect(acquireSourceArchive(input)).rejects.toThrow(
				"24-hour window",
			);
		},
	);

	it("refuses mismatched sealed archives and corrupted replay bytes", async () => {
		const input = options();
		const archive = await acquireSourceArchive(input);
		await expect(
			acquireSourceArchive({
				...input,
				definitions: input.definitions.slice(1),
			}),
		).rejects.toThrow("Archived intake does not match");
		input.store.set("runs/another/sources.json", JSON.stringify(archive));
		await expect(
			acquireSourceArchive({ ...input, releaseId: "another" }),
		).rejects.toThrow("Archived intake does not match");
		input.store.set(archive.sources[0].key, "corrupt");
		await expect(
			replaySourceArchive(input.store, archive, directory()),
		).rejects.toThrow("recorded bytes");
	});

	it("rejects unsafe archive paths and repeated source identities", async () => {
		const archive = await acquireSourceArchive(options());
		const entry = archive.sources[0];
		expect(
			sourceArchiveSchema.safeParse({ ...archive, sources: [entry, entry] })
				.success,
		).toBe(false);
		for (const key of [
			"other/key",
			`sources/${entry.source.id}/${entry.source.sha256}/../escape`,
		]) {
			expect(
				sourceArchiveSchema.safeParse({
					...archive,
					sources: [{ ...entry, key }],
				}).success,
			).toBe(false);
		}
	});

	it("rejects replay source IDs containing path components before restoring files", async () => {
		const archive = await acquireSourceArchive(options());
		const store = new MemoryStore();
		const get = vi.spyOn(store, "get");
		const target = directory();
		const entry = archive.sources[0];
		for (const id of [
			"../outside",
			"/tmp/secret",
			"child/../../outside",
			"..\\outside",
		]) {
			await expect(
				replaySourceArchive(
					store,
					{
						...archive,
						sources: [
							{
								...entry,
								source: { ...entry.source, id },
								key: `sources/${id}/${entry.source.sha256}/data.zip`,
							},
						],
					},
					target,
				),
			).rejects.toThrow();
		}
		expect(get).not.toHaveBeenCalled();
		expect(readdirSync(target)).toEqual([]);
	});
});
