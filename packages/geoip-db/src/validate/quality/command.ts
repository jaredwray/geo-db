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
import { count, identifier, sha256, timestamp } from "@geo-db/contracts";
import { z } from "zod";
import { errorMessage } from "../../errors.js";
import { writeHashedStream } from "../../hashed-stream.js";
import { openQualityDatabase } from "./database.js";
import { evaluateQuality } from "./evaluate.js";
import { renderQualityReport } from "./render.js";
import type { PublicQualityResult } from "./types.js";

export const pinSchema = z.strictObject({
	path: z.string().min(1),
	sha256,
	bytes: count.positive(),
});
export const qualityCommandSchema = z.strictObject({
	releaseId: identifier,
	assessedAt: timestamp,
	candidate: pinSchema,
	benchmark: pinSchema.extend({
		bytes: count.positive().max(128 * 1024 * 1024),
	}),
	policy: pinSchema.extend({ bytes: count.positive().max(1024 * 1024) }),
	baseline: pinSchema.nullable(),
	outputDirectory: z.string().min(1),
});
const failure = (): PublicQualityResult => ({
	schemaVersion: "1",
	kind: "benchmark-quality-error",
	verdict: "fail",
	reason:
		"Quality evaluation could not be completed; consult the private job diagnostics.",
});

/** Trusted offline CLI configuration. Public output is separate from private working copies. */
export async function runQualityReport(
	input: unknown,
	diagnostic: (message: string) => void,
): Promise<PublicQualityResult> {
	const options = qualityCommandSchema.parse(input);
	mkdirSync(options.outputDirectory, { mode: 0o700 });
	let workspace: string | undefined;
	const databases: ReturnType<typeof openQualityDatabase>[] = [];
	let result = failure();
	try {
		workspace = mkdtempSync(join(tmpdir(), "geo-db-quality-"));
		const paths: Record<string, string> = {};
		for (const name of [
			"candidate",
			"benchmark",
			"policy",
			"baseline",
		] as const) {
			const pin = options[name];
			if (pin === null) continue;
			const path = join(workspace, name);
			const actual = await writeHashedStream(createReadStream(pin.path), path);
			if (actual.sha256 !== pin.sha256 || actual.bytes !== pin.bytes)
				throw new Error(`Pinned ${name} digest or size mismatch`);
			paths[name] = path;
		}
		const candidate = openQualityDatabase(paths.candidate);
		databases.push(candidate);
		if (candidate.releaseId !== options.releaseId)
			throw new Error("Candidate release identity mismatch");
		let baseline: ReturnType<typeof openQualityDatabase> | undefined;
		if (options.baseline !== null) {
			baseline = openQualityDatabase(paths.baseline);
			databases.push(baseline);
			if (baseline.releaseId === candidate.releaseId)
				throw new Error("Baseline must be a different release");
		}
		result = evaluateQuality({
			releaseId: options.releaseId,
			assessedAt: options.assessedAt,
			inputs: {
				candidateSha256: options.candidate.sha256,
				benchmarkSha256: options.benchmark.sha256,
				policySha256: options.policy.sha256,
				baselineSha256: options.baseline?.sha256 ?? null,
			},
			benchmark: JSON.parse(readFileSync(paths.benchmark, "utf8")),
			policy: JSON.parse(readFileSync(paths.policy, "utf8")),
			lookup: candidate.lookup,
			baselineLookup: baseline?.lookup,
		});
	} catch (error) {
		diagnostic(errorMessage(error));
		result = failure();
	} finally {
		for (const database of databases) {
			try {
				database.close();
			} catch (error) {
				diagnostic(errorMessage(error));
				result = failure();
			}
		}
		if (workspace !== undefined) {
			try {
				rmSync(workspace, { recursive: true });
			} catch (error) {
				diagnostic(errorMessage(error));
				result = failure();
			}
		}
	}
	writeFileSync(
		join(options.outputDirectory, "quality.html"),
		renderQualityReport(result),
		{ flag: "wx" },
	);
	// JSON is the completion record and is written only after the HTML succeeds.
	writeFileSync(
		join(options.outputDirectory, "quality.json"),
		`${JSON.stringify(result, null, 2)}\n`,
		{ flag: "wx" },
	);
	return result;
}
