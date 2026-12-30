import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { z } from "zod";
import {
	assertEqual,
	type ReleaseReader,
	readReleaseBundle,
	type releasePinSchema,
} from "../publish/bundle.js";
import { publicDetailsSchema } from "./schema.js";

/** Verify public metadata only; downloading database bytes remains the consumer's job. */
export async function readPublicReport(
	store: ReleaseReader,
	pin: z.infer<typeof releasePinSchema>,
	directory: string,
) {
	const bundle = await readReleaseBundle(store, pin, directory, 5 * 1024 ** 2);
	const details = publicDetailsSchema.parse(
		JSON.parse(
			readFileSync(join(directory, "validation-details.json"), "utf8"),
		),
	);
	const { quality } = details;
	assertEqual(
		[
			quality.releaseId,
			quality.assessedAt,
			quality.inputs.candidateSha256,
			quality.inputs.benchmarkSha256,
			quality.accuracyStatus,
			quality.verdict,
		],
		[
			bundle.manifest.releaseId,
			bundle.report.createdAt,
			bundle.manifest.candidateSha256,
			bundle.report.benchmarkSha256,
			bundle.report.accuracyStatus,
			"pass",
		],
		"public benchmark report",
	);
	const all = quality.segments.filter(
		(segment) => segment.scope.kind === "all",
	);
	assertEqual(all.length, 1, "one overall quality segment");
	assertEqual(
		all[0].current.samples,
		quality.selection.selected,
		"selected quality sample",
	);
	assertEqual(
		{
			eligible: all[0].current.metrics.lookup.eligible,
			found: all[0].current.metrics.lookup.found,
		},
		bundle.report.coverage,
		"public sample coverage",
	);
	for (const field of ["country", "region", "city"] as const)
		assertEqual(
			{
				eligible: all[0].current.metrics[field].eligible,
				correct: all[0].current.metrics[field].correct,
			},
			bundle.report.accuracy[field],
			`public ${field} accuracy`,
		);
	return {
		pin,
		manifest: bundle.manifest,
		report: bundle.report,
		details,
		buildMetrics: bundle.details.buildMetrics,
	};
}
export type PublicReport = Awaited<ReturnType<typeof readPublicReport>>;
