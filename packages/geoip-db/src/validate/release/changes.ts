import { isDeepStrictEqual } from "node:util";
import type {
	ReleaseBuildMetrics,
	ReleaseValidationPolicy,
} from "@geo-db/contracts";
import type Database from "better-sqlite3";
import { records } from "../../export/records.js";
import { coalesce } from "../../export/verify.js";
import type { Check } from "../quality/types.js";
import type { DatabaseStatistics } from "./database.js";

export interface Churn {
	added: number;
	removed: number;
	changed: number;
	unchanged: number;
}
export type RangeChurn = Record<keyof DatabaseStatistics, Churn>;
/**
 * Merge two ordered streams; harmless adjacent equal-value segmentation is ignored.
 * If the previous release has schema 2, compare only the fields that both releases have.
 * Without this rule, the two new fields change almost each location.
 */
export async function rangeChurn(
	current: Database.Database,
	previous: Database.Database,
): Promise<RangeChurn> {
	const result = {} as RangeChurn;
	const schema2Fields = previous.pragma("user_version", { simple: true }) === 2;
	for (const kind of ["city", "asn"] as const) {
		const table = kind === "city" ? "locations" : "asns";
		for (const family of [4, 6])
			result[`${table}${family}` as keyof RangeChurn] = {
				added: 0,
				removed: 0,
				changed: 0,
				unchanged: 0,
			};
		const left = coalesce(records(current, kind, schema2Fields)),
			right = coalesce(records(previous, kind));
		try {
			let a = await left.next(),
				b = await right.next();
			while (!a.done || !b.done) {
				const comparison = a.done
					? 1
					: b.done
						? -1
						: a.value.family - b.value.family ||
							(a.value.start < b.value.start
								? -1
								: a.value.start > b.value.start
									? 1
									: a.value.end < b.value.end
										? -1
										: a.value.end > b.value.end
											? 1
											: 0);
				if (comparison < 0) {
					result[`${table}${a.value.family}` as keyof RangeChurn].added++;
					a = await left.next();
				} else if (comparison > 0) {
					result[`${table}${b.value.family}` as keyof RangeChurn].removed++;
					b = await right.next();
				} else {
					const row = result[`${table}${a.value.family}` as keyof RangeChurn];
					row[
						isDeepStrictEqual(a.value.data, b.value.data)
							? "unchanged"
							: "changed"
					]++;
					a = await left.next();
					b = await right.next();
				}
			}
		} finally {
			await left.return(undefined);
			await right.return(undefined);
		}
	}
	return result;
}

export function compareStatistics(
	current: DatabaseStatistics,
	previous: DatabaseStatistics,
	churn: RangeChurn,
	limits: NonNullable<ReleaseValidationPolicy["changes"]>,
): Check[] {
	const checks: Check[] = [];
	const add = (
		id: string,
		numerator: bigint,
		denominator: bigint,
		allowed: number,
	) =>
		checks.push({
			id,
			required: true,
			status:
				numerator * 10000n <= denominator * BigInt(allowed) ? "pass" : "fail",
			reason: `Maximum change ${allowed} basis points; exact numerator ${numerator}, denominator ${denominator}.`,
		});
	for (const key of Object.keys(current) as (keyof DatabaseStatistics)[]) {
		const a = current[key],
			b = previous[key],
			changed = churn[key];
		add(
			`${key}-row-loss`,
			BigInt(b.rows - a.rows),
			BigInt(b.rows),
			limits.maxRowDecreaseBps,
		);
		add(
			`${key}-address-loss`,
			BigInt(b.addresses) - BigInt(a.addresses),
			BigInt(b.addresses),
			limits.maxAddressDecreaseBps,
		);
		add(
			`${key}-range-churn`,
			BigInt(changed.added + changed.removed + changed.changed),
			BigInt(
				changed.added + changed.removed + changed.changed + changed.unchanged,
			),
			limits.maxRangeChurnBps,
		);
		for (const field of Object.keys(a.unknown)) {
			for (const measure of ["rows", "addresses"] as const) {
				const denominator = BigInt(a[measure]) * BigInt(b[measure]);
				const numerator =
					BigInt(a.unknown[field][measure]) * BigInt(b[measure]) -
					BigInt(b.unknown[field][measure]) * BigInt(a[measure]);
				add(
					`${key}-${field}-unknown-${measure}`,
					numerator,
					denominator,
					limits.maxUnknownIncreaseBps,
				);
			}
		}
	}
	return checks;
}

export function compareSizes(
	current: Record<string, number>,
	previous: Record<string, number>,
	allowed: number,
): Check[] {
	return Object.entries(current).map(([key, bytes]) => ({
		id: `${key}-growth`,
		required: true,
		status:
			BigInt(bytes - previous[key]) * 10000n <=
			BigInt(previous[key]) * BigInt(allowed)
				? "pass"
				: "fail",
		reason: `Maximum growth ${allowed} basis points; current ${bytes}, previous ${previous[key]}.`,
	}));
}

export function checkResources(
	current: ReleaseBuildMetrics,
	previous: ReleaseBuildMetrics | null,
	policy: ReleaseValidationPolicy,
): Check[] {
	const checks: Check[] = [];
	for (const [field, maximum, growth] of [
		[
			"durationMs",
			policy.limits?.maxBuildRuntimeMs,
			policy.changes?.maxRuntimeGrowthBps,
		],
		[
			"peakRssBytes",
			policy.limits?.maxPeakRssBytes,
			policy.changes?.maxMemoryGrowthBps,
		],
		[
			"peakScratchBytes",
			policy.limits?.maxPeakScratchBytes,
			policy.changes?.maxScratchGrowthBps,
		],
	] as const) {
		checks.push({
			id: `${field}-budget`,
			required: true,
			status:
				maximum === undefined
					? "incomplete"
					: current[field] <= maximum
						? "pass"
						: "fail",
			reason: "Build measurements must fit reviewed absolute resource budgets.",
		});
		if (previous !== null && growth !== undefined)
			checks.push(
				...compareSizes(
					{ [field]: current[field] },
					{ [field]: previous[field] },
					growth,
				),
			);
	}
	return checks;
}
