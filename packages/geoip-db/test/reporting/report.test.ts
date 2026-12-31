import {
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	expect,
	it,
	vi,
} from "vitest";
import { hash } from "../../src/publish/records.js";
import { buildReleaseReports } from "../../src/reporting/build.js";
import { readPublicReport } from "../../src/reporting/read.js";
import {
	archivedRelease,
	renderReleasePage,
	renderReportIndex,
} from "../../src/reporting/render.js";
import { commit, type Fixture, releaseFixture } from "../publish/fixture.js";
import { MemoryStore } from "../release/memory-store.js";
import { skipAccuracy } from "../validate/release/fixtures.js";

vi.mock("node:fs", async (importOriginal) => {
	const actual = await importOriginal<typeof import("node:fs")>();
	return { ...actual, rmSync: vi.fn(actual.rmSync) };
});
afterEach(() => {
	vi.mocked(rmSync).mockRestore();
	vi.restoreAllMocks();
});

let root: string, directory: string, seed: Fixture, fixture: Fixture;
beforeAll(async () => {
	root = mkdtempSync(join(tmpdir(), "public-report-"));
	const path = join(root, "seed");
	mkdirSync(path);
	seed = await releaseFixture(path);
});
beforeEach(() => {
	directory = mkdtempSync(join(root, "case-"));
	fixture = {
		...seed,
		manifest: structuredClone(seed.manifest),
		report: structuredClone(seed.report),
		details: structuredClone(seed.details),
		store: new MemoryStore(),
	};
	for (const [key, value] of seed.store.objects)
		fixture.store.set(key, value.bytes);
});
afterAll(() => rmSync(root, { recursive: true, force: true }));
const options = () => ({
	origin: "https://releases.example/",
	releases: [commit(fixture)],
	featuredReleaseId: fixture.manifest.releaseId,
	outputDirectory: directory,
});
const read = () => readPublicReport(fixture.store, commit(fixture), directory);

it("creates a deterministic report snapshot with checksum-bound downloads, aggregate evidence, sources and no database transfer", async () => {
	const get = vi.spyOn(fixture.store, "get");
	const result = await buildReleaseReports(fixture.store, options());
	expect(result.releases).toBe(1);
	const index = JSON.parse(
		readFileSync(join(result.path, "index.json"), "utf8"),
	);
	const pagePath = join(result.path, index.releases[0].path);
	const html = readFileSync(join(pagePath, "index.html"), "utf8");
	expect(html).toContain("City MMDB");
	expect(html).toContain("Independent benchmark results");
	expect(html).toContain(
		'<strong>We tested this release against known locations.</strong> <a href="#accuracy">',
	);
	expect(html).toContain('id="accuracy"');
	expect(html).toContain("IPv4 locations");
	expect(html).toContain(fixture.manifest.artifacts.cityMmdb.sha256);
	expect(html).toContain(fixture.manifest.sources[0].attribution);
	expect(html).toContain("baseline");
	expect(html.toLowerCase()).toContain("registration");
	expect(html).toContain('href="../../report.css"');
	const json = JSON.parse(readFileSync(join(pagePath, "report.json"), "utf8"));
	expect(json.details.quality.selection).toEqual(
		fixture.details.quality?.selection,
	);
	expect(json).not.toHaveProperty("observations");
	for (const artifact of Object.values(fixture.manifest.artifacts))
		expect(get).not.toHaveBeenCalledWith(artifact.objectKey);
	const snapshot = readFileSync(join(result.path, "snapshot.json"), "utf8");
	expect(hash(snapshot)).toBe(result.snapshotSha256);
	for (const file of JSON.parse(snapshot).files) {
		const bytes = readFileSync(join(result.path, file.path));
		expect(hash(bytes)).toBe(file.sha256);
		expect(bytes.length).toBe(file.bytes);
	}
	expect(readdirSync(realpathSync(result.path))).not.toContain(".metadata-");
	await expect(buildReleaseReports(fixture.store, options())).rejects.toThrow(
		"EEXIST",
	);
	expect(readFileSync(join(result.path, "snapshot.json"), "utf8")).toBe(
		snapshot,
	);
	expect(readdirSync(directory)).toHaveLength(2);
});

it("builds an offline empty state without inventing a published release", async () => {
	const get = vi.spyOn(fixture.store, "get");
	const result = await buildReleaseReports(fixture.store, {
		...options(),
		releases: [],
		featuredReleaseId: null,
	});
	expect(readFileSync(join(result.path, "index.html"), "utf8")).toContain(
		"No releases yet.",
	);
	expect(result.releases).toBe(0);
	expect(get).not.toHaveBeenCalled();
});

it("orders retained releases by workflow identity and permits an archive with no featured release", async () => {
	const previousPath = join(directory, "previous");
	mkdirSync(previousPath);
	const previous = await releaseFixture(previousPath, "2026-09-19");
	const previousPin = commit(previous);
	for (const [key, value] of previous.store.objects)
		fixture.store.set(key, value.bytes);
	fixture.report.checks.push({
		id: "optional-diagnostic",
		required: false,
		status: "incomplete",
		reason: "Not a release gate",
	});
	const config = options();
	config.releases.unshift(previousPin);
	const result = await buildReleaseReports(fixture.store, {
		...config,
		featuredReleaseId: null,
	});
	const index = JSON.parse(
		readFileSync(join(result.path, "index.json"), "utf8"),
	);
	expect(
		index.releases.map((row: { releaseId: string }) => row.releaseId),
	).toEqual([fixture.manifest.releaseId, previous.manifest.releaseId]);
	expect(readFileSync(join(result.path, "index.html"), "utf8")).not.toContain(
		" · Selected",
	);
	expect(
		readFileSync(
			join(result.path, index.releases[0].path, "index.html"),
			"utf8",
		),
	).toContain("incomplete (optional)");
});

it("keeps the prior complete snapshot when a later generation cannot verify its configured pins", async () => {
	const config = options();
	const first = await buildReleaseReports(fixture.store, config);
	const bytes = readFileSync(join(first.path, "index.json"));
	fixture.store.objects.delete(fixture.manifest.notices.objectKey);
	await expect(buildReleaseReports(fixture.store, config)).rejects.toThrow(
		"missing",
	);
	expect(readFileSync(join(first.path, "index.json"))).toEqual(bytes);
	expect(readdirSync(directory)).toHaveLength(2);
});

it("installs one complete winner when two identical report snapshots race", async () => {
	const config = options();
	const results = await Promise.allSettled([
		buildReleaseReports(fixture.store, config),
		buildReleaseReports(fixture.store, config),
	]);
	expect(
		results.filter((result) => result.status === "fulfilled"),
	).toHaveLength(1);
	expect(results.filter((result) => result.status === "rejected")).toHaveLength(
		1,
	);
	expect(readdirSync(directory)).toHaveLength(2);
});

it.each(["missing", "corrupt", "private-quality"])(
	"leaves no published snapshot for %s metadata",
	async (kind) => {
		const config = options();
		if (kind === "missing")
			fixture.store.objects.delete(
				`releases/${fixture.manifest.releaseId}/manifest.json`,
			);
		if (kind === "corrupt")
			fixture.store.set(fixture.manifest.verification.artifact.objectKey, "{}");
		if (kind === "private-quality") {
			Object.assign(fixture.details.quality as object, {
				observations: [{ ip: "private-address" }],
			});
			config.releases = [commit(fixture)];
		}
		await expect(buildReleaseReports(fixture.store, config)).rejects.toThrow();
		expect(readdirSync(directory)).toEqual([]);
	},
);

it.each(["duplicates", "featured", "origin"])(
	"rejects invalid %s configuration before reading storage",
	async (kind) => {
		const config = options();
		if (kind === "duplicates") config.releases.push(config.releases[0]);
		if (kind === "featured") config.featuredReleaseId = "not-configured";
		if (kind === "origin") config.origin = "http://insecure.example/";
		const get = vi.spyOn(fixture.store, "get");
		await expect(buildReleaseReports(fixture.store, config)).rejects.toThrow();
		expect(get).not.toHaveBeenCalled();
		expect(readdirSync(directory)).toEqual([]);
	},
);

it("selects only allowlisted aggregate fields and escapes public text", async () => {
	Object.assign(fixture.details, { diagnostic: "PRIVATE-RAW-OBSERVATION" });
	const quality = fixture.details.quality;
	if (!quality) throw new Error("fixture quality missing");
	quality.methodology.selection = '<img src=x onerror="alert(1)">';
	const report = await read();
	expect(JSON.stringify(report)).not.toContain("PRIVATE-RAW-OBSERVATION");
	const html = renderReleasePage(report, "https://mirror.example/prefix/");
	expect(html).toContain('<section tabindex="0">');
	expect(html).not.toContain("<section>");
	expect(html).not.toContain("<img src=x");
	expect(html).toContain("&lt;img src=x");
	expect(html).toContain(
		`https://mirror.example/prefix/${fixture.manifest.artifacts.cityMmdb.objectKey}`,
	);
	expect(html).not.toContain(
		`href="${fixture.manifest.artifacts.cityMmdb.url}"`,
	);
});

it.each([
	[999_000_000, "999 MB"],
	[1_000_000_000, "1 GB"],
])("shows a download of %i bytes as %s", async (bytes, size) => {
	const report = await read();
	report.manifest.artifacts.cityMmdb.bytes = bytes;
	expect(renderReleasePage(report, "https://releases.example/")).toContain(
		`City MMDB</a></th><td>${size}</td>`,
	);
});

it("escapes archive links, identifiers, timestamps and provenance at the rendering boundary", async () => {
	const report = await read();
	const hostile = '<img src=x onerror="alert(1)">';
	report.pin.releaseId = hostile;
	report.pin.manifestSha256 = hostile;
	report.manifest.releaseId = hostile;
	report.details.baselineReleaseId = hostile;
	report.manifest.order.createdAt = hostile;
	report.report.createdAt = hostile;
	Object.assign(report.manifest.build, {
		commit: hostile,
		lockfileSha256: hostile,
		configSha256: hostile,
		sqliteSchemaVersion: hostile,
		mmdbSchemaVersion: hostile,
		exporterVersion: hostile,
	});
	for (const html of [
		renderReleasePage(report, "https://releases.example/"),
		renderReportIndex([archivedRelease(report)], null),
		renderReportIndex([archivedRelease(report)], null, hostile),
	]) {
		expect(html).not.toContain(hostile);
		expect(html).toContain("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;");
	}
});

it("has a script only if the site gives a theme", async () => {
	const report = await read();
	const origin = "https://releases.example/";
	const theme = { control: "<i>control</i>", script: "/theme.js" };
	for (const html of [
		renderReleasePage(report, origin),
		renderReportIndex([], null),
	]) {
		expect(html).not.toContain("<script");
		expect(html).not.toContain("script-src");
	}
	for (const html of [
		renderReleasePage(report, origin, theme),
		renderReportIndex([], null, undefined, theme),
	]) {
		expect(html).toContain('<script src="/theme.js"></script>');
		expect(html).toContain(
			"script-src 'self' https://static.cloudflareinsights.com; connect-src 'self'; ",
		);
		expect(html).toContain("<i>control</i></header>");
	}
});

it("describes the archive as its builder chose it", async () => {
	const report = await read();
	expect(renderReportIndex([archivedRelease(report)], null)).toContain(
		"<p>This page shows selected releases. New releases won’t appear here automatically.</p>",
	);
	const html = renderReportIndex(
		[archivedRelease(report)],
		null,
		"Every published release stays listed.",
	);
	expect(html).toContain("<p>Every published release stays listed.</p>");
	expect(html).not.toContain("selected releases");
});

it("labels a verified release without an accuracy measurement and shows no result table", async () => {
	const path = join(directory, "unmeasured");
	mkdirSync(path);
	const release = await releaseFixture(path, undefined, skipAccuracy);
	const report = await readPublicReport(
		release.store,
		commit(release),
		directory,
	);
	expect(report.report.verdict).toBe("pass");
	const html = renderReleasePage(report, "https://releases.example/");
	expect(html).toContain(
		"<strong>We did not measure location accuracy for this release.</strong>",
	);
	expect(html).toContain(
		"We checked the sources, file formats and file integrity.",
	);
	expect(html).toContain("<h2>Accuracy not measured</h2>");
	expect(html).toContain("accuracy-not-measured");
	expect(html).toContain(
		"We did not compare this release with an earlier release.",
	);
	expect(html).toContain("<summary>Missing values</summary>");
	expect(html).not.toContain('href="#accuracy"');
	expect(html).not.toContain("Independent benchmark results");
	expect(html).not.toContain("95% interval");
	expect(renderReportIndex([archivedRelease(report)], null)).toContain(
		"<td>Passed</td><td>Not measured</td>",
	);
	expect(renderReportIndex([archivedRelease(await read())], null)).toContain(
		"<td>Passed</td><td>Measured</td>",
	);
});

it("fails before publication if metadata cleanup fails after a successful read", async () => {
	const cleanupError = new Error("metadata cleanup denied");
	vi.mocked(rmSync).mockImplementationOnce(() => {
		throw cleanupError;
	});
	await expect(buildReleaseReports(fixture.store, options())).rejects.toBe(
		cleanupError,
	);
	expect(readdirSync(directory)).toEqual([]);
});

it.each([false, true])(
	"preserves verification and cleanup failures together (outer cleanup also fails: %s)",
	async (outerFails) => {
		const primary = new Error("metadata fetch failed");
		const cleanupError = new Error("metadata cleanup denied");
		const outerError = new Error("staging cleanup denied");
		vi.spyOn(fixture.store, "get").mockRejectedValue(primary);
		vi.mocked(rmSync).mockImplementationOnce(() => {
			throw cleanupError;
		});
		if (outerFails)
			vi.mocked(rmSync).mockImplementationOnce(() => {
				throw outerError;
			});
		const result = await Promise.allSettled([
			buildReleaseReports(fixture.store, options()),
		]);
		expect(result[0].status).toBe("rejected");
		if (result[0].status !== "rejected") throw new Error("expected failure");
		const error = result[0].reason;
		expect(error).toBeInstanceOf(AggregateError);
		if (outerFails) {
			expect(error.errors[0].errors).toEqual([primary, cleanupError]);
			expect(error.errors[1]).toBe(outerError);
		} else {
			expect(error.errors).toEqual([primary, cleanupError]);
			expect(readdirSync(directory)).toEqual([]);
		}
		expect(
			readdirSync(directory).every((name) => name.startsWith(".reports-")),
		).toBe(true);
	},
);

it.each([
	"release",
	"time",
	"candidate",
	"benchmark",
	"accuracy-status",
	"sample",
	"no-overall",
	"duplicate-overall",
	"coverage",
	"accuracy",
])(
	"rejects inconsistent public %s evidence even when bytes are repinned",
	async (kind) => {
		const quality = fixture.details.quality;
		if (!quality) throw new Error("fixture quality missing");
		if (kind === "release") quality.releaseId = "other";
		if (kind === "time") quality.assessedAt = "2026-09-19T00:00:00Z";
		if (kind === "candidate") quality.inputs.candidateSha256 = "0".repeat(64);
		if (kind === "benchmark") quality.inputs.benchmarkSha256 = "0".repeat(64);
		if (kind === "accuracy-status") quality.accuracyStatus = "not-measured";
		if (kind === "sample") {
			quality.selection.selected--;
			quality.selection.supplied--;
		}
		if (kind === "no-overall")
			quality.segments = quality.segments.filter(
				(row) => row.scope.kind !== "all",
			);
		if (kind === "duplicate-overall")
			quality.segments.push(quality.segments[0]);
		if (kind === "coverage") fixture.report.coverage.found--;
		if (kind === "accuracy") fixture.report.accuracy.country.correct--;
		await expect(read()).rejects.toThrow();
	},
);
