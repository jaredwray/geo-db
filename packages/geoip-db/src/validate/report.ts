import { type ComparisonResult, normalizeString } from "./compare.js";

export interface FieldStats {
	matches: number;
	mismatches: number;
	customOnly: number;
	maxmindOnly: number;
	bothMissing: number;
	total: number;
	rate: number;
}

export interface CoverageStats {
	total: number;
	foundInCustom: number;
	foundInMaxmind: number;
	foundInIp2: number;
	foundInBoth: number;
	foundInAll: number;
	ipv4Count: number;
	ipv6Count: number;
}

export type Verdict = "PASS" | "NEEDS_REVIEW";

export interface CityAiAdjustment {
	candidate: string;
	truth: string;
	reason: string;
}

export interface GroundTruthDbStats {
	countryMatches: number;
	countryTotal: number;
	regionMatches: number;
	regionTotal: number;
	cityMatches: number;
	cityTotal: number;
	/** Bonus matches added by AI semantic validation (counted in addition to the raw match counts) */
	countryAiMatches?: number;
	regionAiMatches?: number;
	cityAiMatches?: number;
	/** AI-accepted city adjustments (only populated for geo-db when AI ran) */
	cityAiAdjustments?: CityAiAdjustment[];
}

export interface GroundTruthStats {
	totalSamples: number;
	custom: GroundTruthDbStats;
	maxmind: GroundTruthDbStats;
	ip2: GroundTruthDbStats;
}

export interface ValidationReport {
	meta: {
		date: string;
		customDbPath: string;
		maxmindPath: string;
	};
	coverage: CoverageStats;
	fieldStats: Record<string, FieldStats>;
	results: ComparisonResult[];
	disagreements: ComparisonResult[];
	verdict: Verdict;
	groundTruth?: GroundTruthStats;
	fieldDisagreements?: {
		country: FieldDisagreementRow[];
		region: FieldDisagreementRow[];
		city: FieldDisagreementRow[];
	};
}

const FIELD_NAMES = [
	"country",
	"region",
	"city",
	"postalCode",
	"lat/lng",
	"timezone",
	"geonameId",
];

export function computeCoverage(results: ComparisonResult[]): CoverageStats {
	let foundInCustom = 0;
	let foundInMaxmind = 0;
	let foundInIp2 = 0;
	let foundInBoth = 0;
	let foundInAll = 0;
	let ipv4Count = 0;
	let ipv6Count = 0;

	for (const r of results) {
		if (r.version === 4) {
			ipv4Count++;
		} else {
			ipv6Count++;
		}

		if (r.foundInCustom) {
			foundInCustom++;
		}

		if (r.foundInMaxmind) {
			foundInMaxmind++;
		}

		if (r.foundInIp2) {
			foundInIp2++;
		}

		if (r.foundInCustom && r.foundInMaxmind) {
			foundInBoth++;
		}

		if (r.foundInCustom && r.foundInMaxmind && r.foundInIp2) {
			foundInAll++;
		}
	}

	return {
		total: results.length,
		foundInCustom,
		foundInMaxmind,
		foundInIp2,
		foundInBoth,
		foundInAll,
		ipv4Count,
		ipv6Count,
	};
}

export function computeFieldStats(
	results: ComparisonResult[],
): Record<string, FieldStats> {
	const stats: Record<string, FieldStats> = {};

	for (const field of FIELD_NAMES) {
		stats[field] = {
			matches: 0,
			mismatches: 0,
			customOnly: 0,
			maxmindOnly: 0,
			bothMissing: 0,
			total: 0,
			rate: 0,
		};
	}

	for (const result of results) {
		for (const field of result.fields) {
			const s = stats[field.field];
			if (!s) {
				continue;
			}

			s.total++;
			switch (field.status) {
				case "match":
					s.matches++;
					break;
				case "mismatch":
					s.mismatches++;
					break;
				case "customOnly":
					s.customOnly++;
					break;
				case "maxmindOnly":
					s.maxmindOnly++;
					break;
				case "bothMissing":
					s.bothMissing++;
					break;
			}
		}
	}

	for (const field of FIELD_NAMES) {
		const s = stats[field];
		const denominator = s.total - s.bothMissing;
		s.rate = denominator > 0 ? s.matches / denominator : 0;
	}

	return stats;
}

/** Interim diagnostic checks; P05 will replace vendor-agreement thresholds. */
export function validationChecks(
	fieldStats: Record<string, FieldStats>,
	coverage: CoverageStats,
): Array<{ name: string; passed: boolean }> {
	return [
		{
			name: "Complete paired lookup coverage (nonempty sample)",
			passed: coverage.total > 0 && coverage.foundInBoth === coverage.total,
		},
		...(
			[
				["country", 0.95],
				["city", 0.8],
				["lat/lng", 0.9],
			] as const
		).map(([field, minimum]) => {
			const stats = fieldStats[field];
			return {
				name: `${field} match rate >= ${minimum * 100}%`,
				passed:
					!!stats && stats.total > stats.bothMissing && stats.rate >= minimum,
			};
		}),
	];
}

export function determineVerdict(
	fieldStats: Record<string, FieldStats>,
	coverage: CoverageStats,
): Verdict {
	return validationChecks(fieldStats, coverage).every((check) => check.passed)
		? "PASS"
		: "NEEDS_REVIEW";
}

export function buildReport(
	results: ComparisonResult[],
	customDbPath: string,
	maxmindPath: string,
	groundTruth?: GroundTruthStats,
): ValidationReport {
	const coverage = computeCoverage(results);
	const fieldStats = computeFieldStats(results);
	const verdict = determineVerdict(fieldStats, coverage);

	const disagreements = results.filter(
		(r) =>
			r.foundInCustom &&
			r.foundInMaxmind &&
			r.fields.some((f) => f.status === "mismatch"),
	);

	const fieldDisagreements = {
		country: findFieldDisagreements(results, "country"),
		region: findFieldDisagreements(results, "region"),
		city: findFieldDisagreements(results, "city"),
	};

	return {
		meta: {
			date: new Date().toISOString().slice(0, 10),
			customDbPath,
			maxmindPath,
		},
		coverage,
		fieldStats,
		results,
		disagreements,
		verdict,
		groundTruth,
		fieldDisagreements,
	};
}

function pct(n: number, total: number): string {
	if (total === 0) {
		return "N/A";
	}

	return `${((n / total) * 100).toFixed(1)}%`;
}

function pad(s: string, len: number): string {
	if (s.length <= len) {
		return s + " ".repeat(len - s.length);
	}

	// Truncate with ellipsis to keep table aligned
	return `${s.slice(0, len - 1)}…`;
}

function row(cells: string[], widths: number[]): string {
	return `| ${cells.map((c, i) => pad(c, widths[i])).join(" | ")} |`;
}

export interface FieldDisagreementRow {
	ip: string;
	geodb: string;
	maxmind: string;
	ip2: string;
	aiVerdict?: "similar" | "different" | "unclear";
	aiReason?: string;
}

export function findFieldDisagreements(
	results: ComparisonResult[],
	field: "country" | "region" | "city",
): FieldDisagreementRow[] {
	const rows: FieldDisagreementRow[] = [];
	for (const r of results) {
		// Only consider IPs where all three DBs returned data
		if (
			!r.foundInCustom ||
			!r.foundInMaxmind ||
			!r.foundInIp2 ||
			!r.customResult ||
			!r.maxmindResult ||
			!r.ip2Result
		) {
			continue;
		}

		const geodb = r.customResult[field];
		const maxmind = r.maxmindResult[field];
		const ip2 = r.ip2Result[field];

		const nGeodb = normalizeString(geodb);
		const nMaxmind = normalizeString(maxmind);
		const nIp2 = normalizeString(ip2);

		// Skip cases where everything is empty — not a meaningful disagreement
		if (!nGeodb && !nMaxmind && !nIp2) {
			continue;
		}

		if (nGeodb === nMaxmind && nMaxmind === nIp2) {
			continue;
		}

		rows.push({ ip: r.ip, geodb, maxmind, ip2 });
	}

	return rows;
}

function separator(widths: number[]): string {
	return `|${widths.map((w) => "-".repeat(w + 2)).join("|")}|`;
}

function formatAiVerdict(verdict: string | undefined): string {
	return verdict ?? "";
}

export function formatReport(report: ValidationReport): string {
	const lines: string[] = [];
	const { coverage, fieldStats, results, meta } = report;

	lines.push("=== GeoIP Database Validation Report ===");
	lines.push(`geo-db:  ${meta.customDbPath}`);
	lines.push(`MaxMind: ${meta.maxmindPath}`);
	lines.push(
		`IPs tested: ${coverage.total} (${coverage.ipv4Count} IPv4, ${coverage.ipv6Count} IPv6)`,
	);
	lines.push("");

	// Coverage table
	const covHeaders = ["Source", "Found", "Total", "Rate"];
	const covWidths = [12, 7, 7, 7];
	lines.push(row(covHeaders, covWidths));
	lines.push(separator(covWidths));
	lines.push(
		row(
			[
				"geo-db",
				String(coverage.foundInCustom),
				String(coverage.total),
				pct(coverage.foundInCustom, coverage.total),
			],
			covWidths,
		),
	);
	lines.push(
		row(
			[
				"MaxMind",
				String(coverage.foundInMaxmind),
				String(coverage.total),
				pct(coverage.foundInMaxmind, coverage.total),
			],
			covWidths,
		),
	);
	lines.push(
		row(
			[
				"IP2",
				String(coverage.foundInIp2),
				String(coverage.total),
				pct(coverage.foundInIp2, coverage.total),
			],
			covWidths,
		),
	);
	lines.push(
		row(
			[
				"All Three",
				String(coverage.foundInAll),
				String(coverage.total),
				pct(coverage.foundInAll, coverage.total),
			],
			covWidths,
		),
	);
	lines.push("");

	// Field stats table
	const fieldHeaders = [
		"Field",
		"Match %",
		"Matches",
		"Mismatches",
		"geo-db Only",
		"MaxMind Only",
		"Both Missing",
	];
	const fieldWidths = [12, 8, 8, 10, 11, 12, 12];
	lines.push(
		`Field Match Rates (all ${coverage.total} sampled IPs; both-missing fields excluded):`,
	);
	lines.push(row(fieldHeaders, fieldWidths));
	lines.push(separator(fieldWidths));
	for (const [field, stats] of Object.entries(fieldStats)) {
		const denominator = stats.total - stats.bothMissing;
		lines.push(
			row(
				[
					field,
					pct(stats.matches, denominator),
					String(stats.matches),
					String(stats.mismatches),
					String(stats.customOnly),
					String(stats.maxmindOnly),
					String(stats.bothMissing),
				],
				fieldWidths,
			),
		);
	}

	lines.push("");

	// Per-field disagreement tables — only among IPs found in all three DBs
	const disagreementFields: Array<{
		label: string;
		key: "country" | "region" | "city";
	}> = [
		{ label: "Country", key: "country" },
		{ label: "Region", key: "region" },
		{ label: "City", key: "city" },
	];

	for (const { label, key } of disagreementFields) {
		const allRows =
			report.fieldDisagreements?.[key] ?? findFieldDisagreements(results, key);
		if (allRows.length === 0) {
			continue;
		}

		const hasAi = allRows.some((r) => r.aiVerdict !== undefined);
		// When AI has run, drop rows the model considered similar — they're not real disagreements.
		const rows = hasAi
			? allRows.filter((r) => r.aiVerdict !== "similar")
			: allRows;
		if (rows.length === 0) {
			continue;
		}

		const showCount = Math.min(rows.length, 30);
		const headerLabel = hasAi
			? `${label} Disagreements (${showCount} of ${rows.length} shown after AI filtered ${allRows.length - rows.length} similar):`
			: `${label} Disagreements (${showCount} of ${rows.length} shown):`;
		lines.push(headerLabel);
		const headers = hasAi
			? ["IP", "geo-db", "maxmind", "ip2", "AI", "AI Reason"]
			: ["IP", "geo-db", "maxmind", "ip2"];
		const baseWidths = key === "country" ? [22, 8, 10, 8] : [22, 24, 24, 24];
		const widths = hasAi ? [...baseWidths, 9, 60] : baseWidths;
		lines.push(row(headers, widths));
		lines.push(separator(widths));
		for (const r of rows.slice(0, showCount)) {
			const cells = hasAi
				? [
						r.ip,
						r.geodb,
						r.maxmind,
						r.ip2,
						formatAiVerdict(r.aiVerdict),
						r.aiReason ?? "",
					]
				: [r.ip, r.geodb, r.maxmind, r.ip2];
			lines.push(row(cells, widths));
		}

		lines.push("");
	}

	if (report.groundTruth) {
		const gt = report.groundTruth;
		const hasAi =
			gt.custom.countryAiMatches !== undefined ||
			gt.custom.regionAiMatches !== undefined ||
			gt.custom.cityAiMatches !== undefined ||
			gt.maxmind.countryAiMatches !== undefined ||
			gt.maxmind.regionAiMatches !== undefined ||
			gt.maxmind.cityAiMatches !== undefined ||
			gt.ip2.countryAiMatches !== undefined ||
			gt.ip2.regionAiMatches !== undefined ||
			gt.ip2.cityAiMatches !== undefined;

		lines.push(
			`Ground Truth Accuracy (${gt.totalSamples} curated IPs with known location)${hasAi ? " — raw → AI-adjusted" : ""}:`,
		);
		const gtHeaders = ["DB", "Country", "Region", "City"];
		const gtWidths = hasAi ? [10, 26, 26, 26] : [10, 18, 18, 18];
		lines.push(row(gtHeaders, gtWidths));
		lines.push(separator(gtWidths));
		for (const [label, stats] of [
			["geo-db", gt.custom],
			["MaxMind", gt.maxmind],
			["IP2", gt.ip2],
		] as const) {
			lines.push(
				row(
					[
						label,
						formatGtCell(
							stats.countryMatches,
							stats.countryTotal,
							stats.countryAiMatches,
						),
						formatGtCell(
							stats.regionMatches,
							stats.regionTotal,
							stats.regionAiMatches,
						),
						formatGtCell(
							stats.cityMatches,
							stats.cityTotal,
							stats.cityAiMatches,
						),
					],
					gtWidths,
				),
			);
		}

		lines.push("");

		// geo-db city AI adjustments — show every case where Gemini upgraded a raw mismatch to a match
		const adjustments = gt.custom.cityAiAdjustments;
		if (adjustments && adjustments.length > 0) {
			lines.push(
				`geo-db City AI Adjustments (${adjustments.length} accepted by Gemini):`,
			);
			const adjHeaders = ["Original (geo-db → truth)", "AI Reason"];
			const adjWidths = [44, 76];
			lines.push(row(adjHeaders, adjWidths));
			lines.push(separator(adjWidths));
			for (const a of adjustments) {
				lines.push(row([`${a.candidate} → ${a.truth}`, a.reason], adjWidths));
			}

			lines.push("");
		}
	}

	lines.push("Validation checks (legacy diagnostic thresholds):");
	for (const check of validationChecks(fieldStats, coverage)) {
		lines.push(`${check.passed ? "PASS" : "FAIL"}: ${check.name}`);
	}
	lines.push(`Verdict: ${report.verdict}`);

	return lines.join("\n");
}

function formatGtCell(
	matches: number,
	total: number,
	aiMatches?: number,
): string {
	if (total === 0) {
		return "n/a";
	}

	const raw = `${matches}/${total} (${pct(matches, total)})`;
	if (aiMatches === undefined || aiMatches === 0) {
		return raw;
	}

	const adjusted = matches + aiMatches;
	return `${matches}→${adjusted}/${total} (${pct(adjusted, total)})`;
}

function escapeCsv(value: string): string {
	if (value.includes(",") || value.includes('"') || value.includes("\n")) {
		return `"${value.replace(/"/g, '""')}"`;
	}

	return value;
}

export function formatDisagreementsCsv(report: ValidationReport): string {
	const csvHeaders = [
		"ip",
		"version",
		"label",
		"field",
		"status",
		"geodb_value",
		"maxmind_value",
		"ip2_value",
		"detail",
		"asn",
		"asn_org",
		"network_type",
		"confidence",
		"ai_verdict",
		"ai_reason",
	];
	const lines: string[] = [csvHeaders.join(",")];

	const aiLookup = buildAiVerdictLookup(report);

	for (const d of report.disagreements) {
		for (const f of d.fields) {
			if (f.status === "match" || f.status === "bothMissing") {
				continue;
			}

			const ip2Value = getIp2FieldValue(d, f.field);
			const aiKey = `${d.ip}|${f.field}`;
			const ai = aiLookup.get(aiKey);

			lines.push(
				[
					escapeCsv(d.ip),
					String(d.version),
					escapeCsv(d.label),
					escapeCsv(f.field),
					f.status,
					escapeCsv(String(f.customValue ?? "")),
					escapeCsv(String(f.maxmindValue ?? "")),
					escapeCsv(ip2Value),
					escapeCsv(f.detail ?? ""),
					String(d.context?.asn ?? ""),
					escapeCsv(d.context?.asnOrg ?? ""),
					escapeCsv(d.context?.networkType ?? ""),
					escapeCsv(d.context?.locationConfidence ?? ""),
					escapeCsv(ai?.aiVerdict ?? ""),
					escapeCsv(ai?.aiReason ?? ""),
				].join(","),
			);
		}
	}

	return lines.join("\n");
}

function buildAiVerdictLookup(
	report: ValidationReport,
): Map<string, FieldDisagreementRow> {
	const lookup = new Map<string, FieldDisagreementRow>();
	const fd = report.fieldDisagreements;
	if (!fd) {
		return lookup;
	}

	for (const r of fd.country) {
		lookup.set(`${r.ip}|country`, r);
	}

	for (const r of fd.region) {
		lookup.set(`${r.ip}|region`, r);
	}

	for (const r of fd.city) {
		lookup.set(`${r.ip}|city`, r);
	}

	return lookup;
}

function getIp2FieldValue(d: ComparisonResult, field: string): string {
	const r = d.ip2Result;
	if (!r) {
		return "";
	}

	switch (field) {
		case "country":
			return r.country;
		case "region":
			return r.region;
		case "city":
			return r.city;
		case "postalCode":
			return r.postalCode;
		case "lat/lng":
			return `${r.lat},${r.lng}`;
		case "timezone":
			return r.timezone;
		case "geonameId":
			return String(r.geonameId);
		default:
			return "";
	}
}
