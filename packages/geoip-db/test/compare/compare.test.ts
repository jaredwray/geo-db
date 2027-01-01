import {
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32, deflateRawSync } from "node:zlib";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import settings from "../../config/weekly-build.json";
import { compareDatabases } from "../../src/compare/command.js";
import {
	openGeoLite2,
	openIp2Location,
	readIpapi,
} from "../../src/compare/databases.js";
import { snapshotFile } from "../../src/sources/snapshot.js";
import { fixture } from "../export/fixture.js";
import { missing } from "../validate/quality/fixtures.js";
import { policy } from "../validate/release/fixtures.js";

// The release download and the two file formats have their own tests.
const external = vi.hoisted(() => ({
	fetchRelease: vi.fn(),
	open: vi.fn(),
	getAll: vi.fn(),
	close: vi.fn(),
}));
vi.mock("../../src/publish/download.js", () => external);
vi.mock("maxmind", () => external);
vi.mock("ip2location-nodejs", () => ({
	IP2Location: class {
		open() {}
		getAll = external.getAll;
		getDatabaseVersion = () => "2027.1.2";
		close = external.close;
	},
}));

const london = { lat: 51.50853, lng: -0.12574 };
const found = (country: string | null, coordinates: typeof london | null) => ({
	...missing,
	found: true,
	country,
	coordinates,
});
let directory: string;
beforeEach(() => {
	directory = mkdtempSync(join(tmpdir(), "compare-test-"));
	vi.resetAllMocks();
	vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
	rmSync(directory, { recursive: true, force: true });
});

/** A ZIP archive with one file. Its date is January 2, 2027. */
function zip(name: string, text: string) {
	const data = deflateRawSync(text);
	const common = Buffer.alloc(26);
	common.writeUInt16LE(20, 0);
	common.writeUInt16LE(8, 4);
	common.writeUInt16LE(((2027 - 1980) << 9) | (1 << 5) | 2, 8);
	common.writeUInt32LE(crc32(text), 10);
	common.writeUInt32LE(data.length, 14);
	common.writeUInt32LE(Buffer.byteLength(text), 18);
	common.writeUInt16LE(name.length, 22);
	const local = Buffer.concat([Buffer.from("PK\x03\x04"), common]);
	const central = Buffer.concat([
		Buffer.from("PK\x01\x02\x14\x00"),
		common,
		Buffer.alloc(14),
		Buffer.from(name),
	]);
	const end = Buffer.alloc(22);
	end.write("PK\x05\x06");
	end.writeUInt16LE(1, 8);
	end.writeUInt16LE(1, 10);
	end.writeUInt32LE(central.length, 12);
	end.writeUInt32LE(local.length + name.length + data.length, 16);
	return Buffer.concat([local, Buffer.from(name), data, central, end]);
}
const ipapi = (...rows: string[]) =>
	zip(
		"data/locations.csv",
		["start_ip,end_ip,country_code,latitude,longitude", ...rows].join("\n"),
	);
function save(name: string, bytes: Buffer | string) {
	const path = join(directory, name);
	writeFileSync(path, bytes);
	return path;
}

it("uses the smallest ipapi.is range, in any order, for IPv4 and IPv6", async () => {
	const archives = [
		save(
			"v4.zip",
			ipapi(
				"9.0.0.0,9.0.0.255,US,1,1",
				"9.0.0.4,9.0.0.7,GB,51.50853,-0.12574",
				"9.0.0.0,9.0.0.127,FR,2,2",
				"200.0.0.1,200.0.0.1,BR,3,3",
			),
		),
		save(
			"v6.zip",
			ipapi("2001:4860:0:0:0:0:0:0,2001:4860:0:0:0:0:0:ffff,DE,4,4"),
		),
	];
	const reader = await readIpapi(archives, [
		"2001:4860::1",
		"200.0.0.1",
		"200.0.0.2",
		"9.0.0.3",
		"9.0.0.4",
		"9.0.0.7",
		"9.0.0.8",
		"9.0.0.200",
	]);
	expect(reader.version).toBe("2027-01-02");
	expect(reader.lookup("9.0.0.3").country).toBe("FR");
	expect(reader.lookup("9.0.0.4")).toEqual(found("GB", london));
	expect(reader.lookup("9.0.0.7").country).toBe("GB");
	expect(reader.lookup("9.0.0.8").country).toBe("FR");
	expect(reader.lookup("9.0.0.200").country).toBe("US");
	expect(reader.lookup("200.0.0.1").country).toBe("BR");
	expect(reader.lookup("200.0.0.2")).toEqual(missing);
	expect(reader.lookup("2001:4860::1").country).toBe("DE");
});
it("refuses an ipapi.is archive that is not complete", async () => {
	await expect(
		readIpapi([save("other.zip", zip("readme.txt", "x"))], []),
	).rejects.toThrow("No CSV file in");
	const damaged = ipapi("9.0.0.0,9.0.0.255,US,1,1");
	damaged.fill(0xff, 48, 60);
	await expect(
		readIpapi([save("damaged.zip", damaged)], ["9.0.0.1"]),
	).rejects.toThrow();
});

it("reads GeoLite2 City and refuses a different MaxMind database", async () => {
	const metadata = {
		databaseType: "GeoLite2-City",
		buildEpoch: new Date("2026-12-29T14:00:00Z"),
	};
	const rows: Record<string, unknown> = {
		"9.0.0.1": {
			country: { iso_code: "GB" },
			location: { latitude: london.lat, longitude: london.lng },
		},
		"9.0.0.2": { registered_country: { iso_code: "US" } },
	};
	external.open.mockResolvedValue({
		metadata,
		get: (ip: string) => rows[ip] ?? null,
	});
	const reader = await openGeoLite2("city.mmdb");
	expect(reader.version).toBe("2026-12-29");
	expect(reader.lookup("9.0.0.1")).toEqual(found("GB", london));
	expect(reader.lookup("9.0.0.2")).toEqual(found(null, null));
	expect(reader.lookup("9.0.0.3")).toEqual(missing);
	metadata.databaseType = "GeoIP2-City";
	await expect(openGeoLite2("city.mmdb")).rejects.toThrow(
		"Expected GeoLite2-City, not GeoIP2-City",
	);
});
it("counts an IP2Location address without a location as missing", () => {
	const reader = openIp2Location("db11.bin");
	expect(reader.version).toBe("2027-01-02");
	external.getAll.mockReturnValueOnce({
		countryShort: "GB",
		latitude: london.lat,
		longitude: london.lng,
	});
	expect(reader.lookup("9.0.0.1")).toEqual(found("GB", london));
	external.getAll.mockReturnValueOnce({
		countryShort: "-",
		latitude: 0,
		longitude: 0,
	});
	expect(reader.lookup("9.0.0.1")).toEqual(missing);
	external.getAll.mockReturnValueOnce(null);
	expect(reader.lookup("9.0.0.1")).toEqual(missing);
});

const pin = {
	releaseId: "2026-09-20.123456789.1",
	manifestSha256: "a".repeat(64),
};
/** Two London probes, a data center, and two probes that the filters remove. */
async function serve() {
	const probe = (id: number, tag: string, lng = london.lng) => ({
		id,
		address_v4: `9.0.0.${id}`,
		address_v6: id === 1 ? "2001:4860::1" : null,
		asn_v4: 64000 + id,
		asn_v6: id === 1 ? 64001 : null,
		country_code: "GB",
		geometry: { type: "Point", coordinates: [lng, london.lat] },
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
			result: { rt: 20, answers: [{ RDATA: ["FRA.cf.f.root-servers.org"] }] },
		}),
	);
	const release = join(directory, "release");
	mkdirSync(release);
	renameSync((await fixture(release)).path, join(release, "canonical.sqlite"));
	external.fetchRelease.mockResolvedValue({ path: release });
	vi.stubGlobal("fetch", async (url: string) => {
		if (url.endsWith("IPv4.csv.zip"))
			return new Response(
				ipapi(`9.0.0.0,9.0.0.1,GB,${london.lat},${london.lng}`),
			);
		if (url.endsWith("IPv6.csv.zip"))
			return new Response(ipapi("2001:4860::,2001:4860::5,GB,52.2,-0.12574"));
		if (url === "https://download.geo-db.org/latest.json")
			return Response.json({
				schemaVersion: "2",
				publicationId: "compare-test",
				publishedAt: "2026-09-22T16:00:00Z",
				...pin,
				order: {
					createdAt: "2026-09-20T00:23:00Z",
					runId: "123456789",
					runAttempt: "1",
				},
				manifestKey: `releases/${pin.releaseId}/manifest.json`,
				previousReleaseId: null,
				action: "publish",
				reason: null,
			});
		return Response.json(
			url.includes("/probes/")
				? { count: results.length, results }
				: url.includes("/10304/")
					? answers
					: [],
		);
	});
}
const configuration = () => ({
	settings: {
		...settings,
		benchmark: {
			...settings.benchmark,
			minimumAddresses: {
				all: 3,
				ipv4: 2,
				ipv6: 1,
				residential: 2,
				hosting: 1,
			},
			minimumKeptPercent: 50,
			minimumRemovedProbes: { geoipLocation: 1, impossibleLocation: 1 },
		},
	},
	policy: policy(),
});
const rates = (
	{ databases }: Awaited<ReturnType<typeof compareDatabases>>["comparison"],
	group: string,
) =>
	Object.fromEntries(
		databases.map(({ id, segments }) => {
			const row = segments.find(({ scope }) => scope.value === group);
			return [
				id,
				row && [
					row.samples,
					...Object.values(row.metrics).map(({ correct }) => correct),
				],
			];
		}),
	);

it("scores each database on the same addresses and saves totals only", async () => {
	await serve();
	external.open.mockResolvedValue({
		metadata: {
			databaseType: "GeoLite2-City",
			buildEpoch: new Date("2026-12-29T14:00:00Z"),
		},
		get: () => ({
			country: { iso_code: "GB" },
			location: { latitude: london.lat, longitude: london.lng },
		}),
	});
	external.getAll.mockReturnValue(null);
	const geolite2 = save("city.mmdb", "city");
	const ip2location = save("db11.bin", "db11");
	const outputDirectory = join(directory, "output");
	const result = await compareDatabases(
		{ outputDirectory, geolite2, ip2location },
		configuration(),
	);
	expect(external.fetchRelease.mock.calls[0][1]).toMatchObject({ pin });
	// The values are: samples, correct country, within 50 km, within 100 km.
	expect(rates(result.comparison, "all")).toEqual({
		"geo-db": [3, 1, 1, 1],
		geolite2: [3, 3, 3, 3],
		ip2location: [3, 0, 0, 0],
		ipapi: [3, 2, 1, 2],
	});
	expect(rates(result.comparison, "hosting").ipapi).toEqual([1, 0, 0, 0]);
	expect(rates(result.comparison, "mobile").ipapi).toBeUndefined();
	expect(
		result.comparison.databases.map(({ id, version, files }) => [
			id,
			version,
			files.length,
		]),
	).toEqual([
		["geo-db", pin.releaseId, 1],
		["geolite2", "2026-12-29", 1],
		["ip2location", "2027-01-02", 1],
		["ipapi", "2027-01-02", 2],
	]);
	expect(result.comparison.databases[1].files).toEqual([
		(await snapshotFile(geolite2)).sha256,
	]);
	expect(Object.keys(result.independence)).toHaveLength(4);
	expect(external.close).toHaveBeenCalledOnce();

	const text = readFileSync(join(outputDirectory, "comparison.json"), "utf8");
	expect(JSON.parse(text)).toEqual(result.comparison);
	expect(text).not.toMatch(/9\.0\.0\.|2001:|51\.5/);
	expect(statSync(outputDirectory).mode & 0o777).toBe(0o700);
});
it("omits a database that has no file", async () => {
	await serve();
	const { comparison } = await compareDatabases(
		{ outputDirectory: join(directory, "output") },
		configuration(),
	);
	expect(comparison.databases.map(({ id }) => id)).toEqual(["geo-db", "ipapi"]);
});
it("saves no results if the policy or the import is not valid", async () => {
	await serve();
	const future = configuration();
	future.policy.quality.review.reviewedAt = "9999-01-01T00:00:00Z";
	const unusual = configuration();
	unusual.settings.benchmark.minimumAddresses.all = 4;
	for (const [name, config, message] of [
		["future", future, "policy-time: Policy review cannot occur after"],
		["unusual", unusual, "The import is not usual: addresses: 3, minimum 4"],
	] as const) {
		const outputDirectory = join(directory, name);
		await expect(compareDatabases({ outputDirectory }, config)).rejects.toThrow(
			message,
		);
		expect(readdirSync(outputDirectory)).not.toContain("comparison.json");
	}
});
