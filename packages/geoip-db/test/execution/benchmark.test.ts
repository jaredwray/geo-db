import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { benchmarkSchema } from "@geo-db/contracts";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { admitExecution } from "../../src/execution/admit.js";
import { importTimeoutMs } from "../../src/execution/benchmark.js";
import { readExecution, restoreInputs } from "../../src/execution/inputs.js";
import type { BenchmarkImport } from "../../src/execution/schema.js";
import { fixture } from "./fixture.js";

const day = 86_400_000;
const latestKey = "benchmarks/latest.json";
let root: string, env: ReturnType<typeof fixture>, messages: string[];
beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "execution-benchmark-"));
	env = fixture();
	env.settings.benchmark = rules();
	messages = [];
	vi.spyOn(console, "log").mockImplementation(() => {});
	serve();
});
afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
	rmSync(root, { recursive: true, force: true });
});

const rules = (): BenchmarkImport => ({
	source: "ripe-atlas",
	approval: {
		reviewerId: "fixture-reviewer",
		reviewedAt: "2026-12-31T00:00:00Z",
		permissionSha256: "a".repeat(64),
	},
	minimumAddresses: { all: 3, ipv4: 2, ipv6: 1, residential: 2, hosting: 1 },
	minimumKeptPercent: 50,
	minimumRemovedProbes: { geoipLocation: 1, impossibleLocation: 1 },
});
/** Synthetic probes: a home with two families, a data center, and two that the filters remove. */
function serve() {
	const probe = (id: number, tag: string, lng = 8.68) => ({
		id,
		address_v4: `9.0.0.${id}`,
		address_v6: id === 1 ? "2001:4860::1" : null,
		asn_v4: 64000 + id,
		asn_v6: id === 1 ? 64001 : null,
		country_code: "DE",
		geometry: { type: "Point", coordinates: [lng, 50.11] },
		is_anchor: false,
		tags: [{ slug: tag }],
	});
	const results = [
		probe(1, "home"),
		probe(2, "datacentre"),
		probe(3, "system-auto-geoip-city"),
		probe(4, "home", -120),
	];
	const answers = ["9.0.0.1", "2001:4860::1", "9.0.0.2", "9.0.0.4"].map(
		(from) => ({
			prb_id: from.includes(":") ? 1 : Number(from.at(-1)),
			from,
			timestamp: Math.floor(Date.now() / 1000) - 60,
			result: { rt: 3, answers: [{ RDATA: ["FRA.cf.f.root-servers.org"] }] },
		}),
	);
	vi.stubGlobal("fetch", async (url: string) =>
		Response.json(
			url.includes("/probes/")
				? { count: results.length, results }
				: url.includes("/10304/")
					? answers
					: [],
		),
	);
}
/** Each admission is a new workflow run with its own directory. */
function admit(runId = "1") {
	env.invocation.order.runId = runId;
	return admitExecution(
		env,
		{
			settings: env.settings,
			invocation: env.invocation,
			runtime: env.runtime,
		},
		mkdtempSync(join(root, "run-")),
		(message) => messages.push(message),
	);
}
const benchmarkOf = async (ticket: Awaited<ReturnType<typeof admit>>) =>
	(await readExecution(env.control, ticket)).benchmark;
const stored = (key: string) =>
	env.control.objects.get(key)?.bytes.toString() ?? "";

it("freezes a new benchmark for each run and keeps the addresses out of the messages", async () => {
	const ticket = await admit();
	const restored = await restoreInputs(
		env.control,
		ticket,
		join(root, "restored"),
	);
	const benchmark = benchmarkSchema.parse(
		JSON.parse(readFileSync(restored.build.benchmark.path, "utf8")),
	);
	expect(benchmark.version).toBe(`atlas-${ticket.releaseId}`);
	expect(benchmark.observations.map((row) => row.ip)).toEqual([
		"9.0.0.1",
		"2001:4860::1",
		"9.0.0.2",
	]);
	for (const row of benchmark.observations)
		expect(row).toMatchObject({
			permittedUse: "aggregate-report",
			// A person did not examine these records. The report must not say so.
			review: { state: "approved", reviewerId: "atlas-import-rules" },
		});
	expect(messages).toEqual(["Benchmark import: 3 addresses in 2 networks."]);
	const summary = stored(
		`runs/${ticket.releaseId}/inputs/benchmark-import.json`,
	);
	expect(JSON.parse(summary).summary.addresses.kept).toBe(3);
	expect(summary).not.toContain("9.0.0.");

	const next = await benchmarkOf(await admit("2"));
	expect(next.sha256).not.toBe(restored.build.benchmark.sha256);
	expect(JSON.parse(stored(latestKey)).benchmark).toEqual(next);
	// A second delivery of the same request must not import again.
	vi.stubGlobal("fetch", () => {
		throw new Error("unexpected import");
	});
	expect(await admit("1")).toEqual(ticket);
});
it.each<[string, (value: BenchmarkImport) => void]>([
	["addresses: 3, minimum 4", (r) => (r.minimumAddresses.all = 4)],
	["IPv4 addresses: 2, minimum 3", (r) => (r.minimumAddresses.ipv4 = 3)],
	["IPv6 addresses: 1, minimum 2", (r) => (r.minimumAddresses.ipv6 = 2)],
	["home addresses: 2, minimum 3", (r) => (r.minimumAddresses.residential = 3)],
	[
		"data center addresses: 1, minimum 2",
		(r) => (r.minimumAddresses.hosting = 2),
	],
	["percent of the probes: 50, minimum 51", (r) => (r.minimumKeptPercent = 51)],
	[
		"probes with a GeoIP location: 1, minimum 2",
		(r) => (r.minimumRemovedProbes.geoipLocation = 2),
	],
	[
		"probes with an impossible location: 1, minimum 2",
		(r) => (r.minimumRemovedProbes.impossibleLocation = 2),
	],
])(
	"stops without an earlier benchmark if a rule fails (%s)",
	async (problem, change) => {
		const value = rules();
		change(value);
		env.settings.benchmark = value;
		await expect(admit()).rejects.toThrow(
			`no earlier benchmark exists. The import is not usual: ${problem}`,
		);
		expect(env.control.objects.has(latestKey)).toBe(false);
		expect([...env.control.objects.keys()].join()).not.toContain(
			"execution.json",
		);
	},
);
it.each(["benchmarks/latest.json", "execution.json"])(
	"permits a second try after the first try stops at %s",
	async (name) => {
		const write = env.control.put.bind(env.control);
		const failing = vi
			.spyOn(env.control, "put")
			.mockImplementation(async (key, ...rest) => {
				if (key.endsWith(name)) throw new Error("bucket fault");
				return write(key, ...rest);
			});
		await expect(admit()).rejects.toThrow("bucket fault");
		failing.mockRestore();
		const first = env.control.objects.get(latestKey)?.bytes.toString();
		const benchmark = await benchmarkOf(await admit());
		const latest = JSON.parse(stored(latestKey)).benchmark;
		expect(benchmark.sha256).toBe(latest.sha256);
		// After the request is saved, a second import gives a different request.
		if (first !== undefined) expect(stored(latestKey)).toBe(first);
	},
);
it("uses the last good benchmark and gives a warning if a filter finds nothing", async () => {
	const good = await benchmarkOf(await admit());
	const pointer = stored(latestKey);
	const value = rules();
	value.minimumRemovedProbes.impossibleLocation = 2;
	env.settings.benchmark = value;
	const { sha256, bytes, key } = await benchmarkOf(await admit("2"));
	expect({ sha256, bytes }).toEqual({ sha256: good.sha256, bytes: good.bytes });
	expect(key).toContain("runs/2026-09-20.2.1/inputs/");
	expect(stored(latestKey)).toBe(pointer);
	expect(messages.at(-1)).toMatch(
		/^Benchmark warning: This build uses the benchmark from .+ impossible location: 1, minimum 2$/,
	);
});
it("stops the downloads and uses the last good benchmark if the service does not answer", async () => {
	const good = await benchmarkOf(await admit());
	vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
	const request = vi.fn(
		(_url: string, { signal }: { signal: AbortSignal }) =>
			new Promise((_, reject) => {
				signal.addEventListener("abort", () => reject(signal.reason));
			}),
	);
	vi.stubGlobal("fetch", request);
	const pending = admit("2");
	await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(5));
	await vi.advanceTimersByTimeAsync(importTimeoutMs);
	expect((await benchmarkOf(await pending)).sha256).toBe(good.sha256);
	expect(messages.at(-1)).toContain("The import took too much time");
	expect(request).toHaveBeenCalledTimes(5);
});
it.each([
	[43, true],
	[44, false],
])(
	"examines the age of the last good benchmark (%i days)",
	async (age, accepted) => {
		await admit();
		const pointer = JSON.parse(stored(latestKey));
		pointer.importedAt = new Date(Date.now() - age * day).toISOString();
		env.control.set(latestKey, JSON.stringify(pointer));
		const value = rules();
		value.minimumAddresses.all = 4;
		env.settings.benchmark = value;
		const result = admit("2");
		if (accepted) await result;
		else await expect(result).rejects.toThrow("is too old");
	},
);
