import type { QualityMetric } from "@geo-db/contracts";
import { expect, it } from "vitest";
import {
	type Answer,
	answerSchema,
	approveBenchmark,
	importAtlas,
	type Probe,
	probeSchema,
	testIndependence,
} from "../../../src/validate/quality/atlas.js";
import { evaluateQuality } from "../../../src/validate/quality/evaluate.js";
import { benchmark, bindings, missing, policy } from "./fixtures.js";

// Each probe, address and answer in this file is synthetic.
const importedAt = "2026-12-31T12:00:00.000Z";
const seconds = Date.parse(importedAt) / 1000;
const frankfurt: [number, number] = [8.68, 50.11];
const newYork: [number, number] = [-74.0, 40.71];

const probe = (
	id: number,
	tags: string[] = ["home"],
	changes: Partial<Probe> = {},
): Probe =>
	probeSchema.parse({
		id,
		address_v4: `9.0.0.${id}`,
		address_v6: null,
		asn_v4: 64000 + id,
		asn_v6: null,
		country_code: "DE",
		geometry: { type: "Point", coordinates: frankfurt },
		is_anchor: false,
		is_public: true,
		tags: tags.map((slug) => ({ slug, name: slug })),
		...changes,
	});
const answer = (
	id: number,
	changes: Partial<Answer> = {},
	name: string | string[] = ["FRA.cf.f.root-servers.org"],
	rt = 4,
): Answer =>
	answerSchema.parse({
		prb_id: id,
		from: `9.0.0.${id}`,
		timestamp: seconds - 60,
		result: { rt, answers: [{ RDATA: name }] },
		...changes,
	});
const run = (probes: Probe[], answers = probes.map((p) => answer(p.id))) =>
	importAtlas({ version: "atlas-test", importedAt, probes, answers });

it("writes a restricted, pending observation without a place name", () => {
	const { benchmark, summary, misplaced } = run([probe(1)]);
	expect(benchmark.observations).toEqual([
		{
			id: "atlas-1-v4",
			ip: "9.0.0.1",
			networkAsn: 64001,
			networkType: "residential",
			split: "evaluation",
			observedAt: "2026-12-31T11:59:00.000Z",
			expiresAt: "2027-02-14T11:59:00.000Z",
			origin: "independent-observation",
			permittedUse: "restricted",
			evidenceSha256: expect.stringMatching(/^[a-f0-9]{64}$/),
			review: { state: "pending", reviewerId: null, reviewedAt: null },
			expected: {
				country: "DE",
				region: null,
				city: null,
				coordinates: { lat: 50.11, lng: 8.68, uncertaintyKm: 5 },
			},
		},
	]);
	expect(misplaced).toEqual([]);
	expect(summary).toMatchObject({
		probes: { supplied: 1, kept: 1, removed: {} },
		addresses: { kept: 1, removed: {} },
		observations: {
			family: { "4": 1 },
			networkType: { residential: 1 },
			country: { DE: 1 },
			networks: 1,
		},
	});
});

it.each([
	["incomplete", probe(1, ["home"], { geometry: null })],
	["incomplete", probe(1, ["home"], { country_code: null })],
	["geoip-location", probe(1, ["home", "system-auto-geoip-city"])],
	["geoip-location", probe(1, ["home", "system-auto-geoip-country"])],
	["disputed-location", probe(1, ["home", "system-geoloc-disputed"])],
])("removes a probe with the reason %s", (reason, removed) => {
	const { benchmark, summary } = run([removed, probe(2)]);
	expect(benchmark.observations.map((row) => row.id)).toEqual(["atlas-2-v4"]);
	expect(summary.probes).toEqual({
		supplied: 2,
		kept: 1,
		removed: { [reason]: 1 },
	});
});

it.each<[string, Answer]>([
	["has no result", answer(1, { result: undefined })],
	["has no server name", answer(1, { result: { rt: 4 } })],
	["has an empty server name", answer(1, {}, [])],
	["names an unknown server", answer(1, {}, "resolver.example")],
	["names an unknown airport", answer(1, {}, "QQQ.cf.f.root-servers.org")],
	["is too old", answer(1, { timestamp: seconds - 86_401 })],
	["is in the future", answer(1, { timestamp: seconds + 1 })],
])("does not accept a location if the answer %s", (_, bad) => {
	const { benchmark, summary } = run([probe(1)], [bad]);
	expect(benchmark.observations).toEqual([]);
	expect(summary.probes.removed).toEqual({ "location-not-checked": 1 });
});

it.each([
	"p3.fra.eroot",
	"p3.fra2.eroot",
	"c01.FRA.eroot",
	"fra1f.f.root-servers.org",
])("reads the site from the server name %s", (name) => {
	const near = run([probe(1)], [answer(1, {}, name)]);
	expect(near.benchmark.observations).toHaveLength(1);
	const far = run(
		[probe(1, ["home"], { geometry: { coordinates: newYork } })],
		[answer(1, {}, name)],
	);
	expect(far.summary.probes.removed).toEqual({ "impossible-location": 1 });
});

it("records the addresses of a probe that cannot be at its location", () => {
	const wrong = probe(1, ["home"], { geometry: { coordinates: newYork } });
	const { benchmark, misplaced } = run([wrong]);
	expect(benchmark.observations).toEqual([]);
	expect(misplaced).toEqual([
		{
			ip: "9.0.0.1",
			lat: 40.71,
			lng: -74,
			impossibleKm: expect.closeTo(5709, -2),
		},
	]);
});

it("uses each answer of a probe, not only the slowest one", () => {
	const wrong = probe(1, ["home"], { geometry: { coordinates: newYork } });
	const answers = [answer(1, {}, undefined, 200), answer(1)];
	expect(run([wrong], answers).misplaced).toHaveLength(1);
	expect(run([wrong], answers.slice(0, 1)).misplaced).toHaveLength(0);
});

it.each([
	["asn_v4", { asn_v4: 14593 }],
	["asn_v6", { asn_v6: 14593 }],
])("permits the speed of light in space for Starlink (%s)", (_, network) => {
	// 50 ms is 4,997 km in fiber and 7,495 km in space. The distance is 6,200 km.
	const place = { geometry: { coordinates: newYork } };
	const answers = [answer(1, {}, undefined, 50)];
	expect(run([probe(1, [], place)], answers).misplaced).toHaveLength(1);
	expect(
		run([probe(1, [], { ...place, ...network })], answers).misplaced,
	).toHaveLength(0);
});

it("keeps an address only if a measurement came from it", () => {
	const both = probe(1, ["home"], { address_v6: "2a00::1", asn_v6: 64001 });
	const sources = (...from: (string | undefined)[]) =>
		run(
			[both],
			from.map((value) => answer(1, { from: value })),
		);
	expect(sources("9.0.0.1", "2A00:0::1").summary.addresses).toEqual({
		kept: 2,
		removed: {},
	});
	for (const other of ["9.0.0.99", "", undefined])
		expect(sources(other, "2a00::1").summary.addresses).toEqual({
			kept: 1,
			removed: { "address-not-confirmed": 1 },
		});
});

it("uses the time of the newest measurement from the address", () => {
	const { benchmark } = run(
		[probe(1)],
		[
			answer(1, { timestamp: seconds - 600 }),
			answer(1, { timestamp: seconds - 30 }),
			answer(1, { timestamp: seconds - 10, from: "9.0.0.99" }),
		],
	);
	expect(benchmark.observations[0].observedAt).toBe("2026-12-31T11:59:30.000Z");
});

it.each<[string, string[], Partial<Probe>]>([
	["residential", ["home"], {}],
	["hosting", ["datacentre"], {}],
	["hosting", ["datacenter"], {}],
	["hosting", [], { is_anchor: true }],
	["institutional", ["office"], {}],
	["institutional", ["academic"], {}],
	["mobile", ["home", "lte"], {}],
	["vpn", ["home", "vpn"], {}],
	["unknown", [], {}],
	["unknown", ["home", "datacentre"], {}],
])("gives the network type %s for %j", (type, tags, changes) => {
	const { benchmark } = run([probe(1, tags, changes)]);
	expect(benchmark.observations[0].networkType).toBe(type);
});

it("identifies an IPv6 tunnel only for the IPv6 address", () => {
	const tunnel = probe(1, ["home", "ipv6-tunnel"], {
		address_v6: "2a00::1",
		asn_v6: 6939,
	});
	const { benchmark } = run(
		[tunnel],
		[answer(1), answer(1, { from: "2a00::1" })],
	);
	expect(benchmark.observations.map((row) => row.networkType)).toEqual([
		"residential",
		"vpn",
	]);
});

it("keeps one probe for a shared address, or none if the locations disagree", () => {
	const shared = { address_v4: "9.0.0.1" };
	const answers = [1, 2].map((id) => answer(id, { from: "9.0.0.1" }));
	const same = run([probe(2, ["home"], shared), probe(1)], answers);
	expect(same.benchmark.observations.map((row) => row.id)).toEqual([
		"atlas-1-v4",
	]);
	expect(same.summary.addresses.removed).toEqual({ "duplicate-address": 1 });
	const other = { ...shared, geometry: { coordinates: [8.68, 50.31] } };
	const apart = run(
		[probe(1), probe(2, ["home"], other as Partial<Probe>)],
		answers,
	);
	expect(apart.benchmark.observations).toEqual([]);
	expect(apart.summary.addresses.removed).toEqual({
		"conflicting-locations": 2,
	});
});

it("counts a probe one time if two pages contain it", () => {
	expect(run([probe(1), probe(1)]).summary.probes.supplied).toBe(1);
});

it("gives the evaluator a benchmark that it scores only after the approval", () => {
	const pending = run(Array.from({ length: 6 }, (_, i) => probe(i + 1)));
	const minimumRates = { lookup: 1, country: 1, within50km: 1 };
	const rules = policy();
	const evaluate = (value: unknown) =>
		evaluateQuality({
			benchmark: value,
			policy: {
				...rules,
				requireBaseline: false,
				maxObservationAgeDays: 45,
				segments: rules.segments.map((row) => ({
					...row,
					minimumRates,
					maximumDrops: {},
				})),
			},
			releaseId: "test-export",
			assessedAt: "2027-01-05T00:00:00Z",
			inputs: { ...bindings, baselineSha256: null },
			lookup: () => ({
				...missing,
				found: true,
				country: "DE",
				coordinates: { lat: 50.2, lng: 8.7 },
			}),
		});
	expect(evaluate(pending.benchmark).selection).toEqual({
		supplied: 6,
		selected: 0,
		excluded: { unapproved: 6 },
	});
	const approved = approveBenchmark(pending.benchmark, "reviewer", importedAt);
	const report = evaluate(approved);
	expect(report.selection).toEqual({ supplied: 6, selected: 6, excluded: {} });
	const home = report.segments.find((row) => row.scope.value === "residential");
	const rate = (key: QualityMetric) => home?.current.metrics[key].rate;
	expect([rate("country"), rate("within50km"), rate("city")]).toEqual([
		1,
		1,
		null,
	]);
});

it("does not approve a file again, or a file without independent evidence", () => {
	const approve = (value: unknown) =>
		approveBenchmark(value, "reviewer", importedAt);
	const { benchmark: pending } = run([probe(1)]);
	expect(() => approve(approve(pending))).toThrow("already has a review");
	const message = "Only a benchmark with independent observations";
	expect(() => approve({ ...pending, observations: [] })).toThrow(message);
	expect(() => approve({ ...benchmark(), kind: "synthetic" })).toThrow(message);
});

it("counts the results that agree with a false location", () => {
	const row = (id: number, impossibleKm: number) => ({
		ip: `9.0.0.${id}`,
		lat: 40.71,
		lng: -74,
		impossibleKm,
	});
	const results: Record<string, { lat: number; lng: number } | null> = {
		"9.0.0.1": { lat: 40.8, lng: -74 },
		"9.0.0.2": { lat: 50.11, lng: 8.68 },
		"9.0.0.3": null,
		"9.0.0.4": { lat: 40.71, lng: -74 },
	};
	expect(
		testIndependence(
			[row(1, 500), row(2, 900), row(3, 900), row(4, 499)],
			(ip) => ({ coordinates: results[ip] }),
		),
	).toEqual({
		all: { addresses: 4, withCoordinates: 3, nearFalseLocation: 2 },
		farMisplaced: { addresses: 3, withCoordinates: 2, nearFalseLocation: 1 },
	});
});
