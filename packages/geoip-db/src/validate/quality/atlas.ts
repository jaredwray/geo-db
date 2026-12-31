import { createHash } from "node:crypto";
import { isIP } from "node:net";
import {
	type Benchmark,
	type BenchmarkObservation,
	benchmarkSchema,
	countryCode,
	ipAddress,
	type networkTypeSchema,
} from "@geo-db/contracts";
import { z } from "zod";
import { toUint32 } from "../../ip/ipv4.js";
import { to16ByteBEBuffer } from "../../ip/ipv6.js";
import { impossibleKm, rootSite } from "./root-sites.js";
import { distance } from "./statistics.js";

const nullableAddress = ipAddress.nullable();
const nullableAsn = z.number().int().positive().nullable();
/** Only the fields that the importer uses. RIPE Atlas can add other fields. */
export const probeSchema = z.object({
	id: z.number().int().positive(),
	address_v4: nullableAddress,
	address_v6: nullableAddress,
	asn_v4: nullableAsn,
	asn_v6: nullableAsn,
	country_code: countryCode.nullable(),
	geometry: z
		.object({
			coordinates: z.tuple([
				z.number().min(-180).max(180),
				z.number().min(-90).max(90),
			]),
		})
		.nullable(),
	is_anchor: z.boolean(),
	tags: z.array(z.object({ slug: z.string() })),
});
export type Probe = z.infer<typeof probeSchema>;

/** One answer to the question "hostname.bind" from a DNS root server. */
export const answerSchema = z.object({
	prb_id: z.number().int().positive(),
	from: z.string().optional(),
	timestamp: z.number().int().positive(),
	result: z
		.object({
			rt: z.number().positive(),
			answers: z
				.array(
					z.object({
						RDATA: z.union([z.string(), z.array(z.string())]).optional(),
					}),
				)
				.optional(),
		})
		.optional(),
});
export type Answer = z.infer<typeof answerSchema>;

/** A probe that cannot be at its stated location. These records are private. */
export const misplacedSchema = z.array(
	z.strictObject({
		ip: ipAddress,
		lat: z.number().min(-90).max(90),
		lng: z.number().min(-180).max(180),
		impossibleKm: z.number().positive(),
	}),
);
export type Misplaced = z.infer<typeof misplacedSchema>;

type NetworkType = z.infer<typeof networkTypeSchema>;
const day = 86_400_000;
/** RIPE Atlas moves a location by 1 km or less. A host can also make a small error. */
const uncertaintyKm = 5;
export const maximumAnswerAgeMs = day;
export const validForMs = 45 * day;
const sameLocationKm = 10;
const starlinkAsn = 14593;

const has = (probe: Probe, ...slugs: string[]) =>
	probe.tags.some((tag) => slugs.includes(tag.slug));

/** Use only the tags of the host. A type without a clear tag stays unknown. */
export function networkType(probe: Probe, family: 4 | 6): NetworkType {
	if (has(probe, "vpn") || (family === 6 && has(probe, "ipv6-tunnel")))
		return "vpn";
	if (has(probe, "mobile", "lte", "4g", "5g")) return "mobile";
	const types: NetworkType[] = [];
	if (has(probe, "home")) types.push("residential");
	if (probe.is_anchor || has(probe, "datacentre", "datacenter"))
		types.push("hosting");
	if (has(probe, "office", "academic")) types.push("institutional");
	return types.length === 1 ? types[0] : "unknown";
}

const addressKey = (ip: string) =>
	isIP(ip) === 4
		? `4:${toUint32(ip)}`
		: `6:${to16ByteBEBuffer(ip).toString("hex")}`;

interface Sighting {
	site: { lat: number; lng: number };
	roundTripMs: number;
	timestamp: number;
	address: string | null;
	record: Answer;
}

function sightingsByProbe(answers: Answer[], now: number) {
	const result = new Map<number, Sighting[]>();
	for (const record of answers) {
		const timestamp = record.timestamp * 1000;
		if (timestamp > now || now - timestamp > maximumAnswerAgeMs) continue;
		const name = [record.result?.answers?.[0]?.RDATA ?? ""].flat()[0];
		const site = name ? rootSite(name) : null;
		if (site === null) continue;
		const rows = result.get(record.prb_id) ?? [];
		rows.push({
			site,
			roundTripMs: (record.result as NonNullable<Answer["result"]>).rt,
			timestamp,
			address:
				record.from !== undefined && isIP(record.from) !== 0
					? addressKey(record.from)
					: null,
			record,
		});
		result.set(record.prb_id, rows);
	}
	return result;
}

export interface ImportSummary {
	schemaVersion: "1";
	kind: "atlas-import-summary";
	version: string;
	importedAt: string;
	probes: { supplied: number; kept: number; removed: Record<string, number> };
	addresses: { kept: number; removed: Record<string, number> };
	observations: {
		family: Record<string, number>;
		networkType: Record<string, number>;
		country: Record<string, number>;
		networks: number;
	};
}

const countBy = (values: string[]) => {
	const counts: Record<string, number> = {};
	for (const value of values.sort()) counts[value] = (counts[value] ?? 0) + 1;
	return counts;
};

/**
 * Make a pending benchmark from RIPE Atlas records.
 * Each observation is restricted until a person approves the file and supplies the permission.
 */
export function importAtlas(options: {
	version: string;
	importedAt: string;
	probes: Probe[];
	answers: Answer[];
}): { benchmark: Benchmark; summary: ImportSummary; misplaced: Misplaced } {
	const now = Date.parse(options.importedAt);
	const sightings = sightingsByProbe(options.answers, now);
	const removedProbes: string[] = [];
	const removedAddresses: string[] = [];
	const misplaced: Misplaced = [];
	const byAddress = new Map<string, BenchmarkObservation[]>();
	const probes = [
		...new Map(options.probes.map((probe) => [probe.id, probe])).values(),
	].sort((a, b) => a.id - b.id);
	for (const probe of probes) {
		const { geometry, country_code: country } = probe;
		if (geometry === null || country === null) {
			removedProbes.push("incomplete");
			continue;
		}
		if (has(probe, "system-auto-geoip-city", "system-auto-geoip-country")) {
			removedProbes.push("geoip-location");
			continue;
		}
		if (has(probe, "system-geoloc-disputed")) {
			removedProbes.push("disputed-location");
			continue;
		}
		const rows = sightings.get(probe.id);
		if (rows === undefined) {
			removedProbes.push("location-not-checked");
			continue;
		}
		const [lng, lat] = geometry.coordinates;
		const addresses = ([4, 6] as const).flatMap((family) => {
			const ip = probe[`address_v${family}`];
			const asn = probe[`asn_v${family}`];
			if (ip === null || asn === null) return [];
			const key = addressKey(ip);
			// The measurement must come from this address. The list of probes can be old.
			const seen = rows
				.filter((row) => row.address === key)
				.sort((a, b) => b.timestamp - a.timestamp)[0];
			if (seen === undefined) {
				removedAddresses.push("address-not-confirmed");
				return [];
			}
			return [{ family, ip, asn, key, seen }];
		});
		const impossible = Math.max(
			...rows.map((row) =>
				impossibleKm(
					{ lat, lng },
					row.site,
					row.roundTripMs,
					probe.asn_v4 === starlinkAsn || probe.asn_v6 === starlinkAsn,
				),
			),
		);
		if (impossible > 0) {
			removedProbes.push("impossible-location");
			for (const { ip } of addresses)
				misplaced.push({ ip, lat, lng, impossibleKm: impossible });
			continue;
		}
		for (const { family, ip, asn, key, seen } of addresses) {
			const observedAt = new Date(seen.timestamp);
			const list = byAddress.get(key) ?? [];
			list.push({
				id: `atlas-${probe.id}-v${family}`,
				ip,
				networkAsn: asn,
				networkType: networkType(probe, family),
				split: "evaluation",
				observedAt: observedAt.toISOString(),
				expiresAt: new Date(seen.timestamp + validForMs).toISOString(),
				origin: "independent-observation",
				permittedUse: "restricted",
				evidenceSha256: createHash("sha256")
					.update(JSON.stringify({ probe, answer: seen.record }))
					.digest("hex"),
				review: { state: "pending", reviewerId: null, reviewedAt: null },
				expected: {
					country,
					region: null,
					city: null,
					coordinates: { lat, lng, uncertaintyKm },
				},
			});
			byAddress.set(key, list);
		}
	}
	const observations = [...byAddress.values()].flatMap((rows) => {
		const [first, ...others] = rows;
		const place = (row: BenchmarkObservation) =>
			row.expected.coordinates as NonNullable<
				BenchmarkObservation["expected"]["coordinates"]
			>;
		if (
			others.some((row) => distance(place(first), place(row)) > sameLocationKm)
		) {
			// One address with two locations cannot identify a location.
			removedAddresses.push(...rows.map(() => "conflicting-locations"));
			return [];
		}
		removedAddresses.push(...others.map(() => "duplicate-address"));
		return [first];
	});
	const benchmark = benchmarkSchema.parse({
		schemaVersion: "1",
		version: options.version,
		createdAt: options.importedAt,
		kind: "independent",
		selectionMethod:
			"Public, connected RIPE Atlas probes and anchors. The host of each probe states its location. We remove each location that came from a GeoIP database, each disputed location, and each location that the travel time to a DNS root server makes impossible. The tags of the host give the network type.",
		limitations: [
			"The sample is not a random sample of internet users. Europe and technical users have too many probes.",
			"The sample has few mobile networks.",
			"The probe locations are public. A supplier of location data can copy them.",
			"The travel time finds large errors only. It cannot prove that a location is correct.",
		],
		observations,
	});
	return {
		benchmark,
		misplaced,
		summary: {
			schemaVersion: "1",
			kind: "atlas-import-summary",
			version: options.version,
			importedAt: options.importedAt,
			probes: {
				supplied: probes.length,
				kept: probes.length - removedProbes.length,
				removed: countBy(removedProbes),
			},
			addresses: {
				kept: observations.length,
				removed: countBy(removedAddresses),
			},
			observations: {
				family: countBy(observations.map((row) => String(isIP(row.ip)))),
				networkType: countBy(observations.map((row) => row.networkType)),
				country: countBy(observations.map((row) => row.expected.country)),
				networks: new Set(observations.map((row) => row.networkAsn)).size,
			},
		},
	};
}

/** Record the decision of a person for the full file. */
export function approveBenchmark(
	input: unknown,
	reviewerId: string,
	reviewedAt: string,
): Benchmark {
	const benchmark = benchmarkSchema.parse(input);
	if (benchmark.kind !== "independent" || benchmark.observations.length === 0)
		throw new Error("Only a benchmark with independent observations can pass");
	if (benchmark.observations.some((row) => row.review.state !== "pending"))
		throw new Error("The benchmark already has a review");
	return benchmarkSchema.parse({
		...benchmark,
		createdAt: reviewedAt,
		observations: benchmark.observations.map((row) => ({
			...row,
			permittedUse: "aggregate-report",
			review: { state: "approved", reviewerId, reviewedAt },
		})),
	});
}

export interface IndependenceResult {
	addresses: number;
	withCoordinates: number;
	nearFalseLocation: number;
}

/**
 * Count the results that agree with a false location.
 * A high count shows that the database possibly copies the probe locations.
 */
export function testIndependence(
	misplaced: Misplaced,
	lookup: (ip: string) => { coordinates: { lat: number; lng: number } | null },
): { all: IndependenceResult; farMisplaced: IndependenceResult } {
	const rows = misplaced.map((row) => {
		const { coordinates } = lookup(row.ip);
		return {
			far: row.impossibleKm >= 500,
			found: coordinates !== null,
			near: coordinates !== null && distance(row, coordinates) <= 50,
		};
	});
	const count = (selected: typeof rows): IndependenceResult => ({
		addresses: selected.length,
		withCoordinates: selected.filter((row) => row.found).length,
		nearFalseLocation: selected.filter((row) => row.near).length,
	});
	return { all: count(rows), farMisplaced: count(rows.filter((r) => r.far)) };
}
