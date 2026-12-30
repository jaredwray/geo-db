import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	values: {} as Record<string, string | boolean>,
	exists: vi.fn(),
	readdir: vi.fn(),
	get: vi.fn(),
	prepare: vi.fn(),
	closeDb: vi.fn(),
	city: vi.fn(),
	openMaxmind: vi.fn(),
	lookupIp2: vi.fn(),
	closeIp2: vi.fn(),
	samples: vi.fn(),
}));
vi.mock("node:fs", async (importOriginal) => ({
	...(await importOriginal<typeof import("node:fs")>()),
	existsSync: mocks.exists,
	readdirSync: mocks.readdir,
}));
vi.mock("node:util", async (importOriginal) => ({
	...(await importOriginal<typeof import("node:util")>()),
	parseArgs: () => ({ values: mocks.values }),
}));
vi.mock("dotenv", () => ({ default: { config: vi.fn() } }));
vi.mock("better-sqlite3", () => ({
	default: class {
		prepare = mocks.prepare;
		close = mocks.closeDb;
	},
}));
vi.mock("@maxmind/geoip2-node", () => ({
	Reader: { open: mocks.openMaxmind },
	AddressNotFoundError: class extends Error {},
}));
vi.mock("../../src/validate/ip2location", () => ({
	openIp2Reader: () => ({ lookup: mocks.lookupIp2, close: mocks.closeIp2 }),
}));
vi.mock("../../src/validate/ip-samples", () => ({
	getCuratedSamples: mocks.samples,
}));
vi.mock("../../src/validate/r2-download", () => ({
	createR2Client: vi.fn(),
	ensureGeoipDb: vi.fn(),
	ensureMaxmindDb: vi.fn(),
}));
vi.mock("../../src/validate/ai-disagreement", () => ({
	validateAllDisagreements: vi.fn(),
	validateAllGroundTruth: vi.fn(),
}));

const record = {
	country: "US",
	region: "Virginia",
	city: "Ashburn",
	postalCode: "20149",
	lat: 39,
	lng: -77,
	timezone: "America/New_York",
	geonameId: 1,
};
const maxmind = {
	country: { isoCode: record.country },
	subdivisions: [{ names: { en: record.region } }],
	city: { names: { en: record.city }, geonameId: 1 },
	postal: { code: record.postalCode },
	location: {
		latitude: record.lat,
		longitude: record.lng,
		timeZone: record.timezone,
	},
};
let dir: string;
let previousExitCode: typeof process.exitCode;

beforeEach(() => {
	vi.resetModules();
	vi.resetAllMocks();
	previousExitCode = process.exitCode;
	dir = mkdtempSync(path.join(os.tmpdir(), "verifier-cli-"));
	Object.assign(mocks.values, {
		db: "candidate.db",
		"mmdb-path": "reference.mmdb",
		output: path.join(dir, "report.json"),
		"distance-threshold": "100",
		"no-download": true,
		"no-ai": true,
	});
	mocks.exists.mockReturnValue(true);
	mocks.readdir.mockReturnValue([]);
	mocks.get.mockImplementation(() => ({ ...record }));
	mocks.prepare.mockReturnValue({ get: mocks.get });
	mocks.city.mockReturnValue(maxmind);
	mocks.openMaxmind.mockResolvedValue({ city: mocks.city });
	mocks.lookupIp2.mockReturnValue(record);
	mocks.samples.mockReturnValue([
		{
			ip: "192.0.2.1",
			version: 4,
			label: "synthetic",
			expectedCountry: "US",
			expectedRegion: "Virginia",
			expectedCity: "Ashburn",
		},
	]);
	vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
	process.exitCode = previousExitCode;
	vi.restoreAllMocks();
	rmSync(dir, { recursive: true, force: true });
});
async function run() {
	await import("../../scripts/validate-against-maxmind");
	return JSON.parse(readFileSync(mocks.values.output as string, "utf8"));
}

describe("legacy validation CLI wiring", () => {
	it("exits zero only for a passing saved report and closes resources", async () => {
		expect((await run()).verdict).toBe("PASS");
		expect(process.exitCode).toBe(0);
		expect(mocks.closeDb).toHaveBeenCalledOnce();
		expect(mocks.closeIp2).toHaveBeenCalledOnce();
	});

	it("records auto-discovered paths when a reader subsequently fails", async () => {
		mocks.values.db = "";
		mocks.values["mmdb-path"] = "";
		mocks.readdir.mockReturnValue(["geoip-2026-09-08.db"]);
		mocks.openMaxmind.mockRejectedValue(new Error("corrupt reader"));
		const report = await run();
		expect(report.meta.customDbPath).toBe(
			path.resolve(import.meta.dirname, "../../data/geoip-2026-09-08.db"),
		);
		expect(report.meta.maxmindPath).toBe(
			path.resolve(import.meta.dirname, "../../data/GeoIP2-City.mmdb"),
		);
		expect(process.exitCode).toBe(1);
	});

	it("preserves the resolved candidate when reference resolution fails", async () => {
		mocks.values["mmdb-path"] = "";
		mocks.exists.mockReturnValue(false);
		const report = await run();
		expect(report.meta.customDbPath).toBe(path.resolve("candidate.db"));
		expect(report.meta.maxmindPath).toBe("");
		expect(report.verdict).toBe("NEEDS_REVIEW");
		expect(process.exitCode).toBe(1);
	});
	it("fails 1-of-100 coverage with eligible ground truth denominators intact", async () => {
		const sample = mocks.samples()[0];
		mocks.samples.mockReturnValue(
			Array.from({ length: 100 }, (_, i) => ({
				...sample,
				ip: `192.0.2.${i}`,
			})),
		);
		mocks.get.mockReset().mockReturnValueOnce({ ...record });
		const report = await run();
		expect(report.verdict).toBe("NEEDS_REVIEW");
		expect(report.fieldStats.country.rate).toBe(0.01);
		expect(report.groundTruth.custom).toMatchObject({
			countryMatches: 1,
			countryTotal: 100,
			cityMatches: 1,
			cityTotal: 100,
		});
		expect(process.exitCode).toBe(1);
	});

	it("distinguishes a MaxMind not-found result from reader errors", async () => {
		const { AddressNotFoundError } = await import("@maxmind/geoip2-node");
		mocks.city.mockImplementation(() => {
			throw new AddressNotFoundError("missing");
		});
		const report = await run();
		expect(report.coverage.total).toBe(1);
		expect(report.coverage.foundInMaxmind).toBe(0);
		expect(process.exitCode).toBe(1);
	});

	it.each(["custom", "maxmind", "ip2", "alias JSON", "open", "close"])(
		"fails visibly and saves an incomplete report on %s errors",
		async (source) => {
			const fail = () => {
				throw new Error("corrupt data");
			};
			if (source === "custom") mocks.get.mockImplementation(fail);
			if (source === "maxmind") mocks.city.mockImplementation(fail);
			if (source === "ip2") mocks.lookupIp2.mockImplementation(fail);
			if (source === "alias JSON")
				mocks.get.mockReturnValue({ ...record, cityAliases: "{" });
			if (source === "open")
				mocks.openMaxmind.mockRejectedValue(new Error("cannot open"));
			if (source === "close") mocks.closeDb.mockImplementation(fail);
			const report = await run();
			expect(report.verdict).toBe("NEEDS_REVIEW");
			expect(report.coverage.total).toBe(0);
			expect(process.exitCode).toBe(1);
			expect(mocks.closeDb).toHaveBeenCalledOnce();
			if (source !== "open") expect(mocks.closeIp2).toHaveBeenCalledOnce();
		},
	);

	it.each(["candidate", "maxmind", "ip2", "threshold", "negative threshold"])(
		"saves a failure report for missing or invalid %s input",
		async (source) => {
			if (source === "candidate") mocks.values.db = "";
			if (source === "maxmind") {
				mocks.values["mmdb-path"] = "";
				mocks.exists.mockReturnValue(false);
			}
			if (source === "ip2") mocks.exists.mockReturnValue(false);
			if (source === "threshold") mocks.values["distance-threshold"] = "NaN";
			if (source === "negative threshold")
				mocks.values["distance-threshold"] = "-1";
			expect((await run()).verdict).toBe("NEEDS_REVIEW");
			expect(process.exitCode).toBe(1);
			expect(mocks.prepare).not.toHaveBeenCalled();
		},
	);
});
