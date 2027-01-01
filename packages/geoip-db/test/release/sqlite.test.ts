import { createHash } from "node:crypto";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { Readable } from "node:stream";
import { gzipSync } from "node:zlib";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("node:fs", async (importOriginal) => {
	const actual = await importOriginal<typeof import("node:fs")>();
	return {
		...actual,
		createReadStream: vi.fn(actual.createReadStream),
		rmSync: vi.fn(actual.rmSync),
	};
});

import * as candidate from "../../src/build/candidate.js";
import * as database from "../../src/db.js";
import * as geonames from "../../src/geonames/ingest.js";
import * as postal from "../../src/geonames/postal.js";
import { toUint32 } from "../../src/ip/ipv4.js";
import { to16ByteBEBuffer } from "../../src/ip/ipv6.js";
import {
	assertSQLiteIntegrity,
	buildPublicSQLite,
	PublicBuildFailure,
	publicRangeCounts,
	readGzipLines,
	validatePublicRanges,
} from "../../src/release/sqlite.js";
import {
	defaultReleaseSources,
	sourceArchiveSchema,
} from "../../src/sources/archive.js";

const fixtures = resolve(import.meta.dirname, "../fixtures");
const actualFs = await vi.importActual<typeof import("node:fs")>("node:fs");
const locationRows = [
	"1.0.0.0,1.0.0.255,OC,AU,Queensland,Brisbane,-27.4679,153.0281",
	"8.8.8.0,8.8.8.255,NA,US,California,Los Angeles,34.05223,-118.24368",
	"9.0.0.0,9.0.0.255,AF,GH,,Zero Place,0,0",
	"11.0.0.0,11.0.0.255,NA,ZZ, , , , ",
	"12.0.0.0,12.0.0.1,NA,AA,,,,",
	"192.0.1.255,192.0.3.0,NA,US,,,,",
	"2001:4860::1,2001:4860::2,EU,GB,England,London,51.50853,-0.12574",
	"2001:db7:ffff:ffff:ffff:ffff:ffff:ffff,2001:db9::,NA,US,,,,",
	"10.0.0.0,10.255.255.255,NA,US,,,,",
];
const asnV4 = [
	"# comment",
	"",
	"1.0.0.0\t1.0.0.127\t13335\tAU\tCLOUDFLARENET",
	"1.0.0.128\t1.0.0.255\t13336\tUS\tOTHER",
	"8.8.8.0\t8.8.8.255\t15169\tUS\tGOOGLE",
	"9.9.9.0\t9.9.9.255\t4294967295\tUnknown\t",
	"10.0.0.0\t10.255.255.255\t1\tUS\tReserved",
	"11.0.0.0\t11.0.0.255\t0\tZZ\tNot routed",
];
const asnV6 = [
	"2001:4860::1\t2001:4860::1\t15169\tUS\tGOOGLE\r",
	"2001:4860::2\t2001:4860::3\t13335\tAU\tCLOUDFLARENET",
	"fc00::\tfdff:ffff:ffff:ffff:ffff:ffff:ffff:ffff\t1\tUS\tReserved",
];
let directory: string;
beforeEach(() => {
	directory = fs.mkdtempSync(join(tmpdir(), "public-sqlite-"));
	vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
	vi.restoreAllMocks();
	vi.mocked(fs.createReadStream).mockImplementation(actualFs.createReadStream);
	vi.mocked(fs.rmSync).mockImplementation(actualFs.rmSync);
	fs.rmSync(directory, { recursive: true, force: true });
});

function digest(bytes: Buffer): string {
	return createHash("sha256").update(bytes).digest("hex");
}

function input() {
	const sourceDirectory = join(directory, "sources");
	fs.mkdirSync(sourceDirectory);
	const bytes: Record<string, Buffer> = {
		geonames: fs.readFileSync(join(fixtures, "geonames-sample.zip")),
		geonames_postal: fs.readFileSync(
			join(fixtures, "postal-release-sample.zip"),
		),
		dbip: gzipSync(locationRows.join("\n")),
		iptoasn_v4: gzipSync(asnV4.join("\n")),
		iptoasn_v6: gzipSync(asnV6.join("\n")),
	};
	const files: Record<string, string> = {};
	const sources = defaultReleaseSources(new Date("2026-09-01T00:00:00Z")).map(
		({ format, ...metadata }) => {
			files[metadata.id] = join(sourceDirectory, `${metadata.id}.snapshot`);
			fs.writeFileSync(files[metadata.id], bytes[metadata.id]);
			const sha256 = digest(bytes[metadata.id]);
			return {
				source: {
					...metadata,
					sha256,
					bytes: bytes[metadata.id].length,
					retrievedAt: "2026-09-01T00:00:00Z",
					checkedAt: "2026-09-01T00:00:00Z",
					lastModified: null,
					httpEtag: null,
				},
				format,
				key: `sources/${metadata.id}/${sha256}/original`,
			};
		},
	);
	return {
		releaseId: "test-release",
		archive: sourceArchiveSchema.parse({
			schemaVersion: "1",
			releaseId: "archived-release",
			definitionSha256: "a".repeat(64),
			createdAt: "2026-09-01T00:00:00Z",
			sources,
		}),
		files,
		outputPath: join(directory, "output", "database.sqlite"),
	};
}
function replaceSource(
	options: ReturnType<typeof input>,
	id: string,
	bytes: Buffer,
) {
	fs.writeFileSync(options.files[id], bytes);
	const entry = options.archive.sources.find((entry) => entry.source.id === id);
	if (!entry) throw new Error("Unknown test source");
	entry.source.sha256 = digest(bytes);
	entry.source.bytes = bytes.length;
	entry.key = `sources/${id}/${entry.source.sha256}/original`;
}
function v4(ip: string) {
	const buffer = Buffer.alloc(4);
	buffer.writeUInt32BE(toUint32(ip));
	return buffer;
}
function query(path: string, sql: string) {
	const db = new Database(path, { readonly: true, fileMustExist: true });
	try {
		return db.prepare(sql).all();
	} finally {
		db.close();
	}
}
async function failure(options: ReturnType<typeof input>) {
	const error = await buildPublicSQLite(options).catch(
		(error: unknown) => error,
	);
	expect(error).toBeInstanceOf(PublicBuildFailure);
	expect(fs.existsSync(options.outputPath)).toBe(false);
	return error as PublicBuildFailure;
}

describe("public SQLite build", () => {
	it("retains regional ASN allocations while leaving their country unknown", async () => {
		const options = input();
		replaceSource(
			options,
			"iptoasn_v4",
			gzipSync("1.0.0.0\t1.0.0.9\t123\tEU\tEurope region\n"),
		);
		replaceSource(
			options,
			"iptoasn_v6",
			gzipSync("2001:4860::1\t2001:4860::3\t456\tAP\tAsia Pacific region\n"),
		);
		const build = await buildPublicSQLite(options);
		expect(
			query(
				build.path,
				"SELECT asn, organization, registrationCountryCode, sourceIds FROM asns ORDER BY family",
			),
		).toEqual([
			{
				asn: 123,
				organization: "Europe region",
				registrationCountryCode: null,
				sourceIds: '["iptoasn_v4"]',
			},
			{
				asn: 456,
				organization: "Asia Pacific region",
				registrationCountryCode: null,
				sourceIds: '["iptoasn_v6"]',
			},
		]);
	});
	it("seals independent IPv4/IPv6 ranges, explicit unknowns, provenance, and reproducible metadata", async () => {
		const options = input();
		const build = await buildPublicSQLite(options);
		expect(build.cleanupErrors).toEqual([]);
		expect(build.counts).toEqual({
			locationsV4: 7,
			locationsV6: 3,
			asnsV4: 4,
			asnsV6: 2,
		});
		expect(build.sha256).toBe(digest(fs.readFileSync(build.path)));
		expect(build.bytes).toBe(fs.statSync(build.path).size);
		expect(build.sourceSetSha256).toBe(
			digest(Buffer.from(JSON.stringify(options.archive))),
		);
		expect(fs.readdirSync(dirname(build.path))).toEqual(["database.sqlite"]);
		const db = new Database(build.path, {
			readonly: true,
			fileMustExist: true,
		});
		try {
			expect(db.pragma("journal_mode", { simple: true })).toBe("delete");
			expect(db.pragma("user_version", { simple: true })).toBe(3);
			expect(db.pragma("freelist_count", { simple: true })).toBe(0);
			expect(() => assertSQLiteIntegrity(db)).not.toThrow();
			expect(() => validatePublicRanges(db)).not.toThrow();
			expect(publicRangeCounts(db)).toEqual(build.counts);
			expect(
				db
					.prepare(
						"SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
					)
					.all(),
			).toEqual([
				{ name: "asns" },
				{ name: "locations" },
				{ name: "release_metadata" },
			]);
			const location = (ip: string) =>
				db
					.prepare("SELECT * FROM locations WHERE family=4 AND start=?")
					.get(v4(ip));
			expect(location("1.0.0.0")).toMatchObject({
				start: v4("1.0.0.0"),
				end: v4("1.0.0.255"),
				country: "Australia",
				countryCode: "AU",
				region: "Queensland",
				city: "Brisbane",
				geonameId: null,
				postalCode: null,
				timezone: null,
			});
			expect(location("8.8.8.0")).toMatchObject({
				geonameId: 5368361,
				postalCode: "90012",
				timezone: "America/Los_Angeles",
				provenance: JSON.stringify({
					country: ["dbip"],
					countryCode: ["dbip"],
					region: ["dbip"],
					city: ["dbip"],
					lat: ["dbip"],
					lng: ["dbip"],
					postalCode: ["dbip", "geonames_postal"],
					timezone: ["dbip", "geonames"],
					geonameId: ["dbip", "geonames"],
				}),
			});
			expect(location("9.0.0.0")).toMatchObject({
				lat: 0,
				lng: 0,
				geonameId: null,
			});
			expect(location("11.0.0.0")).toMatchObject({
				country: null,
				countryCode: null,
				region: null,
				city: null,
				lat: null,
				lng: null,
				provenance: "{}",
			});
			expect(location("12.0.0.0")).toMatchObject({
				country: null,
				countryCode: null,
			});
			expect(location("192.0.1.255")).toMatchObject({ end: v4("192.0.1.255") });
			expect(location("192.0.3.0")).toMatchObject({ end: v4("192.0.3.0") });
			expect(location("10.0.0.0")).toBeUndefined();
			expect(
				db
					.prepare(
						"SELECT start, end, asn FROM asns WHERE family=4 ORDER BY start LIMIT 2",
					)
					.all(),
			).toEqual([
				{ start: v4("1.0.0.0"), end: v4("1.0.0.127"), asn: 13335 },
				{ start: v4("1.0.0.128"), end: v4("1.0.0.255"), asn: 13336 },
			]);
			expect(
				db
					.prepare("SELECT * FROM asns WHERE family=4 AND start=?")
					.get(v4("9.9.9.0")),
			).toMatchObject({
				asn: 4294967295,
				organization: null,
				registrationCountryCode: null,
				sourceIds: '["iptoasn_v4"]',
			});
			expect(
				db
					.prepare(
						"SELECT start, end, geonameId FROM locations WHERE family=6 AND start=?",
					)
					.get(to16ByteBEBuffer("2001:4860::1")),
			).toEqual({
				start: to16ByteBEBuffer("2001:4860::1"),
				end: to16ByteBEBuffer("2001:4860::2"),
				geonameId: 2643743,
			});
			expect(
				db
					.prepare(
						"SELECT organization, registrationCountryCode, sourceIds FROM asns WHERE family=6 ORDER BY start",
					)
					.all(),
			).toEqual([
				{
					organization: "GOOGLE",
					registrationCountryCode: "US",
					sourceIds: '["iptoasn_v6"]',
				},
				{
					organization: "CLOUDFLARENET",
					registrationCountryCode: "AU",
					sourceIds: '["iptoasn_v6"]',
				},
			]);
			const metadata = Object.fromEntries(
				(
					db.prepare("SELECT key, value FROM release_metadata").all() as {
						key: string;
						value: string;
					}[]
				).map(({ key, value }) => [key, value]),
			);
			expect(metadata.releaseId).toBe(options.releaseId);
			expect(metadata.sqliteSchemaVersion).toBe("3");
			expect(metadata.sourceArchiveCreatedAt).toBe(options.archive.createdAt);
			expect(JSON.parse(metadata.sources)).toEqual(
				options.archive.sources.map((entry) => entry.source),
			);
		} finally {
			db.close();
		}
		// The postal dump includes this value; the public database must not retain freed source pages.
		expect(fs.readFileSync(build.path).includes(Buffer.from("Tijuana"))).toBe(
			false,
		);
		const again = await buildPublicSQLite({
			...options,
			outputPath: join(directory, "repeat.sqlite"),
		});
		expect(again.sha256).toBe(build.sha256);
	});

	it("uses a postal code only from the same country and within the distance limit", async () => {
		const options = input();
		replaceSource(
			options,
			"dbip",
			gzipSync(
				[
					// The code 22000 in Mexico is 22 km away. The nearest code in the US is 160 km away.
					"8.8.8.0,8.8.8.255,NA,US,California,San Diego,32.7157,-117.1611",
					"8.8.9.0,8.8.9.255,NA,US,California,Compton,33.8958,-118.2201",
					locationRows[6],
				].join("\n"),
			),
		);
		const build = await buildPublicSQLite(options);
		expect(
			query(
				build.path,
				"SELECT city, postalCode, timezone FROM locations ORDER BY family, start",
			),
		).toEqual([
			{ city: "San Diego", postalCode: null, timezone: null },
			{ city: "Compton", postalCode: "90001", timezone: null },
			{ city: "London", postalCode: "WC2N", timezone: "Europe/London" },
		]);
	});

	it("gives a time zone to a city that has a district or an alternate GeoNames name", async () => {
		const options = input();
		replaceSource(
			options,
			"dbip",
			gzipSync(
				[
					"8.8.8.0,8.8.8.255,NA,US,California,Los Angeles (Downtown),34.0407,-118.2468",
					// The GeoNames place has the name "Los Angeles". "LA" is an alternate name.
					"8.8.9.0,8.8.9.255,NA,US,California,LA,34.05223,-118.24368",
					locationRows[6],
				].join("\n"),
			),
		);
		const build = await buildPublicSQLite(options);
		expect(
			query(
				build.path,
				"SELECT city, geonameId, timezone FROM locations WHERE family = 4 ORDER BY start",
			),
		).toEqual([
			{
				city: "Los Angeles (Downtown)",
				geonameId: 5368361,
				timezone: "America/Los_Angeles",
			},
			{ city: "LA", geonameId: 5368361, timezone: "America/Los_Angeles" },
		]);
	});

	it("leaves the time zone unknown if the matched place does not have one", async () => {
		const ingest = geonames.ingestGeoNames;
		vi.spyOn(geonames, "ingestGeoNames").mockImplementationOnce(
			async (...args) => {
				const run = await ingest(...args);
				args[0].exec("UPDATE geonames_places SET timezone=''");
				return run;
			},
		);
		const build = await buildPublicSQLite(input());
		expect(
			query(
				build.path,
				"SELECT geonameId, timezone FROM locations WHERE geonameId IS NOT NULL",
			),
		).toEqual([
			{ geonameId: 5368361, timezone: null },
			{ geonameId: 2643743, timezone: null },
		]);
	});

	it("enforces public column types, range widths, and the evidence for derived fields", async () => {
		const result = await buildPublicSQLite(input());
		const db = new Database(result.path);
		try {
			for (const change of [
				"postalCode='12345', lat=NULL, lng=NULL",
				"timezone='Australia/Brisbane'",
				"lat=91",
				"lng=181",
				"lat=NULL",
				"start=x'00'",
				"end=x'00000000'",
				"start='1234'",
				"family=5",
				"geonameId=0",
				"geonameId=-1",
				"geonameId=4294967296",
			])
				expect(() =>
					db.exec(
						`UPDATE locations SET ${change} WHERE family=4 AND start=x'01000000'`,
					),
				).toThrow();
			expect(() => db.exec("UPDATE asns SET asn=4294967296")).toThrow();
			expect(() => db.exec("UPDATE asns SET asn=0")).toThrow();
			expect(() =>
				db.exec("UPDATE locations SET geonameId=4294967295"),
			).not.toThrow();
		} finally {
			db.close();
		}
	});

	it("rejects missing, unexpected, misformatted, or uncleared sources before staging", async () => {
		const options = input();
		await expect(
			buildPublicSQLite({ ...options, releaseId: "../bad" }),
		).rejects.toThrow();
		await expect(
			buildPublicSQLite({
				...options,
				archive: {
					...options.archive,
					sources: options.archive.sources.slice(1),
				},
			}),
		).rejects.toThrow("requires exactly");
		const wrong = structuredClone(options.archive);
		wrong.sources[0].source.id = "other";
		wrong.sources[0].key = wrong.sources[0].key.replace("geonames", "other");
		await expect(
			buildPublicSQLite({ ...options, archive: wrong }),
		).rejects.toThrow("requires exactly");
		const misformatted = structuredClone(options.archive);
		misformatted.sources[0].format = "dbip-gzip";
		await expect(
			buildPublicSQLite({ ...options, archive: misformatted }),
		).rejects.toThrow("requires exactly");
		for (const publication of ["blocked", "reference_only"] as const) {
			const restricted = structuredClone(options.archive);
			restricted.sources[0].source.publication = publication;
			await expect(
				buildPublicSQLite({ ...options, archive: restricted }),
			).rejects.toThrow("uncleared");
		}
		await expect(buildPublicSQLite({ ...options, files: {} })).rejects.toThrow(
			"Missing frozen source",
		);
		expect(fs.existsSync(dirname(options.outputPath))).toBe(false);
	});

	it.each(["hash", "size", "missing"])(
		"rejects a frozen source with invalid %s",
		async (kind) => {
			const options = input();
			if (kind === "hash") fs.writeFileSync(options.files.geonames, "changed");
			if (kind === "size") options.archive.sources[0].source.bytes++;
			if (kind === "missing") fs.rmSync(options.files.geonames);
			const error = await failure(options);
			expect(error.message).toMatch(
				kind === "missing" ? /ENOENT/ : /Frozen source changed/,
			);
			expect(fs.existsSync(dirname(error.candidatePath))).toBe(true);
		},
	);

	it("never replaces an existing release, including a concurrent promotion", async () => {
		const options = input();
		await buildPublicSQLite(options);
		const original = fs.readFileSync(options.outputPath);
		await expect(buildPublicSQLite(options)).rejects.toThrow("already exists");
		expect(fs.readFileSync(options.outputPath)).toEqual(original);
		const next = { ...options, outputPath: join(directory, "next.sqlite") };
		const promote = candidate.promoteCandidate;
		vi.spyOn(candidate, "promoteCandidate").mockImplementationOnce(
			(path, output, id) => {
				fs.writeFileSync(output, "winner");
				promote(path, output, id);
			},
		);
		await expect(buildPublicSQLite(next)).rejects.toThrow("already exists");
		expect(fs.readFileSync(next.outputPath, "utf8")).toBe("winner");
	});

	it.each(["dbip", "iptoasn_v4", "iptoasn_v6", "geonames", "geonames_postal"])(
		"retains a private candidate after corrupt %s decompression",
		async (id) => {
			const options = input();
			replaceSource(options, id, Buffer.from("invalid compressed input"));
			const error = await failure(options);
			expect(fs.existsSync(error.candidatePath)).toBe(true);
			const db = new Database(error.candidatePath);
			db.close();
		},
	);

	it.each([
		["dbip", "not a CSV row", "Invalid DB-IP row"],
		["dbip", "1.0.0.0,1.0.0.1,OC,AUS,,,0,0", "Invalid DB-IP row"],
		["dbip", "1.0.0.0,1.0.0.1,OC,AU,,,91,0", "Invalid DB-IP row"],
		["iptoasn_v4", "invalid", "Invalid IPv4 ASN row"],
		["iptoasn_v4", asnV6[0], "Invalid IPv4 ASN row"],
		["iptoasn_v6", asnV4[2], "Invalid IPv6 ASN row"],
		["dbip", "", "missing location or ASN coverage"],
		["dbip", locationRows[0], "missing location or ASN coverage"],
		["iptoasn_v4", "", "missing location or ASN coverage"],
		["iptoasn_v6", "", "missing location or ASN coverage"],
	])("fails closed for invalid %s input %#", async (id, content, message) => {
		const options = input();
		replaceSource(options, id, gzipSync(content));
		const error = await failure(options);
		expect(error.message).toContain(message);
		// The later stages need the disk space of the GeoNames files.
		expect(
			fs
				.readdirSync(dirname(error.candidatePath), { recursive: true })
				.filter((name) => /\.(zip|txt)$/.test(String(name))),
		).toEqual([]);
	});

	it.each([
		[
			"dbip",
			`${locationRows.join("\n")}\n1.0.0.10,1.0.1.0,OC,AU,,,,`,
			"Overlapping IPv4 ranges in locations",
		],
		[
			"iptoasn_v6",
			`${asnV6.join("\n")}\n2001:4860::3\t2001:4860::4\t1\tUS\tConflict`,
			"Overlapping IPv6 ranges in asns",
		],
	])(
		"rejects overlapping %s intervals without promoting",
		async (id, content, message) => {
			const options = input();
			replaceSource(options, id, gzipSync(content));
			expect((await failure(options)).message).toBe(message);
		},
	);

	it.each([5000, 5001])(
		"preserves all %i rows across batch boundaries",
		async (count) => {
			const options = input();
			const locations: string[] = [];
			const asns: string[] = [];
			for (let i = 0; i < count; i++) {
				const ip = `20.0.${Math.floor(i / 256)}.${i % 256}`;
				locations.push(`${ip},${ip},NA,US,,,,`);
				asns.push(`${ip}\t${ip}\t123\tUS\tTest`);
			}
			replaceSource(
				options,
				"dbip",
				gzipSync([...locations, locationRows[6]].join("\n")),
			);
			replaceSource(options, "iptoasn_v4", gzipSync(`${asns.join("\n")}\n`));
			const result = await buildPublicSQLite(options);
			expect(result.counts).toEqual({
				locationsV4: count,
				locationsV6: 1,
				asnsV4: count,
				asnsV6: 2,
			});
			expect(
				query(
					result.path,
					"SELECT hex(start) AS start FROM locations WHERE family=4 ORDER BY start DESC LIMIT 1",
				),
			).toEqual([
				{
					start: v4(`20.0.19.${(count - 1) % 256}`)
						.toString("hex")
						.toUpperCase(),
				},
			]);
		},
	);

	it("reports database-open failures with a retained private working path", async () => {
		const options = input();
		vi.spyOn(database, "open").mockImplementationOnce(() => {
			throw new Error("cannot open");
		});
		expect((await failure(options)).message).toBe("cannot open");
	});

	it("refuses GeoNames stages that report errors despite completion or contain no data", async () => {
		const options = input();
		const ingest = geonames.ingestGeoNames;
		const ingestPostal = postal.ingestPostalCodes;
		vi.spyOn(geonames, "ingestGeoNames").mockImplementationOnce(
			async (...args) => ({
				...(await ingest(...args)),
				errors: ["incomplete source"],
			}),
		);
		expect((await failure(options)).message).toContain("incomplete source");
		vi.spyOn(geonames, "ingestGeoNames").mockImplementationOnce(
			async (...args) => {
				const run = await ingest(...args);
				args[0].exec("DELETE FROM geonames_places");
				return run;
			},
		);
		expect((await failure(options)).message).toContain("contains no places");
		vi.spyOn(postal, "ingestPostalCodes").mockImplementationOnce(
			async (...args) => {
				const run = await ingestPostal(...args);
				args[0].exec("DELETE FROM geonames_postal_codes");
				return run;
			},
		);
		expect((await failure(options)).message).toContain(
			"contains no postal codes",
		);
	});

	it("reports cleanup errors after successful promotion without discarding the result", async () => {
		const options = input();
		const remove = actualFs.rmSync;
		vi.spyOn(fs, "rmSync").mockImplementation((path, flags) => {
			if (
				String(path).includes(".public-sqlite-") &&
				dirname(String(path)) === dirname(options.outputPath)
			)
				throw new Error("busy");
			remove(path, flags);
		});
		const result = await buildPublicSQLite(options);
		expect(result.cleanupErrors).toEqual([
			expect.stringMatching(/Unable to remove .*: busy/),
		]);
		expect(fs.existsSync(result.path)).toBe(true);
	});
});

describe("SQLite integrity checks", () => {
	it("rejects corrupt pages and foreign-key violations", () => {
		const db = new Database(":memory:");
		try {
			db.exec(
				"CREATE TABLE values_table (value INTEGER CHECK(value > 0)); PRAGMA ignore_check_constraints=ON; INSERT INTO values_table VALUES (-1); PRAGMA ignore_check_constraints=OFF",
			);
			expect(() => assertSQLiteIntegrity(db)).toThrow("integrity check failed");
			db.exec(
				"DELETE FROM values_table; PRAGMA foreign_keys=OFF; CREATE TABLE parent (id INTEGER PRIMARY KEY); CREATE TABLE child (id INTEGER REFERENCES parent(id)); INSERT INTO child VALUES (42)",
			);
			expect(() => assertSQLiteIntegrity(db)).toThrow("integrity check failed");
		} finally {
			db.close();
		}
	});
});

describe("gzip line reader", () => {
	it("handles asynchronous source close errors after the consumer stops early", async () => {
		const closeError = new Error("source close failed");
		const source = new Readable({
			read() {},
			destroy(_error, callback) {
				setImmediate(() => callback(closeError));
			},
		});
		source.push(gzipSync("first\nsecond\n"));
		// Leave the source open until the consumer cancels, then simulate an async close failure.
		const closed = new Promise<void>((resolve) =>
			source.once("close", resolve),
		);
		vi.mocked(fs.createReadStream).mockReturnValueOnce(source as fs.ReadStream);
		const lines = readGzipLines("fixture.gz");
		expect(await lines.next()).toEqual({ value: "first", done: false });
		await lines.return(undefined);
		await closed;
		expect(source.destroyed).toBe(true);
		expect(source.errored).toBe(closeError);
	});

	it("handles empty and multiple-chunk text, and propagates read failures", async () => {
		const path = join(directory, "lines.gz");
		const content = `${"x".repeat(40_000)}\nMontréal\nlast`;
		fs.writeFileSync(path, gzipSync(content));
		expect(await Array.fromAsync(readGzipLines(path))).toEqual(
			content.split("\n"),
		);
		fs.writeFileSync(path, gzipSync(""));
		expect(await Array.fromAsync(readGzipLines(path))).toEqual([]);
		await expect(
			Array.fromAsync(readGzipLines(join(directory, "missing"))),
		).rejects.toThrow("ENOENT");
	});
});
