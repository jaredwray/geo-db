import { createHash } from "node:crypto";
import { isIP } from "node:net";
import {
	type BenchmarkObservation,
	benchmarkSchema,
	coordinatesSchema,
	count,
	countryCode,
	networkTypeSchema,
	type QualityMetric,
	type QualitySegment,
	qualityPolicySchema,
	text,
} from "@geo-db/contracts";
import { z } from "zod";
import { toUint32 } from "../../ip/ipv4.js";
import { to16ByteBEBuffer } from "../../ip/ipv6.js";
import { globalSegmentsV4, globalSegmentsV6 } from "../../ip/scope.js";
import { type ScoredObservation, score, statistics } from "./statistics.js";
import type { Check, Prediction, QualityReport, Status } from "./types.js";

const predictionSchema = z
	.strictObject({
		found: z.boolean(),
		country: countryCode.nullable(),
		region: text.nullable(),
		city: text.nullable(),
		asn: count.positive().max(4294967295).nullable(),
		coordinates: coordinatesSchema.nullable(),
	})
	.refine(
		(value) =>
			value.found ||
			[value.country, value.region, value.city, value.coordinates].every(
				(field) => field === null,
			),
		"A missing location cannot contain location fields",
	);

export function verdict(checks: Check[]): Status {
	const required = checks.filter((check) => check.required);
	if (required.some((check) => check.status === "fail")) return "fail";
	if (
		required.length === 0 ||
		required.some((check) => check.status === "incomplete")
	)
		return "incomplete";
	return "pass";
}
const scopeId = (scope: QualitySegment) => `${scope.kind}-${scope.value}`;
function includes(scope: QualitySegment, row: ScoredObservation): boolean {
	switch (scope.kind) {
		case "all":
			return true;
		case "family":
			return String(row.family) === scope.value;
		case "country":
			return row.observation.expected.country === scope.value;
		case "network":
			return row.observation.networkType === scope.value;
	}
}

/** Deterministic scoring only. The command verifies frozen file digests before calling this. */
export function evaluateQuality(options: {
	benchmark: unknown;
	policy: unknown;
	releaseId: string;
	assessedAt: string;
	inputs: QualityReport["inputs"];
	lookup: (ip: string) => Prediction;
	baselineLookup?: (ip: string) => Prediction;
}): QualityReport {
	const benchmark = benchmarkSchema.parse(options.benchmark);
	const policy = qualityPolicySchema.parse(options.policy);
	if (
		Boolean(options.baselineLookup) !==
		(options.inputs.baselineSha256 !== null)
	)
		throw new Error("Baseline reader and digest must be supplied together");
	const now = Date.parse(z.iso.datetime().parse(options.assessedAt));
	const checks: Check[] = [];
	const add = (id: string, status: Status, reason: string, required = true) =>
		checks.push({ id, status, reason, required });
	add(
		"benchmark-kind",
		benchmark.kind === "independent" ? "pass" : "incomplete",
		"Synthetic fixtures cannot establish real-world accuracy.",
	);
	add(
		"benchmark-time",
		Date.parse(benchmark.createdAt) <= now ? "pass" : "fail",
		"The frozen benchmark must exist by the assessment time.",
	);
	add(
		"policy-review",
		policy.review.state === "approved"
			? "pass"
			: policy.review.state === "rejected"
				? "fail"
				: "incomplete",
		"Quality floors require a reviewed policy and calibration evidence.",
	);
	add(
		"policy-time",
		policy.review.reviewedAt === null ||
			Date.parse(policy.review.reviewedAt) <= now
			? "pass"
			: "fail",
		"Policy review cannot occur after assessment.",
	);
	add(
		"baseline",
		options.baselineLookup ? "pass" : "incomplete",
		"Regression checks compare both candidates on the same selected observations.",
		policy.requireBaseline,
	);
	const measured = policy.accuracyStatus === "measured";
	if (!measured)
		add(
			"accuracy-not-measured",
			benchmark.observations.length === 0 ? "pass" : "fail",
			"The policy states that no benchmark measured the accuracy. The benchmark must have no observations.",
		);
	const training = new Set(
		benchmark.observations
			.filter((row) => row.split === "build")
			.map((row) => row.networkAsn),
	);
	const seen = new Set<string>();
	const selected: { row: BenchmarkObservation; family: 4 | 6 }[] = [];
	const excluded: Record<string, number> = {};
	const perNetwork = new Map<number, number>();
	const ranked = benchmark.observations
		.map((row) => ({
			row,
			rank: createHash("sha256")
				.update(`${options.inputs.benchmarkSha256}:${row.id}`)
				.digest(),
		}))
		.sort((a, b) => Buffer.compare(a.rank, b.rank));
	for (const { row } of ranked) {
		const family = isIP(row.ip) as 4 | 6;
		const key =
			family === 4
				? `4:${toUint32(row.ip)}`
				: `6:${to16ByteBEBuffer(row.ip).toString("hex")}`;
		if (seen.has(key)) throw new Error("Duplicate canonical benchmark IP");
		seen.add(key);
		let reason: string | undefined;
		if (row.split === "build") reason = "build-observation";
		else if (training.has(row.networkAsn)) reason = "build-network";
		else if (Date.parse(row.observedAt) < Date.parse(policy.holdoutAfter))
			reason = "before-holdout";
		else if (row.review.state !== "approved") reason = "unapproved";
		else if (row.origin !== "independent-observation")
			reason = "not-independent";
		else if (row.permittedUse !== "aggregate-report") reason = "restricted-use";
		else if (
			Date.parse(row.observedAt) > now ||
			Date.parse(row.review.reviewedAt as string) > now
		)
			reason = "future-evidence";
		else if (
			Date.parse(row.expiresAt) <= now ||
			now - Date.parse(row.observedAt) > policy.maxObservationAgeDays * 86400000
		)
			reason = "stale-evidence";
		else if (
			row.expected.coordinates !== null &&
			row.expected.coordinates.uncertaintyKm > policy.maxUncertaintyKm
		)
			reason = "uncertain-location";
		else if (["anycast", "vpn", "unknown"].includes(row.networkType))
			reason = "ambiguous-network";
		else {
			const global =
				family === 4
					? globalSegmentsV4(toUint32(row.ip), toUint32(row.ip))
					: globalSegmentsV6(
							to16ByteBEBuffer(row.ip),
							to16ByteBEBuffer(row.ip),
						);
			if (global.length === 0) reason = "non-global";
			else if (
				(perNetwork.get(row.networkAsn) ?? 0) >= policy.maxSamplesPerNetwork
			)
				reason = "network-limit";
		}
		if (reason) excluded[reason] = (excluded[reason] ?? 0) + 1;
		else {
			selected.push({ row, family });
			perNetwork.set(row.networkAsn, (perNetwork.get(row.networkAsn) ?? 0) + 1);
		}
	}
	const intentional = new Set([
		"build-observation",
		"build-network",
		"before-holdout",
		"ambiguous-network",
		"non-global",
		"network-limit",
	]);
	add(
		"evidence-completeness",
		Object.keys(excluded).every((reason) => intentional.has(reason))
			? "pass"
			: "incomplete",
		"Unapproved, stale, restricted, uncertain, or dependent evidence cannot silently disappear from a passing benchmark.",
	);
	const current = selected.map(({ row, family }) =>
		score(row, family, predictionSchema.parse(options.lookup(row.ip))),
	);
	const baselineLookup = options.baselineLookup;
	const baseline = baselineLookup
		? selected.map(({ row, family }) =>
				score(row, family, predictionSchema.parse(baselineLookup(row.ip))),
			)
		: null;
	const scopes: QualitySegment[] = [
		{ kind: "all", value: "all" },
		{ kind: "family", value: "4" },
		{ kind: "family", value: "6" },
		...[...new Set(selected.map(({ row }) => row.expected.country))]
			.sort()
			.map((value) => ({ kind: "country" as const, value })),
		...networkTypeSchema.options.map((value) => ({
			kind: "network" as const,
			value,
		})),
		...policy.segments.map((rule) => rule.scope),
	];
	const unique = new Map(scopes.map((scope) => [scopeId(scope), scope]));
	const segments = [...unique.values()].map((scope) => {
		const id = scopeId(scope);
		const seed = `${options.inputs.benchmarkSha256}:${options.inputs.policySha256}:${id}`;
		const currentStats = statistics(
			current.filter((row) => includes(scope, row)),
			seed,
			policy.bootstrapReplicates,
		);
		const baselineStats = baseline
			? statistics(
					baseline.filter((row) => includes(scope, row)),
					seed,
					policy.bootstrapReplicates,
				)
			: null;
		const rule = measured
			? policy.segments.find((rule) => scopeId(rule.scope) === id)
			: undefined;
		const start = checks.length;
		if (rule) {
			add(
				`${id}-samples`,
				currentStats.samples >= rule.minSamples &&
					currentStats.networks >= rule.minNetworks
					? "pass"
					: "incomplete",
				`Requires ${rule.minSamples} observations from ${rule.minNetworks} ASNs.`,
			);
			add(
				`${id}-floors`,
				Object.keys(rule.minimumRates).length ? "pass" : "incomplete",
				"Absolute quality floors must be calibrated before approval.",
			);
			for (const [metric, minimum] of Object.entries(rule.minimumRates)) {
				const key = metric as QualityMetric;
				const value = currentStats.metrics[key];
				const sufficient =
					value.eligible >= rule.minSamples &&
					value.networks >= rule.minNetworks;
				const status = !sufficient
					? "incomplete"
					: (value.rate as number) >= minimum
						? "pass"
						: "fail";
				// Both releases use the same sample. If both fail, the sample is a possible cause.
				const bothFail =
					status === "fail" &&
					baselineStats !== null &&
					(baselineStats.metrics[key].rate as number) < minimum;
				add(
					`${id}-${key}`,
					status,
					`Requires rate >= ${minimum} across at least ${rule.minSamples} eligible labels and ${rule.minNetworks} ASNs; missing predictions count as unsuccessful.${bothFail ? " The previous release is also below this minimum. Examine the benchmark first." : ""}`,
				);
				const allowedDrop = rule.maximumDrops[key];
				if (
					allowedDrop !== undefined &&
					(policy.requireBaseline || baselineStats !== null)
				) {
					const status =
						!sufficient || baselineStats === null
							? "incomplete"
							: (baselineStats.metrics[key].rate as number) -
										(value.rate as number) <=
									allowedDrop + 1e-12
								? "pass"
								: "fail";
					add(
						`${id}-${key}-regression`,
						status,
						`Allowed decrease is ${allowedDrop} in absolute proportion on the identical benchmark sample.`,
					);
				}
			}
		}
		return {
			scope,
			required: Boolean(rule),
			status: verdict(checks.slice(start)),
			current: currentStats,
			baseline: baselineStats,
		};
	});
	return {
		schemaVersion: "1",
		kind: "benchmark-quality",
		releaseId: options.releaseId,
		assessedAt: options.assessedAt,
		inputs: options.inputs,
		benchmarkVersion: benchmark.version,
		policyVersion: policy.version,
		accuracyStatus: policy.accuracyStatus,
		verdict: verdict(checks),
		selection: {
			supplied: benchmark.observations.length,
			selected: selected.length,
			excluded: Object.fromEntries(
				Object.entries(excluded).sort(([a], [b]) => a.localeCompare(b)),
			),
		},
		checks,
		segments,
		methodology: {
			selection: benchmark.selectionMethod,
			limitations: benchmark.limitations,
			confidence: "deterministic ASN cluster bootstrap, percentile 95%",
			replicates: policy.bootstrapReplicates,
			distance:
				"great-circle centre distance; success requires distance plus evidence uncertainty within threshold",
		},
	};
}
