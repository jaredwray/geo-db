import { writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	type ComparedDatabase,
	type Comparison,
	comparisonSchema,
	type QualityPolicy,
} from "@geo-db/contracts";
import { downloadToFile } from "../download.js";
import { hash } from "../publish/records.js";
import { snapshotFile } from "../sources/snapshot.js";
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
/** A different database below this rate is probably damaged or incomplete. The release has its own checks. */
const minimumCountryRate = 0.5;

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

export interface ComparisonInput {
	release: { releaseId: string; path: string };
	/** The text of an approved benchmark file. */
	benchmark: string;
	policy: QualityPolicy;
	/** The files of the providers that need an account. Without a file, the comparison omits the database. */
	geolite2?: string;
	ip2location?: string;
	/** An existing private directory for the other downloads. */
	directory: string;
}

/**
 * Score a release and other databases on the same addresses.
 * `inspect` can read the databases before they close. `otherAddresses` are for `inspect` only.
 */
export async function scoreDatabases<Inspection>(
	input: ComparisonInput,
	otherAddresses: string[],
	inspect: (readers: Record<string, ComparedReader>) => Inspection,
): Promise<{ comparison: Comparison; inspection: Inspection }> {
	const { directory, policy, release } = input;
	const benchmark: { version: string; observations: { ip: string }[] } =
		JSON.parse(input.benchmark);
	const databases: {
		id: ComparedDatabase;
		files: string[];
		reader: ComparedReader;
	}[] = [];
	try {
		const { lookup, close } = openQualityDatabase(release.path);
		databases.push({
			id: "geo-db",
			files: [release.path],
			reader: { version: release.releaseId, lookup, close },
		});
		if (input.geolite2 !== undefined)
			databases.push({
				id: "geolite2",
				files: [input.geolite2],
				reader: await openGeoLite2(input.geolite2),
			});
		if (input.ip2location !== undefined)
			databases.push({
				id: "ip2location",
				files: [input.ip2location],
				reader: openIp2Location(input.ip2location),
			});
		const archives = await Promise.all(
			ipapiUrls.map((url, index) =>
				downloadToFile(url, join(directory, `ipapi-${index}.zip`)),
			),
		);
		databases.push({
			id: "ipapi",
			files: archives,
			reader: await readIpapi(archives, [
				...benchmark.observations.map((row) => row.ip),
				...otherAddresses,
			]),
		});

		const assessedAt = new Date().toISOString();
		const benchmarkSha256 = hash(input.benchmark);
		const evaluate = (
			candidateSha256: string,
			lookup: (ip: string) => Prediction,
		) => {
			const report = evaluateQuality({
				benchmark,
				policy,
				releaseId: release.releaseId,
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
			const segments = evaluate(hashes[0], reader.lookup);
			for (const { scope, metrics } of segments)
				if (
					id !== "geo-db" &&
					scope.kind === "family" &&
					metrics.country.correct <
						metrics.country.eligible * minimumCountryRate
				)
					throw new Error(
						`${id} has the correct country for less than half of the IPv${scope.value} addresses`,
					);
			compared.push({
				id,
				version: reader.version,
				files: hashes,
				segments,
			});
		}
		const comparison = comparisonSchema.parse({
			schemaVersion: "1",
			kind: "database-comparison",
			assessedAt,
			benchmark: { version: benchmark.version, sha256: benchmarkSha256 },
			policyVersion: policy.version,
			databases: compared,
		});
		return {
			comparison,
			inspection: inspect(
				Object.fromEntries(databases.map(({ id, reader }) => [id, reader])),
			),
		};
	} finally {
		for (const { reader } of databases) reader.close();
	}
}

export function saveJson(path: string, value: unknown) {
	writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, { flag: "wx" });
}
