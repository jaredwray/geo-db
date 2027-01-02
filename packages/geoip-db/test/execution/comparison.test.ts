import { execFileSync } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { comparisonSchema } from "@geo-db/contracts";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { compareBuild } from "../../src/execution/comparison.js";
import { ipapi, zip } from "../compare/zip.js";
import { fixture as databaseFixture } from "../export/fixture.js";
import { benchmark } from "../validate/quality/fixtures.js";
import { fixture } from "./fixture.js";

// The handoff and the two file formats have their own tests.
const external = vi.hoisted(() => ({
	restoreHandoff: vi.fn(),
	open: vi.fn(),
	lookup: vi.fn(),
}));
vi.mock("../../src/execution/handoff.js", () => external);
vi.mock("maxmind", () => external);
vi.mock("ip2location-nodejs", () => ({
	IP2Location: class {
		#path = "";
		open(path: string) {
			this.#path = path;
		}
		getAll = (ip: string) => external.lookup(ip, this.#path);
		getDatabaseVersion = () => "2027.1.1";
		close() {}
	},
}));

const rows = benchmark().observations;
const answer = (ip: string) => {
	const row = rows.find((row) => row.ip === ip) as (typeof rows)[number];
	return { country: row.expected.country, ...row.expected.coordinates };
};
const accounts = {
	MAXMIND_ACCOUNT_ID: "12",
	MAXMIND_LICENSE_KEY: "key",
	IP2LOCATION_TOKEN: "token",
};
let root: string, env: ReturnType<typeof fixture>;
let requests: { url: string; authorization?: string }[];
let ipapiRows: string[];
beforeEach(async () => {
	root = mkdtempSync(join(tmpdir(), "execution-comparison-"));
	// The fixture evidence is approved at this time.
	vi.useFakeTimers({ toFake: ["Date"] });
	vi.setSystemTime(new Date("2026-09-20T01:00:00Z"));
	env = fixture();
	env.seal();
	requests = [];
	vi.spyOn(console, "log").mockImplementation(() => {});

	const sqliteGzip = join(root, "sqliteGzip");
	const database = await databaseFixture(
		mkdirSync(join(root, "db"), { recursive: true }) as string,
	);
	writeFileSync(sqliteGzip, gzipSync(readFileSync(database.path)));
	external.restoreHandoff.mockResolvedValue({
		artifacts: { sqliteGzip: { path: sqliteGzip } },
	});
	external.open.mockResolvedValue({
		metadata: {
			databaseType: "GeoLite2-City",
			buildEpoch: new Date("2027-01-01T00:00:00Z"),
		},
		get: (ip: string) => {
			const { country, lat, lng } = answer(ip);
			return {
				country: { iso_code: country },
				location: { latitude: lat, longitude: lng },
			};
		},
	});
	external.lookup.mockImplementation((ip: string, path: string) => {
		const { country, lat, lng } = answer(ip);
		return readFileSync(path, "utf8") === "ip2location"
			? { countryShort: country, latitude: lat, longitude: lng }
			: null;
	});
	const folder = join(root, "GeoLite2-City_20270101");
	mkdirSync(folder);
	writeFileSync(join(folder, "GeoLite2-City.mmdb"), "geolite2");
	const tar = join(root, "geolite2.tar.gz");
	execFileSync("tar", ["-czf", tar, "-C", root, "GeoLite2-City_20270101"]);
	ipapiRows = rows.map(({ ip }) => {
		const { country, lat, lng } = answer(ip);
		return `${ip},${ip},${country},${lat},${lng}`;
	});
	vi.stubGlobal(
		"fetch",
		async (url: string, init?: { headers?: { authorization?: string } }) => {
			requests.push({ url, authorization: init?.headers?.authorization });
			if (url.startsWith("https://updates.maxmind.com/"))
				return new Response(readFileSync(tar));
			if (url.startsWith("https://www.ip2location.com/"))
				return new Response(zip("DB11.IPV6.BIN", "ip2location"));
			return new Response(
				ipapi(
					...ipapiRows.filter(
						(row) => row.includes(":") === url.includes("IPv6"),
					),
				),
			);
		},
	);
});
afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
	vi.resetAllMocks();
	rmSync(root, { recursive: true, force: true });
});
const compare = (environment: NodeJS.ProcessEnv = accounts) =>
	compareBuild(env, env.ticket, environment, mkdtempSync(join(root, "run-")));
const key = () => `releases/${env.ticket.releaseId}/comparison.json`;
const saved = () => env.api.objects.get(key())?.bytes.toString() ?? "";

it("saves the comparison of the build with its release, one time only", async () => {
	expect((await compare()).key).toBe(key());
	const comparison = comparisonSchema.parse(JSON.parse(saved()));
	expect(
		comparison.databases.map(({ id, version, segments }) => [
			id,
			version,
			segments[0].metrics.country.correct === segments[0].samples,
		]),
	).toEqual([
		["geo-db", env.ticket.releaseId, true],
		["geolite2", "2027-01-01", true],
		["ip2location", "2027-01-01", true],
		["ipapi", "2027-01-02", true],
	]);
	// The comparison must use the frozen benchmark of the release.
	expect(comparison.benchmark.sha256).toBe(env.execution.benchmark.sha256);
	expect(
		requests.find(({ url }) => url.includes("maxmind"))?.authorization,
	).toBe(`Basic ${Buffer.from("12:key").toString("base64")}`);
	expect(
		requests
			.filter(({ url }) => !url.includes("maxmind"))
			.every(({ authorization }) => authorization === undefined),
	).toBe(true);
	expect(vi.mocked(console.log).mock.calls.join()).not.toMatch(/token=|key/);

	const first = saved();
	requests = [];
	await compare();
	expect(saved()).toBe(first);
	expect(requests).toEqual([]);
});
it("omits IP2Location if it has no token", async () => {
	await compare({ ...accounts, IP2LOCATION_TOKEN: "" });
	expect(
		comparisonSchema.parse(JSON.parse(saved())).databases.map(({ id }) => id),
	).toEqual(["geo-db", "geolite2", "ipapi"]);
});
it.each(["account", "incomplete database"])(
	"saves nothing if there is a problem with the %s",
	async (problem) => {
		if (problem === "account")
			await expect(compare({})).rejects.toThrow("MAXMIND_ACCOUNT_ID");
		else {
			ipapiRows = ipapiRows.filter((row) => row.includes(":"));
			await expect(compare()).rejects.toThrow(
				"ipapi has the correct country for less than half of the IPv4 addresses",
			);
		}
		expect(saved()).toBe("");
	},
);
