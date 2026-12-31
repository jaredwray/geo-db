import { createHash } from "node:crypto";
import {
	type BenchmarkObservation,
	type QualityMetric,
	qualityMetricSchema,
} from "@geo-db/contracts";
import type { Metric, Prediction, Statistics } from "./types.js";

interface Mark {
	eligible: boolean;
	found: boolean;
	correct: boolean;
}
export interface ScoredObservation {
	observation: BenchmarkObservation;
	family: 4 | 6;
	marks: Record<QualityMetric, Mark>;
	distance: number | null;
}
const normalized = (value: string) =>
	value.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();

/** Clamp floating-point error at antipodes; both coordinate pairs are validated before scoring. */
export function distance(
	a: { lat: number; lng: number },
	b: { lat: number; lng: number },
): number {
	const rad = Math.PI / 180;
	const sin =
		Math.sin(((b.lat - a.lat) * rad) / 2) ** 2 +
		Math.cos(a.lat * rad) *
			Math.cos(b.lat * rad) *
			Math.sin(((b.lng - a.lng) * rad) / 2) ** 2;
	return 12742 * Math.asin(Math.sqrt(Math.min(1, Math.max(0, sin))));
}

export function score(
	observation: BenchmarkObservation,
	family: 4 | 6,
	prediction: Prediction,
): ScoredObservation {
	const expected = observation.expected;
	const marks = {} as Record<QualityMetric, Mark>;
	marks.lookup = {
		eligible: true,
		found: prediction.found,
		correct: prediction.found,
	};
	for (const key of ["country", "region", "city"] as const) {
		const eligible = expected[key] !== null;
		const found = eligible && prediction[key] !== null;
		marks[key] = {
			eligible,
			found,
			correct:
				found &&
				normalized(expected[key] as string) ===
					normalized(prediction[key] as string),
		};
	}
	marks.asn = {
		eligible: true,
		found: prediction.asn !== null,
		correct: prediction.asn === observation.networkAsn,
	};
	const km =
		expected.coordinates !== null && prediction.coordinates !== null
			? distance(expected.coordinates, prediction.coordinates)
			: null;
	for (const [key, threshold] of [
		["within25km", 25],
		["within50km", 50],
		["within100km", 100],
	] as const) {
		marks[key] = {
			eligible: expected.coordinates !== null,
			found: km !== null,
			correct:
				km !== null &&
				km +
					(expected.coordinates as NonNullable<typeof expected.coordinates>)
						.uncertaintyKm <=
					threshold,
		};
	}
	return { observation, family, marks, distance: km };
}

function percentile(sorted: number[], fraction: number): number {
	return sorted[Math.max(0, Math.ceil(sorted.length * fraction) - 1)];
}

function summarize(
	rows: ScoredObservation[],
	key: QualityMetric,
	seed: string,
	replicates: number,
): Metric {
	const groups = new Map<number, { eligible: number; correct: number }>();
	let eligible = 0,
		found = 0,
		correct = 0;
	for (const row of rows) {
		const mark = row.marks[key];
		if (!mark.eligible) continue;
		eligible++;
		found += Number(mark.found);
		correct += Number(mark.correct);
		const group = groups.get(row.observation.networkAsn) ?? {
			eligible: 0,
			correct: 0,
		};
		group.eligible++;
		group.correct += Number(mark.correct);
		groups.set(row.observation.networkAsn, group);
	}
	let interval95: Metric["interval95"] = null;
	if (groups.size >= 2) {
		const clusters = [...groups.entries()]
			.sort(([a], [b]) => a - b)
			.map(([, group]) => group);
		let state = createHash("sha256")
			.update(`${seed}:${key}`)
			.digest()
			.readUInt32BE(0);
		const rates: number[] = [];
		for (let replicate = 0; replicate < replicates; replicate++) {
			let n = 0,
				matches = 0;
			for (let draw = 0; draw < clusters.length; draw++) {
				state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
				const group = clusters[Math.floor((state / 2 ** 32) * clusters.length)];
				n += group.eligible;
				matches += group.correct;
			}
			rates.push(matches / n);
		}
		rates.sort((a, b) => a - b);
		interval95 = {
			lower: percentile(rates, 0.025),
			upper: percentile(rates, 0.975),
		};
	}
	return {
		eligible,
		found,
		correct,
		networks: groups.size,
		rate: eligible ? correct / eligible : null,
		interval95,
	};
}

export function statistics(
	rows: ScoredObservation[],
	seed: string,
	replicates: number,
): Statistics {
	const distances = rows
		.map((row) => row.distance)
		.filter((value) => value !== null)
		.sort((a, b) => a - b);
	return {
		samples: rows.length,
		networks: new Set(rows.map((row) => row.observation.networkAsn)).size,
		metrics: Object.fromEntries(
			qualityMetricSchema.options.map((key) => [
				key,
				summarize(rows, key, seed, replicates),
			]),
		) as Statistics["metrics"],
		distanceKm: distances.length
			? {
					count: distances.length,
					p50: percentile(distances, 0.5),
					p90: percentile(distances, 0.9),
					p95: percentile(distances, 0.95),
				}
			: null,
	};
}
