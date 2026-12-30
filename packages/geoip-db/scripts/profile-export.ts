// Explicit integration command. Downloads public upstream data only in the acquire stage.
import { createHash } from "node:crypto";
import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { cpus, totalmem } from "node:os";
import { join, resolve } from "node:path";
import { Readable } from "node:stream";
import type { ReadableStream } from "node:stream/web";
import { exportPublicDatabase } from "../src/export/build.js";
import { writeHashedStream } from "../src/hashed-stream.js";
import { buildPublicSQLite } from "../src/release/sqlite.js";
import {
	releaseSourcesFor,
	sourceArchiveSchema,
} from "../src/sources/archive.js";

const [stage, argument] = process.argv.slice(2);
if (!argument || !["acquire", "sqlite", "export"].includes(stage))
	throw new Error("Usage: pnpm profile:export acquire|sqlite|export DIRECTORY");
const directory = resolve(argument);
mkdirSync(directory, { recursive: true, mode: 0o700 });
const startedAt = new Date().toISOString();
const started = performance.now();
let peakScratchBytes = 0,
	peakProcessTreeRssBytes = 0,
	samples = 0;
function disk(path: string): number {
	return readdirSync(path, { withFileTypes: true }).reduce(
		(sum, entry) =>
			sum +
			(entry.isDirectory()
				? disk(join(path, entry.name))
				: statSync(join(path, entry.name)).size),
		0,
	);
}
function rss(pid: number): number {
	try {
		const status = readFileSync(`/proc/${pid}/status`, "utf8");
		const children = readFileSync(
			`/proc/${pid}/task/${pid}/children`,
			"utf8",
		).trim();
		return (
			Number(status.match(/^VmRSS:\s+(\d+) kB$/m)?.[1] ?? 0) * 1024 +
			(children
				? children
						.split(/\s+/)
						.reduce((sum, child) => sum + rss(Number(child)), 0)
				: 0)
		);
	} catch {
		return 0;
	}
}
function sample() {
	samples++;
	peakProcessTreeRssBytes = Math.max(peakProcessTreeRssBytes, rss(process.pid));
	try {
		peakScratchBytes = Math.max(peakScratchBytes, disk(directory));
	} catch {
		/* Files may disappear between directory and stat calls. */
	}
}
const timer = setInterval(sample, 250);
let failure: string | null = null;
try {
	if (stage === "acquire") {
		if (existsSync(join(directory, "sources.json")))
			throw new Error(
				"Profile source archive already sealed; use a fresh directory for new intake",
			);
		const definitions = releaseSourcesFor(new Date().toISOString());
		const sources = [];
		for (const { format, ...source } of definitions) {
			const response = await fetch(source.url, {
				signal: AbortSignal.timeout(600000),
			});
			if (!response.ok || !response.body)
				throw new Error(`${source.id}: HTTP ${response.status}`);
			const snapshot = await writeHashedStream(
				Readable.fromWeb(response.body as ReadableStream),
				join(directory, source.id),
			);
			const length = response.headers.get("content-length");
			if (length !== null && Number(length) !== snapshot.bytes)
				throw new Error(`Truncated ${source.id}`);
			const retrievedAt = new Date().toISOString();
			const modified = response.headers.get("last-modified");
			sources.push({
				format,
				key: `sources/${source.id}/${snapshot.sha256}/original`,
				source: {
					...source,
					...snapshot,
					retrievedAt,
					checkedAt: retrievedAt,
					lastModified: modified ? new Date(modified).toISOString() : null,
					httpEtag: response.headers.get("etag"),
				},
			});
			console.log(`${source.id}: ${snapshot.bytes} bytes, ${snapshot.sha256}`);
		}
		const archive = sourceArchiveSchema.parse({
			schemaVersion: "1",
			releaseId: `${startedAt.slice(0, 10)}.export-profile`,
			definitionSha256: createHash("sha256")
				.update(JSON.stringify(definitions))
				.digest("hex"),
			createdAt: new Date().toISOString(),
			sources,
		});
		writeFileSync(
			join(directory, "sources.json"),
			`${JSON.stringify(archive, null, 2)}\n`,
			{ flag: "wx" },
		);
	} else {
		const archive = sourceArchiveSchema.parse(
			JSON.parse(readFileSync(join(directory, "sources.json"), "utf8")),
		);
		if (stage === "sqlite") {
			const candidate = await buildPublicSQLite({
				releaseId: archive.releaseId,
				archive,
				files: Object.fromEntries(
					archive.sources.map((entry) => [
						entry.source.id,
						join(directory, entry.source.id),
					]),
				),
				outputPath: join(directory, "canonical.sqlite"),
			});
			writeFileSync(
				join(directory, "candidate.json"),
				`${JSON.stringify(candidate, null, 2)}\n`,
				{ flag: "wx" },
			);
		} else {
			const candidate = JSON.parse(
				readFileSync(join(directory, "candidate.json"), "utf8"),
			);
			const outputDirectory = join(directory, `export-${Date.now()}`);
			const result = await exportPublicDatabase({
				releaseId: archive.releaseId,
				buildEpoch: Math.floor(Date.parse(archive.createdAt) / 1000),
				sqlite: candidate,
				outputDirectory,
			});
			console.log(JSON.stringify({ outputDirectory, result }, null, 2));
		}
	}
} catch (error) {
	failure = error instanceof Error ? error.message : String(error);
	process.exitCode = 1;
	console.error(error);
} finally {
	clearInterval(timer);
	sample();
	const report = {
		stage,
		startedAt,
		completedAt: new Date().toISOString(),
		elapsedMs: performance.now() - started,
		failure,
		peakScratchBytes,
		peakProcessTreeRssBytes,
		samples,
		sampleIntervalMs: 250,
		nodeMaxRssBytes: process.resourceUsage().maxRSS * 1024,
		platform: process.platform,
		arch: process.arch,
		node: process.version,
		goMemoryLimit: process.env.GOMEMLIMIT ?? null,
		cpu: cpus()[0]?.model,
		cpuCount: cpus().length,
		hostMemoryBytes: totalmem(),
	};
	writeFileSync(
		join(directory, `${stage}-profile-${Date.now()}.json`),
		`${JSON.stringify(report, null, 2)}\n`,
	);
	console.log(JSON.stringify(report));
}
