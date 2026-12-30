import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { AddressNotFoundError, Reader } from "@maxmind/geoip2-node";
import Database from "better-sqlite3";
import dotenv from "dotenv";
import { toUint32 } from "../src/ip/ipv4.js";
import { to16ByteBEBuffer } from "../src/ip/ipv6.js";
import type { GroundTruth, LookupResult } from "../src/validate/compare.js";
import {
	compareAgainstTruth,
	compareRecords,
} from "../src/validate/compare.js";
import {
	type AiField,
	type BatchInput,
	type GroundTruthBatchInput,
	validateAllDisagreements,
	validateAllGroundTruth,
} from "../src/validate/ai-disagreement.js";
import { type Ip2Reader, openIp2Reader } from "../src/validate/ip2location.js";
import { getCuratedSamples } from "../src/validate/ip-samples.js";
import {
	createR2Client,
	ensureGeoipDb,
	ensureMaxmindDb,
} from "../src/validate/r2-download.js";
import {
	buildReport,
	type GroundTruthDbStats,
	type GroundTruthStats,
} from "../src/validate/report.js";

import { runValidationCommand } from "../src/validate/command.js";

function emptyDbStats(): GroundTruthDbStats {
	return {
		countryMatches: 0,
		countryTotal: 0,
		regionMatches: 0,
		regionTotal: 0,
		cityMatches: 0,
		cityTotal: 0,
	};
}

interface CityMismatch {
	candidate: string;
	truth: string;
}

function accumulateGroundTruth(
	stats: GroundTruthDbStats,
	result: LookupResult | undefined,
	truth: GroundTruth,
	cityMismatches: CityMismatch[],
): void {
	const match = compareAgainstTruth(result, truth);
	if (match.hasCountry) {
		stats.countryTotal++;
		if (match.country) {
			stats.countryMatches++;
		}
	}

	if (match.hasRegion) {
		stats.regionTotal++;
		if (match.region) {
			stats.regionMatches++;
		}
	}

	if (match.hasCity) {
		stats.cityTotal++;
		if (match.city) {
			stats.cityMatches++;
		} else if (result?.city && truth.city) {
			// Track the mismatched pair so we can semantically re-validate it later
			cityMismatches.push({ candidate: result.city, truth: truth.city });
		}
	}
}

dotenv.config({ quiet: true });

const { values } = parseArgs({
	options: {
		"mmdb-path": { type: "string", default: "" },
		db: { type: "string", default: "" },
		output: { type: "string", default: "" },
		"distance-threshold": { type: "string", default: "100" },
		verbose: { type: "boolean", default: false },
		"no-download": { type: "boolean", default: false },
		"no-ai": { type: "boolean", default: false },
	},
});

const DATA_DIR = path.resolve(import.meta.dirname, "../data");

function findLatestLocalDb(dir: string): string | undefined {
	let files: string[];
	try {
		files = readdirSync(dir).filter((f) => f.match(/^geoip-.*\.db$/));
	} catch {
		return undefined;
	}

	if (files.length === 0) {
		return undefined;
	}

	files.sort();
	return path.join(dir, files[files.length - 1]);
}

function hasR2Credentials(): boolean {
	return !!(process.env.R2_ACCESS_KEY_ID && process.env.R2_SECRET_ACCESS_KEY);
}

async function resolveDbPath(): Promise<string> {
	if (values.db) {
		return path.resolve(values.db);
	}

	const localDb = findLatestLocalDb(DATA_DIR);
	if (localDb) {
		return localDb;
	}

	if (values["no-download"] || !hasR2Credentials()) {
		throw new Error(
			"No geoip-*.db found in data/. Set R2_ACCESS_KEY_ID and R2_SECRET_ACCESS_KEY to auto-download, or pass --db <path>.",
		);
	}

	console.log("No local geoip DB found — downloading latest from R2...");
	const client = createR2Client({
		accessKeyId: process.env.R2_ACCESS_KEY_ID!,
		secretAccessKey: process.env.R2_SECRET_ACCESS_KEY!,
		endpoint: process.env.R2_ENDPOINT,
		bucket: process.env.R2_BUCKET,
	});
	return ensureGeoipDb(client, DATA_DIR, process.env.R2_BUCKET);
}

async function resolveMmdbPath(): Promise<string> {
	if (values["mmdb-path"]) {
		return path.resolve(values["mmdb-path"]);
	}

	const localPath = path.join(DATA_DIR, "GeoIP2-City.mmdb");
	if (existsSync(localPath)) {
		return localPath;
	}

	if (values["no-download"] || !hasR2Credentials()) {
		throw new Error(
			"No GeoIP2-City.mmdb found in data/. Set R2_ACCESS_KEY_ID and R2_SECRET_ACCESS_KEY to auto-download, or pass --mmdb-path <path>.",
		);
	}

	console.log("No local MaxMind DB found — downloading from R2...");
	const client = createR2Client({
		accessKeyId: process.env.R2_ACCESS_KEY_ID!,
		secretAccessKey: process.env.R2_SECRET_ACCESS_KEY!,
		endpoint: process.env.R2_ENDPOINT,
		bucket: process.env.R2_BUCKET,
	});
	return ensureMaxmindDb(client, DATA_DIR, process.env.R2_BUCKET);
}

async function main(dbPath: string, mmdbPath: string) {
	const distanceThreshold = Number(values["distance-threshold"]);
	if (!Number.isFinite(distanceThreshold) || distanceThreshold < 0) {
		throw new Error("distance-threshold must be a finite nonnegative number");
	}

	const ip2BinPath = path.join(DATA_DIR, "IP2LOCATION-LITE-DB11.BIN");
	if (!existsSync(ip2BinPath)) {
		throw new Error(
			`IP2Location BIN file not found: ${ip2BinPath}\n` +
				"Download IP2LOCATION-LITE-DB11.BIN from https://lite.ip2location.com\n" +
				"and place it in packages/geoip-db/data/",
		);
	}

	console.log(`Opening geo-db:  ${dbPath}`);
	console.log(`Opening MaxMind: ${mmdbPath}`);
	console.log(`Opening IP2:     ${ip2BinPath}`);

	const db = new Database(dbPath, { readonly: true });
	let ip2Reader: Ip2Reader | undefined;
	try {
		const reader = await Reader.open(mmdbPath);
		ip2Reader = openIp2Reader(ip2BinPath);

		const v4Query =
			'SELECT country, region, city, cityAliases, postalCode, lat, lng, timezone, geonameId, asn, asnOrg, asnCountry, networkType, locationConfidence FROM geoip_v4_ranges WHERE start <= ? AND "end" >= ? LIMIT 1';
		const v6Query =
			"SELECT country, region, city, cityAliases, postalCode, lat, lng, timezone, geonameId, asn, asnOrg, asnCountry, networkType, locationConfidence FROM geoip_v6_ranges WHERE startBin <= ? AND endBin >= ? LIMIT 1";

		const v4Stmt = db.prepare(v4Query);
		const v6Stmt = db.prepare(v6Query);

		const samples = getCuratedSamples();
		console.log(
			`Testing ${samples.length} curated IPs with known location...\n`,
		);

		const results = [];
		const groundTruthStats: GroundTruthStats = {
			totalSamples: 0,
			custom: emptyDbStats(),
			maxmind: emptyDbStats(),
			ip2: emptyDbStats(),
		};
		const customCityMismatches: CityMismatch[] = [];
		const maxmindCityMismatches: CityMismatch[] = [];
		const ip2CityMismatches: CityMismatch[] = [];

		for (const sample of samples) {
			// Lookup in custom DB
			let customResult: LookupResult | undefined;
			try {
				if (sample.version === 4) {
					const n = toUint32(sample.ip);
					const row = v4Stmt.get(n, n) as
						| (LookupResult & { cityAliases?: string })
						| undefined;
					if (row) {
						row.cityAliases =
							typeof row.cityAliases === "string"
								? JSON.parse(row.cityAliases)
								: (row.cityAliases ?? []);
						customResult = row;
					}
				} else {
					const buf = to16ByteBEBuffer(sample.ip);
					const row = v6Stmt.get(buf, buf) as
						| (LookupResult & { cityAliases?: string })
						| undefined;
					if (row) {
						row.cityAliases =
							typeof row.cityAliases === "string"
								? JSON.parse(row.cityAliases)
								: (row.cityAliases ?? []);
						customResult = row;
					}
				}
			} catch (error) {
				throw new Error(`Custom lookup failed for ${sample.ip}`, {
					cause: error,
				});
			}

			// Lookup in MaxMind
			let maxmindResult: LookupResult | undefined;
			try {
				const mmResult = reader.city(sample.ip);
				maxmindResult = {
					country: mmResult.country?.isoCode ?? "",
					region: mmResult.subdivisions?.[0]?.names?.en ?? "",
					city: mmResult.city?.names?.en ?? "",
					postalCode: mmResult.postal?.code ?? "",
					lat: mmResult.location?.latitude ?? 0,
					lng: mmResult.location?.longitude ?? 0,
					timezone: mmResult.location?.timeZone ?? "",
					geonameId: mmResult.city?.geonameId ?? 0,
				};
			} catch (error) {
				if (!(error instanceof AddressNotFoundError)) throw error;
			}

			// Lookup in IP2Location
			const ip2Result = ip2Reader.lookup(sample.ip);

			const comparison = compareRecords(
				customResult,
				maxmindResult,
				ip2Result,
				sample.ip,
				sample.version,
				sample.label,
				distanceThreshold,
			);
			results.push(comparison);

			if (sample.expectedCountry) {
				groundTruthStats.totalSamples++;
				const truth: GroundTruth = {
					country: sample.expectedCountry,
					region: sample.expectedRegion,
					city: sample.expectedCity,
				};
				accumulateGroundTruth(
					groundTruthStats.custom,
					customResult,
					truth,
					customCityMismatches,
				);
				accumulateGroundTruth(
					groundTruthStats.maxmind,
					maxmindResult,
					truth,
					maxmindCityMismatches,
				);
				accumulateGroundTruth(
					groundTruthStats.ip2,
					ip2Result,
					truth,
					ip2CityMismatches,
				);
			}
		}

		const report = buildReport(
			results,
			dbPath,
			mmdbPath,
			groundTruthStats.totalSamples > 0 ? groundTruthStats : undefined,
		);

		// AI validation of disagreements (auto-enabled when GOOGLE_GENERATIVE_AI_API_KEY
		// is set, unless explicitly disabled with --no-ai)
		const aiEnabled =
			!values["no-ai"] && !!process.env.GOOGLE_GENERATIVE_AI_API_KEY;
		if (aiEnabled && report.fieldDisagreements) {
			const inputs: BatchInput[] = [];
			for (const field of ["country", "region", "city"] as AiField[]) {
				for (const row of report.fieldDisagreements[field]) {
					inputs.push({ field, row });
				}
			}

			if (inputs.length > 0) {
				console.log(
					`\nValidating ${inputs.length} disagreements with Gemini...`,
				);
				const aiResults = await validateAllDisagreements(inputs, {
					onProgress: (done, total) => {
						if (done === total || done % 10 === 0) {
							process.stdout.write(`  ${done}/${total}\r`);
						}
					},
				});
				process.stdout.write("\n");

				// Mutate the disagreement rows in place with verdicts
				for (const out of aiResults) {
					out.row.aiVerdict = out.result.verdict;
					out.row.aiReason = out.result.reason;
				}
			}
		}

		// AI validation of ground-truth city mismatches — only city (country/region
		// are well-standardized and rarely benefit from semantic matching)
		if (aiEnabled && report.groundTruth) {
			const dbMismatches = [
				{
					label: "geo-db",
					stats: report.groundTruth.custom,
					mismatches: customCityMismatches,
				},
				{
					label: "MaxMind",
					stats: report.groundTruth.maxmind,
					mismatches: maxmindCityMismatches,
				},
				{
					label: "IP2",
					stats: report.groundTruth.ip2,
					mismatches: ip2CityMismatches,
				},
			];

			// Dedupe (candidate, truth) pairs across all three DBs into a shared
			// cache so identical pairs only hit Gemini once.
			const verdictCache = new Map<
				string,
				{ verdict: "similar" | "different" | "unclear"; reason: string }
			>();
			const uniqueInputs = new Map<string, GroundTruthBatchInput>();
			for (const { mismatches } of dbMismatches) {
				for (const m of mismatches) {
					const key = `${m.candidate}|${m.truth}`;
					if (!uniqueInputs.has(key)) {
						uniqueInputs.set(key, {
							field: "city",
							candidate: m.candidate,
							truth: m.truth,
						});
					}
				}
			}

			const inputs = Array.from(uniqueInputs.values());
			if (inputs.length > 0) {
				console.log(
					`\nValidating ${inputs.length} unique ground-truth city mismatches with Gemini...`,
				);
				const aiResults = await validateAllGroundTruth(inputs, {
					onProgress: (done, total) => {
						if (done === total || done % 10 === 0) {
							process.stdout.write(`  ${done}/${total}\r`);
						}
					},
				});
				process.stdout.write("\n");

				for (const out of aiResults) {
					const key = `${out.candidate}|${out.truth}`;
					verdictCache.set(key, {
						verdict: out.result.verdict,
						reason: out.result.reason,
					});
				}

				// For each DB, count how many city mismatches Gemini considered "similar".
				// For geo-db specifically, also collect the (candidate, truth, reason)
				// tuples so we can render them in the adjustments table.
				for (const { label, stats, mismatches } of dbMismatches) {
					let aiBonus = 0;
					const seenAdjustmentKeys = new Set<string>();
					const adjustments: {
						candidate: string;
						truth: string;
						reason: string;
					}[] = [];
					for (const m of mismatches) {
						const key = `${m.candidate}|${m.truth}`;
						const cached = verdictCache.get(key);
						if (cached?.verdict === "similar") {
							aiBonus++;
							if (label === "geo-db" && !seenAdjustmentKeys.has(key)) {
								seenAdjustmentKeys.add(key);
								adjustments.push({
									candidate: m.candidate,
									truth: m.truth,
									reason: cached.reason,
								});
							}
						}
					}

					stats.cityAiMatches = aiBonus;
					if (label === "geo-db") {
						stats.cityAiAdjustments = adjustments;
					}
				}
			}
		}

		return report;
	} finally {
		try {
			db.close();
		} finally {
			ip2Reader?.close();
		}
	}
}

process.exitCode = await runValidationCommand({
	run: async (paths) => {
		paths.customDbPath = await resolveDbPath();
		paths.maxmindPath = await resolveMmdbPath();
		return main(paths.customDbPath, paths.maxmindPath);
	},
	output: values.output!,
	customDbPath: values.db!,
	maxmindPath: values["mmdb-path"]!,
	log: console.log,
});
