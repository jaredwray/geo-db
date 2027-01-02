import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { identifier, timestamp } from "@geo-db/contracts";
import { z } from "zod";
import { errorMessage } from "../errors.js";
import { downloadObject } from "../publish/bundle.js";
import { encode, hash, readRecord, writeExact } from "../publish/records.js";
import type { ObjectStore } from "../release/objects.js";
import {
	approveBenchmark,
	type ImportSummary,
	maximumAnswerAgeMs,
	validForMs,
} from "../validate/quality/atlas.js";
import { runAtlasImport } from "../validate/quality/atlas-command.js";
import {
	type BenchmarkImport,
	type RemotePin,
	remotePinSchema,
} from "./schema.js";

/** The admission has 10 minutes. Keep time for the copy of an earlier benchmark. */
export const importTimeoutMs = 5 * 60_000;
/** This name shows that the rules approved a record, and not a person. */
const rulesReviewer = "atlas-import-rules";
const latestKey = "benchmarks/latest.json";
const latestSchema = z.strictObject({
	schemaVersion: z.literal("1"),
	releaseId: identifier,
	importedAt: timestamp,
	benchmark: remotePinSchema,
});

/** Compare the counts with the rules that the owner approved. */
function findProblems(summary: ImportSummary, rules: BenchmarkImport) {
	const { probes, addresses, observations } = summary;
	const { minimumAddresses, minimumRemovedProbes } = rules;
	const counts: [string, number | undefined, number][] = [
		["addresses", addresses.kept, minimumAddresses.all],
		["IPv4 addresses", observations.family["4"], minimumAddresses.ipv4],
		["IPv6 addresses", observations.family["6"], minimumAddresses.ipv6],
		[
			"home addresses",
			observations.networkType.residential,
			minimumAddresses.residential,
		],
		[
			"data center addresses",
			observations.networkType.hosting,
			minimumAddresses.hosting,
		],
		[
			"percent of the probes",
			Math.floor((100 * probes.kept) / probes.supplied),
			rules.minimumKeptPercent,
		],
		// A filter that finds nothing is possibly broken. Then false locations stay in the benchmark.
		[
			"probes with a GeoIP location",
			probes.removed["geoip-location"],
			minimumRemovedProbes.geoipLocation,
		],
		[
			"probes with an impossible location",
			probes.removed["impossible-location"],
			minimumRemovedProbes.impossibleLocation,
		],
	];
	return counts.flatMap(([label, value = 0, minimum]) =>
		value >= minimum ? [] : [`${label}: ${value}, minimum ${minimum}`],
	);
}

/** Import new records and approve them with the rules that the owner approved. */
export async function importBenchmark(
	rules: BenchmarkImport,
	options: { version: string; outputDirectory: string },
	signal?: AbortSignal,
): Promise<{ body: string; summary: ImportSummary }> {
	const { benchmark, ...summary } = await runAtlasImport(options, { signal });
	const problems = findProblems(summary, rules);
	if (problems.length > 0)
		throw new Error(`The import is not usual: ${problems.join("; ")}`);
	const body = encode(
		approveBenchmark(
			JSON.parse(readFileSync(benchmark.path, "utf8")),
			rulesReviewer,
			summary.importedAt,
		),
	);
	return { body, summary };
}

export interface PreparedBenchmark {
	pin: Omit<RemotePin, "key">;
	/** Call this function after the bucket has the file. A benchmark of an earlier try does not have it. */
	save?: (benchmark: RemotePin) => Promise<void>;
}

/** Import new records. If this is not possible, use the last import that obeyed the rules. */
export async function prepareBenchmark(
	store: ObjectStore,
	rules: BenchmarkImport,
	options: { releaseId: string; directory: string; path: string },
	diagnostic: (message: string) => void,
): Promise<PreparedBenchmark> {
	const { releaseId, path } = options;
	// The request contains the hash of the benchmark. Thus a second try must use the same file.
	const recordKey = `runs/${releaseId}/inputs/benchmark-import.json`;
	const saved = await readRecord(store, recordKey);
	if (saved !== null) {
		const { key, ...pin } = remotePinSchema.parse(
			JSON.parse(saved.text).benchmark,
		);
		await downloadObject(store, key, path, pin, pin.bytes);
		return { pin };
	}
	const saveRecord = async (
		benchmark: RemotePin,
		summary: ImportSummary | null,
	) => {
		await writeExact(
			store,
			recordKey,
			encode({ schemaVersion: "1", benchmark, summary }),
			"absent",
		);
	};
	const controller = new AbortController();
	const timer = setTimeout(
		() => controller.abort(new Error("The import took too much time")),
		importTimeoutMs,
	);
	try {
		const { body, summary } = await importBenchmark(
			rules,
			{
				version: `atlas-${releaseId}`,
				outputDirectory: join(options.directory, "atlas"),
			},
			controller.signal,
		);
		writeFileSync(path, body, { flag: "wx", mode: 0o600 });
		diagnostic(
			`Benchmark import: ${summary.addresses.kept} addresses in ${summary.observations.networks} networks.`,
		);
		return {
			pin: { sha256: hash(body), bytes: Buffer.byteLength(body) },
			save: async (benchmark) => {
				const current = await readRecord(store, latestKey);
				await writeExact(
					store,
					latestKey,
					encode({
						schemaVersion: "1",
						releaseId,
						importedAt: summary.importedAt,
						benchmark,
					}),
					current === null ? "absent" : { etag: current.etag },
				);
				await saveRecord(benchmark, summary);
			},
		};
	} catch (error) {
		const reason = errorMessage(error).replaceAll(/\s+/g, " ");
		const record = await readRecord(store, latestKey);
		if (record === null)
			throw new Error(
				`The benchmark import failed, and no earlier benchmark exists. ${reason}`,
			);
		const latest = latestSchema.parse(JSON.parse(record.text));
		// The oldest record in an import is one day older than the import.
		if (
			Date.now() - Date.parse(latest.importedAt) >=
			validForMs - maximumAnswerAgeMs
		)
			throw new Error(
				`The benchmark import failed, and the benchmark from ${latest.importedAt} is too old. ${reason}`,
			);
		const { key, ...pin } = latest.benchmark;
		await downloadObject(store, key, path, pin, pin.bytes);
		diagnostic(
			`Benchmark warning: This build uses the benchmark from ${latest.importedAt}. ${reason}`,
		);
		return { pin, save: (benchmark) => saveRecord(benchmark, null) };
	} finally {
		clearTimeout(timer);
		// Stop each download that continues after a failure.
		controller.abort();
	}
}
