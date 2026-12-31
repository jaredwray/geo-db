import {
	createReadStream,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { count, identifier, timestamp } from "@geo-db/contracts";
import { z } from "zod";
import { downloadToFile } from "../../download.js";
import { writeHashedStream } from "../../hashed-stream.js";
import { snapshotFile } from "../../sources/snapshot.js";
import {
	answerSchema,
	approveBenchmark,
	type ImportSummary,
	type IndependenceResult,
	importAtlas,
	misplacedSchema,
	type Probe,
	probeSchema,
	testIndependence,
} from "./atlas.js";
import { pinSchema } from "./command.js";
import { openQualityDatabase } from "./database.js";

const api = "https://atlas.ripe.net/api/v2";
/** Each probe asks E-root and F-root for the server name, with IPv4 and with IPv6. */
const measurements = [10304, 10313, 11304, 11313];
const pageSize = 500;
const parallelPages = 4;

const importSchema = z.strictObject({
	version: identifier,
	outputDirectory: z.string().min(1),
});
const approvalSchema = z.strictObject({
	benchmark: pinSchema,
	permission: pinSchema,
	reviewerId: identifier,
	reviewedAt: timestamp,
	outputPath: z.string().min(1),
});
const independenceSchema = z.strictObject({
	database: pinSchema,
	misplaced: pinSchema,
	outputPath: z.string().min(1),
});
const pageSchema = z.object({ count, results: z.array(probeSchema) });

const readJson = (path: string) => JSON.parse(readFileSync(path, "utf8"));
/** The files contain addresses and locations. Only the owner of the job can read them. */
const writePrivate = (path: string, value: unknown) =>
	writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, {
		flag: "wx",
		mode: 0o600,
	});

async function downloadProbes(
	directory: string,
	signal?: AbortSignal,
): Promise<Probe[]> {
	const page = async (number: number) => {
		const path = join(directory, `probes-${number}.json`);
		await downloadToFile(
			`${api}/probes/?status=1&is_public=true&sort=id&page_size=${pageSize}&page=${number}`,
			path,
			{ signal },
		);
		return pageSchema.parse(readJson(path));
	};
	const first = await page(1);
	const probes = [...first.results];
	const pages = Math.ceil(first.count / pageSize);
	for (let start = 2; start <= pages; start += parallelPages) {
		const numbers = Array.from(
			{ length: Math.min(parallelPages, pages - start + 1) },
			(_, index) => start + index,
		);
		for (const next of await Promise.all(numbers.map(page)))
			probes.push(...next.results);
	}
	return probes;
}

async function downloadAnswers(directory: string, signal?: AbortSignal) {
	const files = await Promise.all(
		measurements.map(async (id) => {
			const path = join(directory, `answers-${id}.json`);
			await downloadToFile(`${api}/measurements/${id}/latest/`, path, {
				signal,
			});
			return z.array(answerSchema).parse(readJson(path));
		}),
	);
	return files.flat();
}

/** Download the RIPE Atlas records and write a private, pending benchmark. */
export async function runAtlasImport(
	input: unknown,
	{
		now = () => new Date(),
		signal,
	}: { now?: () => Date; signal?: AbortSignal } = {},
): Promise<ImportSummary & { benchmark: z.infer<typeof pinSchema> }> {
	const options = importSchema.parse(input);
	mkdirSync(options.outputDirectory, { mode: 0o700 });
	const sources = join(options.outputDirectory, "sources");
	mkdirSync(sources);
	const [probes, answers] = await Promise.all([
		downloadProbes(sources, signal),
		downloadAnswers(sources, signal),
	]);
	const result = importAtlas({
		version: options.version,
		importedAt: now().toISOString(),
		probes,
		answers,
	});
	const path = join(options.outputDirectory, "benchmark.json");
	writePrivate(path, result.benchmark);
	writePrivate(
		join(options.outputDirectory, "misplaced.json"),
		result.misplaced,
	);
	const { sha256, bytes } = await snapshotFile(path);
	const summary = { ...result.summary, benchmark: { path, sha256, bytes } };
	writePrivate(join(options.outputDirectory, "summary.json"), summary);
	return summary;
}

/** Copy each pinned file. Then a later change of the original file has no effect. */
async function withPinned<T>(
	pins: Record<string, z.infer<typeof pinSchema>>,
	use: (paths: Record<string, string>) => T,
): Promise<T> {
	const workspace = mkdtempSync(join(tmpdir(), "geo-db-atlas-"));
	try {
		const paths: Record<string, string> = {};
		for (const [name, pin] of Object.entries(pins)) {
			paths[name] = join(workspace, name);
			const actual = await writeHashedStream(
				createReadStream(pin.path),
				paths[name],
			);
			if (actual.sha256 !== pin.sha256 || actual.bytes !== pin.bytes)
				throw new Error(`Pinned ${name} digest or size mismatch`);
		}
		return use(paths);
	} finally {
		rmSync(workspace, { recursive: true });
	}
}

/** The approval needs the saved permission of the RIPE NCC. */
export async function runBenchmarkApproval(input: unknown) {
	const options = approvalSchema.parse(input);
	await withPinned(
		{ benchmark: options.benchmark, permission: options.permission },
		(paths) =>
			writePrivate(
				options.outputPath,
				approveBenchmark(
					readJson(paths.benchmark),
					options.reviewerId,
					options.reviewedAt,
				),
			),
	);
	const { sha256, bytes } = await snapshotFile(options.outputPath);
	return { path: options.outputPath, sha256, bytes };
}

export async function runIndependenceTest(input: unknown): Promise<{
	releaseId: string;
	misplacedSha256: string;
	all: IndependenceResult;
	farMisplaced: IndependenceResult;
}> {
	const options = independenceSchema.parse(input);
	const result = await withPinned(
		{ database: options.database, misplaced: options.misplaced },
		(paths) => {
			const database = openQualityDatabase(paths.database);
			try {
				return {
					releaseId: database.releaseId,
					misplacedSha256: options.misplaced.sha256,
					...testIndependence(
						misplacedSchema.parse(readJson(paths.misplaced)),
						database.lookup,
					),
				};
			} finally {
				database.close();
			}
		},
	);
	writePrivate(options.outputPath, result);
	return result;
}
