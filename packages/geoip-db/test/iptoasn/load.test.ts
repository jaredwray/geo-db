import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../src/download.js", () => ({
	downloadToFile: vi.fn(),
}));

import { downloadToFile } from "../../src/download.js";
import { toUint32 } from "../../src/ip/ipv4.js";
import { to16ByteBEBuffer } from "../../src/ip/ipv6.js";
import { loadAsnResolver } from "../../src/iptoasn/load.js";

const mockDownload = vi.mocked(downloadToFile);
const TEST_DIR = path.resolve(import.meta.dirname, "../.test-data-asn-load");

describe("loadAsnResolver", () => {
	it.each([false, true])(
		"rejects corrupt archives despite existing TSVs with force=%s",
		async (force) => {
			const now = new Date();
			const yearMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
			writeFileSync(
				path.join(TEST_DIR, `iptoasn_v4-ip2asn-v4.tsv-${yearMonth}`),
				"192.0.2.0\t192.0.2.255\t64512\tUS\tStale",
			);
			mockDownload.mockImplementation(async (_url, destPath) => {
				writeFileSync(destPath, "corrupt gzip");
				return destPath;
			});
			await expect(
				loadAsnResolver({ dataDir: TEST_DIR, force }),
			).rejects.toThrow();
		},
	);
	it.each([
		[
			"192.0.2.0",
			"192.0.2.127",
			"192.0.2.64",
			"192.0.2.255",
			"Overlapping IPv4 ASN ranges: 192.0.2.0-192.0.2.127 (AS64512) and 192.0.2.64-192.0.2.255 (AS64513)",
		],
		[
			"2001:db8::",
			"2001:db8::7f",
			"2001:db8::40",
			"2001:db8::ff",
			"Overlapping IPv6 ASN ranges: 20010db8000000000000000000000000-20010db800000000000000000000007f (AS64512) and 20010db8000000000000000000000040-20010db80000000000000000000000ff (AS64513)",
		],
	])(
		"rejects overlaps across source files beginning at %s",
		async (start, end, otherStart, otherEnd, message) => {
			const first = path.join(TEST_DIR, "first.tsv");
			const second = path.join(TEST_DIR, "second.tsv");
			writeFileSync(first, `${start}\t${end}\t64512\tUS\tExample`);
			writeFileSync(second, `${otherStart}\t${otherEnd}\t64513\tGB\tOther`);
			const log = vi.spyOn(console, "log").mockImplementation(() => {});
			await expect(
				loadAsnResolver({ filePaths: [second, first] }),
			).rejects.toThrow(message);
			expect(log).not.toHaveBeenCalled();
		},
	);
	it("skips validated unrouted ranges while retaining routed ranges", async () => {
		const filePath = path.join(TEST_DIR, "unrouted.tsv");
		writeFileSync(
			filePath,
			[
				"192.0.2.0\t192.0.2.127\t0\tZZ\tNot routed",
				"192.0.2.128\t192.0.2.255\t64512\tUS\tExample",
				"2001:db8::\t2001:db8::ff\t0\tZZ\tNot routed",
			].join("\n"),
		);
		const resolver = await loadAsnResolver({ filePaths: [filePath] });
		expect(resolver.resolveV4(toUint32("192.0.2.0")).asn).toBe(0);
		expect(resolver.resolveV4(toUint32("192.0.2.128")).asn).toBe(64512);
		expect(resolver.resolveV6(to16ByteBEBuffer("2001:db8::")).asn).toBe(0);
	});
	it("rejects malformed ASN-zero rows rather than treating them as unrouted", async () => {
		const filePath = path.join(TEST_DIR, "invalid-zero.tsv");
		writeFileSync(filePath, "192.0.2.0\tbad\t0\tZZ\tNot routed");
		await expect(loadAsnResolver({ filePaths: [filePath] })).rejects.toThrow(
			`${filePath}:1`,
		);
	});
	beforeEach(() => {
		vi.clearAllMocks();
		mkdirSync(TEST_DIR, { recursive: true });
	});

	afterEach(() => {
		vi.restoreAllMocks();
		rmSync(TEST_DIR, { recursive: true, force: true });
	});

	it("should load v4 and v6 ranges from TSV files", async () => {
		const v4Content = [
			"1.0.0.0\t1.0.0.255\t13335\tAU\tCLOUDFLARENET",
			"8.8.8.0\t8.8.8.255\t15169\tUS\tGOOGLE",
		].join("\n");
		const v6Content =
			"2001:200::\t2001:200:ffff:ffff:ffff:ffff:ffff:ffff\t2500\tJP\tWIDE";

		const v4Path = path.join(TEST_DIR, "v4.tsv");
		const v6Path = path.join(TEST_DIR, "v6.tsv");
		writeFileSync(v4Path, v4Content);
		writeFileSync(v6Path, v6Content);

		const resolver = await loadAsnResolver({ filePaths: [v4Path, v6Path] });

		const google = resolver.resolveV4(toUint32("8.8.8.8"));
		expect(google.asn).toBe(15169);
		expect(google.asnOrg).toBe("GOOGLE");
		expect(google.asnCountry).toBe("US");

		const cloudflare = resolver.resolveV4(toUint32("1.0.0.1"));
		expect(cloudflare.asn).toBe(13335);
		expect(cloudflare.asnOrg).toBe("CLOUDFLARENET");

		const wide = resolver.resolveV6(to16ByteBEBuffer("2001:200::1"));
		expect(wide.asn).toBe(2500);
		expect(wide.asnCountry).toBe("JP");
	});

	it("should return empty result for unmatched IPs", async () => {
		const content = "8.8.8.0\t8.8.8.255\t15169\tUS\tGOOGLE";
		const filePath = path.join(TEST_DIR, "asn.tsv");
		writeFileSync(filePath, content);

		const resolver = await loadAsnResolver({ filePaths: [filePath] });

		const result = resolver.resolveV4(toUint32("192.168.1.1"));
		expect(result.asn).toBe(0);
	});

	it("should skip comment and empty lines", async () => {
		const content = [
			"# Comment line",
			"",
			" \t ",
			" \t # Indented comment",
			"8.8.8.0\t8.8.8.255\t15169\tUS\tGOOGLE",
		].join("\n");
		const filePath = path.join(TEST_DIR, "comments.tsv");
		writeFileSync(filePath, content);

		const resolver = await loadAsnResolver({ filePaths: [filePath] });

		const result = resolver.resolveV4(toUint32("8.8.8.8"));
		expect(result.asn).toBe(15169);
	});

	it("should fail with file and physical line number for malformed input", async () => {
		const content = [
			" \t # comment",
			" \t ",
			"8.8.8.0\t8.8.8.255\t15169\tUS\tGOOGLE",
			"invalid\tinvalid\t13335\tUS\tORG",
		].join("\n");
		const filePath = path.join(TEST_DIR, "invalid.tsv");
		writeFileSync(filePath, content);

		await expect(loadAsnResolver({ filePaths: [filePath] })).rejects.toThrow(
			`Invalid IPtoASN row at ${filePath}:4`,
		);
	});

	it("does not trim whitespace from data fields", async () => {
		const filePath = path.join(TEST_DIR, "padded-data.tsv");
		writeFileSync(filePath, " 192.0.2.0\t192.0.2.255\t64512\tUS\tExample");
		await expect(loadAsnResolver({ filePaths: [filePath] })).rejects.toThrow(
			`${filePath}:1`,
		);
	});

	it("keeps two inputs with the same file name apart", async () => {
		mockDownload.mockImplementation(async (url, destPath) => {
			writeFileSync(
				destPath,
				gzipSync(
					url.includes("/v4/")
						? "1.0.0.0\t1.0.0.255\t13335\tAU\tCLOUDFLARENET\n"
						: "2001:200::\t2001:200::ff\t2500\tJP\tWIDE\n",
				),
			);
			return destPath;
		});

		const resolver = await loadAsnResolver({
			dataDir: TEST_DIR,
			urlV4: "https://mirror.example/v4/data.tsv.gz",
			urlV6: "https://mirror.example/v6/data.tsv.gz",
		});

		expect(resolver.resolveV4(toUint32("1.0.0.1")).asn).toBe(13335);
		expect(resolver.resolveV6(to16ByteBEBuffer("2001:200::1")).asn).toBe(2500);
	});

	it("should download and decompress when filePaths not provided", async () => {
		const v4Content = "1.0.0.0\t1.0.0.255\t13335\tAU\tCLOUDFLARENET\n";
		const v6Content =
			"2001:200::\t2001:200:ffff:ffff:ffff:ffff:ffff:ffff\t2500\tJP\tWIDE\n";
		const v4Gz = gzipSync(Buffer.from(v4Content));
		const v6Gz = gzipSync(Buffer.from(v6Content));

		mockDownload.mockImplementation(async (_url, destPath) => {
			mkdirSync(path.dirname(destPath), { recursive: true });
			if (destPath.includes("v4")) {
				writeFileSync(destPath, v4Gz);
			} else {
				writeFileSync(destPath, v6Gz);
			}
			return destPath;
		});

		const resolver = await loadAsnResolver({ dataDir: TEST_DIR });

		const cf = resolver.resolveV4(toUint32("1.0.0.1"));
		expect(cf.asn).toBe(13335);

		const wide = resolver.resolveV6(to16ByteBEBuffer("2001:200::1"));
		expect(wide.asn).toBe(2500);

		expect(mockDownload).toHaveBeenCalledTimes(2);
	});

	it.each([false, true])(
		"regenerates stale IPv4 and IPv6 TSVs with force=%s",
		async (force) => {
			const v4Content = "1.0.0.0\t1.0.0.255\t13335\tAU\tCLOUDFLARENET\n";
			const v6Content =
				"2001:200::\t2001:200:ffff:ffff:ffff:ffff:ffff:ffff\t2500\tJP\tWIDE\n";
			const v4Gz = gzipSync(Buffer.from(v4Content));
			const v6Gz = gzipSync(Buffer.from(v6Content));

			const now = new Date();
			const yearMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;

			writeFileSync(
				path.join(TEST_DIR, `iptoasn_v4-ip2asn-v4.tsv-${yearMonth}`),
				v4Content.replace("13335", "64512"),
			);
			writeFileSync(
				path.join(TEST_DIR, `iptoasn_v6-ip2asn-v6.tsv-${yearMonth}`),
				v6Content.replace("2500", "64513"),
			);

			mockDownload.mockImplementation(async (_url, destPath) => {
				writeFileSync(destPath, destPath.includes("v4") ? v4Gz : v6Gz);
				return destPath;
			});

			const resolver = await loadAsnResolver({ dataDir: TEST_DIR, force });

			const cf = resolver.resolveV4(toUint32("1.0.0.1"));
			expect(cf.asn).toBe(13335);
			expect(resolver.resolveV6(to16ByteBEBuffer("2001:200::1")).asn).toBe(
				2500,
			);
			expect(
				mockDownload.mock.calls.every((call) => call[2]?.force === force),
			).toBe(true);
		},
	);

	it("should use custom URLs when provided", async () => {
		const v4Content = "8.8.8.0\t8.8.8.255\t15169\tUS\tGOOGLE\n";
		const v6Content =
			"2001:200::\t2001:200:ffff:ffff:ffff:ffff:ffff:ffff\t2500\tJP\tWIDE\n";
		const v4Gz = gzipSync(Buffer.from(v4Content));
		const v6Gz = gzipSync(Buffer.from(v6Content));

		mockDownload.mockImplementation(async (_url, destPath) => {
			mkdirSync(path.dirname(destPath), { recursive: true });
			if (destPath.includes("v4")) {
				writeFileSync(destPath, v4Gz);
			} else {
				writeFileSync(destPath, v6Gz);
			}
			return destPath;
		});

		const resolver = await loadAsnResolver({
			dataDir: TEST_DIR,
			urlV4: "https://example.com/custom-v4.tsv.gz",
			urlV6: "https://example.com/custom-v6.tsv.gz",
		});

		const google = resolver.resolveV4(toUint32("8.8.8.8"));
		expect(google.asn).toBe(15169);

		const calledUrls = mockDownload.mock.calls.map((c) => c[0]);
		expect(calledUrls).toContain("https://example.com/custom-v4.tsv.gz");
		expect(calledUrls).toContain("https://example.com/custom-v6.tsv.gz");
	});

	it("should handle URL without .gz extension", async () => {
		const v4Content = "8.8.8.0\t8.8.8.255\t15169\tUS\tGOOGLE\n";
		const v6Content =
			"2001:200::\t2001:200:ffff:ffff:ffff:ffff:ffff:ffff\t2500\tJP\tWIDE\n";
		// The URL extension does not change the expected gzip payload.

		mockDownload.mockImplementation(async (_url, destPath) => {
			mkdirSync(path.dirname(destPath), { recursive: true });
			writeFileSync(
				destPath,
				gzipSync(Buffer.from(destPath.includes("v4") ? v4Content : v6Content)),
			);
			return destPath;
		});

		const resolver = await loadAsnResolver({
			dataDir: TEST_DIR,
			urlV4: "https://example.com/ip2asn-v4.tsv",
			urlV6: "https://example.com/ip2asn-v6.tsv",
		});

		const google = resolver.resolveV4(toUint32("8.8.8.8"));
		expect(google.asn).toBe(15169);
	});

	it("rejects duplicate ranges when fallback URLs load the same file twice", async () => {
		const v4Content = "8.8.8.0\t8.8.8.255\t15169\tUS\tGOOGLE\n";
		const v4Gz = gzipSync(Buffer.from(v4Content));

		mockDownload.mockImplementation(async (_url, destPath) => {
			mkdirSync(path.dirname(destPath), { recursive: true });
			writeFileSync(destPath, v4Gz);
			return destPath;
		});

		await expect(
			loadAsnResolver({
				dataDir: TEST_DIR,
				urlV4: "https://example.com/",
				urlV6: "https://example.com/",
			}),
		).rejects.toThrow("Overlapping IPv4 ASN ranges");

		// URL with "/" produces empty pop() → fallback to "ip2asn.tsv.gz"
		expect(mockDownload).toHaveBeenCalled();
	});

	it("should use 'data' as default dataDir when not provided", async () => {
		const v4Gz = gzipSync(
			Buffer.from("8.8.8.0\t8.8.8.255\t15169\tUS\tGOOGLE\n"),
		);
		let capturedV4Dest = "";
		mockDownload.mockImplementation(async (_url, destPath) => {
			if (!capturedV4Dest) capturedV4Dest = destPath;
			mkdirSync(path.dirname(destPath), { recursive: true });
			writeFileSync(destPath, v4Gz);
			return destPath;
		});

		try {
			await loadAsnResolver({});
		} catch {
			// may fail on decompression, but we only care about the download path
		}

		expect(capturedV4Dest).toMatch(/^data[/\\]/);
		rmSync("data", { recursive: true, force: true });
	});
});
