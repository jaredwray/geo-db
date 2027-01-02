import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
	latestReleaseSchema,
	releaseValidationPolicySchema,
} from "@geo-db/contracts";
import { z } from "zod";
import { downloadToFile } from "../download.js";
import { importBenchmark } from "../execution/benchmark.js";
import { benchmarkImportSchema } from "../execution/schema.js";
import { downloadLimitsSchema } from "../publish/bundle.js";
import { fetchRelease } from "../publish/download.js";
import { HttpReleaseReader } from "../publish/http.js";
import {
	misplacedSchema,
	testIndependence,
} from "../validate/quality/atlas.js";
import { saveJson, scoreDatabases } from "./score.js";

const optionsSchema = z.strictObject({
	outputDirectory: z.string().min(1),
	geolite2: z.string().min(1).optional(),
	ip2location: z.string().min(1).optional(),
});
/** The comparison uses these settings of the weekly build. */
const settingsSchema = z.object({
	storage: z.object({ origin: z.url() }),
	benchmark: benchmarkImportSchema,
	limits: downloadLimitsSchema,
});

async function downloadRelease(
	settings: z.infer<typeof settingsSchema>,
	directory: string,
) {
	const { origin } = settings.storage;
	const latestPath = join(directory, "latest.json");
	await downloadToFile(new URL("latest.json", origin).href, latestPath);
	const { releaseId, manifestSha256 } = latestReleaseSchema.parse(
		JSON.parse(readFileSync(latestPath, "utf8")),
	);
	const release = await fetchRelease(new HttpReleaseReader(origin), {
		pin: { releaseId, manifestSha256 },
		outputDirectory: directory,
		limits: settings.limits,
	});
	return { releaseId, path: join(release.path, "canonical.sqlite") };
}

/** Compare the current public release with other databases on a new benchmark. */
export async function compareDatabases(
	input: unknown,
	configuration: { settings: unknown; policy: unknown },
) {
	const { outputDirectory: directory, ...files } = optionsSchema.parse(input);
	const settings = settingsSchema.parse(configuration.settings);
	const { quality } = releaseValidationPolicySchema.parse(configuration.policy);
	mkdirSync(directory, { mode: 0o700 });
	const release = await downloadRelease(settings, directory);
	const atlas = join(directory, "atlas");
	const { body } = await importBenchmark(settings.benchmark, {
		version: `atlas-${new Date().toISOString().slice(0, 10)}`,
		outputDirectory: atlas,
	});
	const misplaced = misplacedSchema.parse(
		JSON.parse(readFileSync(join(atlas, "misplaced.json"), "utf8")),
	);
	const { comparison, inspection: independence } = await scoreDatabases(
		{ release, benchmark: body, policy: quality, ...files, directory },
		misplaced.map((row) => row.ip),
		(readers) =>
			Object.fromEntries(
				Object.entries(readers).map(([id, { lookup }]) => [
					id,
					testIndependence(misplaced, lookup),
				]),
			),
	);
	saveJson(join(directory, "independence.json"), independence);
	saveJson(join(directory, "comparison.json"), comparison);
	return { comparison, independence };
}
