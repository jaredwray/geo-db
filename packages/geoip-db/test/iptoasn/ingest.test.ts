import {
	mkdirSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { decompressGz, parseIptoasnLine } from "../../src/iptoasn/ingest.js";

const TEST_DIR = path.resolve(import.meta.dirname, "../.test-data-asn");

describe("parseIptoasnLine", () => {
	it.each([
		"12junk",
		"1.5",
		"-1",
		"+1",
		" 1",
		"1 ",
		"",
		"4294967296",
		"9".repeat(400),
	])("rejects invalid ASN %s", (asn) => {
		expect(
			parseIptoasnLine(["192.0.2.0", "192.0.2.255", asn, "US", "Example"]),
		).toBeUndefined();
	});
	it.each([
		["192.0.2.0", "bad"],
		["192.0.2.0", "2001:db8::"],
		["192.0.2.255", "192.0.2.0"],
		["2001:db8::", "bad"],
		["2001:db8::", "192.0.2.0"],
		["2001:db8::ff", "2001:db8::fe"],
	])(
		"rejects malformed, mixed-family, or reversed range %s - %s",
		(start, end) => {
			expect(
				parseIptoasnLine([start, end, "64512", "US", "Example"]),
			).toBeUndefined();
		},
	);
	it.each([
		["255.255.255.255", "255.255.255.255"],
		[
			"ffff:ffff:ffff:ffff:ffff:ffff:ffff:fffe",
			"ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff",
		],
		[
			"ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff",
			"ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff",
		],
	])("accepts precise boundary range %s - %s and maximum ASN", (start, end) => {
		expect(
			parseIptoasnLine([start, end, "4294967295", "US", "Example"])?.record.asn,
		).toBe(4294967295);
	});
	it("should parse a valid IPv4 line", () => {
		const fields = ["1.0.0.0", "1.0.0.255", "13335", "AU", "CLOUDFLARENET"];
		const result = parseIptoasnLine(fields);
		expect(result).toBeDefined();
		expect(result?.type).toBe("v4");
		expect(result?.startIp).toBe("1.0.0.0");
		expect(result?.endIp).toBe("1.0.0.255");
		expect(result?.record.asn).toBe(13335);
		expect(result?.record.asnOrg).toBe("CLOUDFLARENET");
		expect(result?.record.asnCountry).toBe("AU");
		expect(result).toMatchObject({ start: 16777216, end: 16777471 });
	});

	it("should parse a valid IPv6 line", () => {
		const fields = [
			"2001:200::",
			"2001:200:ffff:ffff:ffff:ffff:ffff:ffff",
			"2500",
			"JP",
			"WIDE-BB WIDE Project",
		];
		const result = parseIptoasnLine(fields);
		expect(result).toBeDefined();
		expect(result?.type).toBe("v6");
		expect(result?.startIp).toBe("2001:200::");
		expect(result?.record.asn).toBe(2500);
		expect(result?.record.asnOrg).toBe("WIDE-BB WIDE Project");
		expect(result?.record.asnCountry).toBe("JP");
		expect(result).toMatchObject({
			startBin: Buffer.from("20010200000000000000000000000000", "hex"),
			endBin: Buffer.from("20010200ffffffffffffffffffffffff", "hex"),
		});
	});

	it("should return undefined for fewer than 5 fields", () => {
		expect(parseIptoasnLine(["1.0.0.0", "1.0.0.255", "13335"])).toBeUndefined();
	});

	it("should distinguish valid ASN 0 (not routed) from malformed input", () => {
		const fields = ["1.0.0.0", "1.0.0.255", "0", "ZZ", "Not routed"];
		expect(parseIptoasnLine(fields)?.record.asn).toBe(0);
	});

	it("should return undefined for invalid IP addresses", () => {
		const fields = ["invalid", "also.invalid", "13335", "US", "SOME-ORG"];
		expect(parseIptoasnLine(fields)).toBeUndefined();
	});

	it("should return undefined for non-numeric ASN", () => {
		const fields = ["1.0.0.0", "1.0.0.255", "abc", "US", "SOME-ORG"];
		expect(parseIptoasnLine(fields)).toBeUndefined();
	});

	it.each(["", "None", "Unknown", "ZZ"])(
		"should use empty string when the country field is %j",
		(country) => {
			const fields = [
				"1.0.0.0",
				"1.0.0.255",
				"13335",
				country,
				"CLOUDFLARENET",
			];
			const result = parseIptoasnLine(fields);
			expect(result).toBeDefined();
			expect(result?.record.asnCountry).toBe("");
		},
	);

	it.each(["us", "USA", "unknown"])(
		"should return undefined for country code %j",
		(country) => {
			const fields = [
				"1.0.0.0",
				"1.0.0.255",
				"13335",
				country,
				"CLOUDFLARENET",
			];
			expect(parseIptoasnLine(fields)).toBeUndefined();
		},
	);
});

describe("decompressGz", () => {
	it("preserves an existing TSV and removes staging when gzip validation fails", async () => {
		const gzPath = path.join(TEST_DIR, "corrupt.gz");
		const tsvPath = path.join(TEST_DIR, "existing.tsv");
		const corrupt = gzipSync(Buffer.from("replacement data"));
		corrupt[corrupt.length - 8] ^= 0xff;
		writeFileSync(gzPath, corrupt);
		writeFileSync(tsvPath, "old complete data");
		await expect(decompressGz(gzPath, tsvPath)).rejects.toThrow();
		expect(readFileSync(tsvPath, "utf8")).toBe("old complete data");
		expect(readdirSync(TEST_DIR).sort()).toEqual([
			"corrupt.gz",
			"existing.tsv",
		]);
	});
	beforeEach(() => {
		mkdirSync(TEST_DIR, { recursive: true });
	});

	afterEach(() => {
		rmSync(TEST_DIR, { recursive: true, force: true });
	});

	it("should decompress a .gz file to destination path", async () => {
		const content = "1.0.0.0\t1.0.0.255\t13335\tAU\tCLOUDFLARENET\n";
		const compressed = gzipSync(Buffer.from(content));
		const gzPath = path.join(TEST_DIR, "test.tsv.gz");
		const tsvPath = path.join(TEST_DIR, "test.tsv");
		writeFileSync(gzPath, compressed);

		await decompressGz(gzPath, tsvPath);

		const { readFileSync } = await import("node:fs");
		const result = readFileSync(tsvPath, "utf8");
		expect(result).toBe(content);
	});
});
