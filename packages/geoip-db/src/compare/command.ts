import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	type ComparedDatabase,
	type Comparison,
	comparisonSchema,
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
import { hash } from "../publish/records.js";
import { snapshotFile } from "../sources/snapshot.js";
import {
	type IndependenceResult,
	misplacedSchema,
	testIndependence,
} from "../validate/quality/atlas.js";
import { openQualityDatabase } from "../validate/quality/database.js";
import { evaluateQuality } from "../validate/quality/evaluate.js";
import type { Prediction, QualityReport } from "../validate/quality/types.js";
import { digestJson } from "../validate/release/sources.js";
import {
	type ComparedReader,
	openGeoLite2,
	openIp2Location,
	readIpapi,
} from "./databases.js";

const optionsSchema = z.strictObject({
	outputDirectory: z.string().min(1),
	/** The files of the providers that need an account. Without a file, the comparison omits the database. */
	geolite2: z.string().min(1).optional(),
	ip2location: z.string().min(1).optional(),
});
/** The comparison uses these settings of the weekly build. */
const settingsSchema = z.object({
	storage: z.object({ origin: z.url() }),
	benchmark: benchmarkImportSchema,
	limits: downloadLimitsSchema,
});
const ipapiUrls = [4, 6].map(
	(family) => `https://ipapi.is/data/geolocationDatabaseIPv${family}.csv.zip`,
);
/** Quality limits apply to a release. They do not apply to a comparison. */
const requiredChecks = [
	"benchmark-kind",
	"benchmark-time",
	"policy-review",
	"policy-time",
	"evidence-completeness",
];

function comparedSegments({ segments }: QualityReport) {
	return segments
		.filter(({ scope, current }) => scope.kind !== "country" && current.samples)
		.map(({ scope, current: { samples, networks, metrics } }) => {
			const metric = (key: "country" | "within50km" | "within100km") => {
				const { eligible, correct, interval95 } = metrics[key];
				return { eligible, correct, interval95 };
			};
			return {
				scope,
				samples,
				networks,
				metrics: {
					country: metric("country"),
					within50km: metric("within50km"),
					within100km: metric("within100km"),
				},
			};
		});
}

async function openRelease(
	settings: z.infer<typeof settingsSchema>,
	directory: string,
): Promise<{ path: string; reader: ComparedReader }> {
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
	const path = join(release.path, "canonical.sqlite");
	const database = openQualityDatabase(path);
	return {
		path,
		reader: {
			version: releaseId,
			lookup: database.lookup,
			close: database.close,
		},
	};
}

/** Compare the current release with other databases. All databases get the same addresses. */
export async function compareDatabases(
	input: unknown,
	configuration: { settings: unknown; policy: unknown },
): Promise<{
	comparison: Comparison;
	independence: Record<
		string,
		{ all: IndependenceResult; farMisplaced: IndependenceResult }
	>;
}> {
	const options = optionsSchema.parse(input);
	const settings = settingsSchema.parse(configuration.settings);
	const policy = releaseValidationPolicySchema.parse(
		configuration.policy,
	).quality;
	const directory = options.outputDirectory;
	mkdirSync(directory, { mode: 0o700 });
	const databases: {
		id: ComparedDatabase;
		files: string[];
		reader: ComparedReader;
	}[] = [];
	try {
		const release = await openRelease(settings, directory);
		databases.push({
			id: "geo-db",
			files: [release.path],
			reader: release.reader,
		});
		const atlas = join(directory, "atlas");
		const { body, summary } = await importBenchmark(settings.benchmark, {
			version: `atlas-${new Date().toISOString().slice(0, 10)}`,
			outputDirectory: atlas,
		});
		const benchmark: { observations: { ip: string }[] } = JSON.parse(body);
		const misplaced = misplacedSchema.parse(
			JSON.parse(readFileSync(join(atlas, "misplaced.json"), "utf8")),
		);
		if (options.geolite2 !== undefined)
			databases.push({
				id: "geolite2",
				files: [options.geolite2],
				reader: await openGeoLite2(options.geolite2),
			});
		if (options.ip2location !== undefined)
			databases.push({
				id: "ip2location",
				files: [options.ip2location],
				reader: openIp2Location(options.ip2location),
			});
		const archives = await Promise.all(
			ipapiUrls.map((url, index) =>
				downloadToFile(url, join(directory, `ipapi-${index}.zip`)),
			),
		);
		databases.push({
			id: "ipapi",
			files: archives,
			reader: await readIpapi(
				archives,
				[...benchmark.observations, ...misplaced].map((row) => row.ip),
			),
		});

		const assessedAt = new Date().toISOString();
		const benchmarkSha256 = hash(body);
		const evaluate = (
			candidateSha256: string,
			lookup: (ip: string) => Prediction,
		) => {
			const report = evaluateQuality({
				benchmark,
				policy,
				releaseId: databases[0].reader.version,
				assessedAt,
				inputs: {
					candidateSha256,
					benchmarkSha256,
					policySha256: digestJson(policy),
					baselineSha256: null,
				},
				lookup,
			});
			for (const check of report.checks)
				if (requiredChecks.includes(check.id) && check.status !== "pass")
					throw new Error(`${check.id}: ${check.reason}`);
			return comparedSegments(report);
		};
		const compared = [];
		for (const { id, files, reader } of databases) {
			const hashes = await Promise.all(
				files.map(async (file) => (await snapshotFile(file)).sha256),
			);
			compared.push({
				id,
				version: reader.version,
				files: hashes,
				segments: evaluate(hashes[0], reader.lookup),
			});
		}
		const comparison = comparisonSchema.parse({
			schemaVersion: "1",
			kind: "database-comparison",
			assessedAt,
			benchmark: { version: summary.version, sha256: benchmarkSha256 },
			policyVersion: policy.version,
			databases: compared,
		});
		const independence = Object.fromEntries(
			databases.map(({ id, reader }) => [
				id,
				testIndependence(misplaced, reader.lookup),
			]),
		);
		for (const [name, value] of Object.entries({ independence, comparison }))
			writeFileSync(
				join(directory, `${name}.json`),
				`${JSON.stringify(value, null, 2)}\n`,
				{ flag: "wx" },
			);
		return { comparison, independence };
	} finally {
		for (const { reader } of databases) reader.close();
	}
}
