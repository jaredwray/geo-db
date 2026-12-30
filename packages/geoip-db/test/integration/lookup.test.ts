import { readdirSync } from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { toUint32 } from "../../src/ip/ipv4.js";
import { to16ByteBEBuffer } from "../../src/ip/ipv6.js";

const DATA_DIR = path.resolve(import.meta.dirname, "../../data");

interface GeoRow {
	country: string;
	region: string;
	city: string;
	lat: number;
	lng: number;
	timezone: string;
	geonameId: number;
}

function findLatestDb(): string | undefined {
	let files: string[];
	try {
		files = readdirSync(DATA_DIR).filter((f) => f.match(/^geoip-.*\.db$/));
	} catch {
		return undefined;
	}

	if (files.length === 0) {
		return undefined;
	}

	files.sort();
	return path.join(DATA_DIR, files[files.length - 1]);
}

const dbPath = findLatestDb();
let db: Database.Database;

beforeAll(() => {
	if (dbPath) {
		db = new Database(dbPath, { readonly: true });
	}
});

afterAll(() => {
	db?.close();
});

// [ip, expectedCountry, label]
const ipv4Cases: Array<[string, string, string]> = [
	// North America
	["8.8.8.8", "US", "Google Public DNS"],
	["8.8.4.4", "US", "Google Public DNS secondary"],
	["208.67.222.222", "US", "Cisco OpenDNS"],
	["9.9.9.9", "US", "Quad9 DNS"],
	["149.112.112.112", "US", "Quad9 DNS secondary"],
	["156.154.100.3", "US", "Neustar UltraDNS"],
	["4.2.2.1", "US", "Level3 DNS"],
	["64.6.64.6", "US", "Verisign DNS"],
	["75.75.75.75", "US", "Comcast DNS"],
	["198.41.0.4", "US", "A-root DNS server"],
	["1.178.26.127", "CA", "Canada"],
	// South America
	["1.178.55.255", "AR", "Argentina"],
	["1.178.39.255", "BR", "Brazil"],
	["2.19.33.255", "CO", "Colombia"],
	["2.18.21.127", "CL", "Chile"],
	["8.242.88.127", "EC", "Ecuador"],
	["45.70.228.255", "BZ", "Belize"],
	["5.183.81.255", "DO", "Dominican Republic"],
	// Europe
	["77.88.8.8", "RU", "Yandex DNS"],
	["77.88.8.1", "RU", "Yandex DNS secondary"],
	["193.0.14.129", "NL", "K-root DNS (RIPE NCC)"],
	["192.36.148.17", "SE", "I-root DNS (Netnod)"],
	["185.70.40.1", "CH", "ProtonMail Switzerland"],
	["1.18.133.127", "DE", "Germany"],
	["1.178.90.127", "FR", "France"],
	["1.178.94.127", "GB", "United Kingdom"],
	["2.16.2.127", "CZ", "Czech Republic"],
	["2.16.63.127", "DK", "Denmark"],
	["2.16.171.127", "FI", "Finland"],
	["2.20.45.127", "BG", "Bulgaria"],
	["2.17.107.127", "BE", "Belgium"],
	["2.16.16.127", "AT", "Austria"],
	["1.178.22.127", "ES", "Spain"],
	["1.178.17.127", "IT", "Italy"],
	["2.58.171.127", "HU", "Hungary"],
	["2.56.174.127", "IS", "Iceland"],
	["2.18.250.127", "LU", "Luxembourg"],
	["2.56.124.127", "LT", "Lithuania"],
	["2.56.119.127", "LV", "Latvia"],
	["2.57.221.255", "EE", "Estonia"],
	["2.16.19.127", "GR", "Greece"],
	["2.57.61.255", "GE", "Georgia"],
	["2.56.175.127", "HR", "Croatia"],
	["5.32.179.255", "MK", "North Macedonia"],
	["5.44.32.255", "AZ", "Azerbaijan"],
	["5.43.64.127", "BA", "Bosnia and Herzegovina"],
	["5.44.44.127", "BY", "Belarus"],
	["5.10.209.255", "MD", "Moldova"],
	["195.175.39.39", "TR", "Turkey"],
	// Asia
	["114.114.114.114", "CN", "114 DNS China"],
	["223.5.5.5", "CN", "Alibaba DNS"],
	["202.12.27.33", "JP", "M-root DNS (WIDE)"],
	["1.178.20.127", "AE", "UAE"],
	["14.1.101.0", "BD", "Bangladesh"],
	["1.178.16.127", "BH", "Bahrain"],
	["1.178.19.127", "ID", "Indonesia"],
	["1.178.25.127", "IL", "Israel"],
	["1.6.26.127", "IN", "India"],
	["1.32.192.255", "HK", "Hong Kong"],
	["1.32.252.127", "KH", "Cambodia"],
	["1.11.0.255", "KR", "South Korea"],
	// Oceania
	["1.0.0.127", "AU", "Australia"],
	["1.1.1.1", "AU", "Cloudflare DNS"],
	["14.137.38.127", "FJ", "Fiji"],
	// Africa
	["2.21.129.255", "EG", "Egypt"],
	["5.180.66.127", "DZ", "Algeria"],
];

describe.skipIf(!dbPath)("IPv4 lookup", () => {
	const v4Query =
		'SELECT country, region, city, lat, lng, timezone, geonameId FROM geoip_v4_ranges WHERE start <= ? AND "end" >= ? LIMIT 1';

	it.each(ipv4Cases)(
		"should find %s in %s (%s)",
		(ip, expectedCountry, _label) => {
			const n = toUint32(ip);
			const row = db.prepare(v4Query).get(n, n) as GeoRow | undefined;
			expect(row).toBeDefined();
			expect(row?.country).toBe(expectedCountry);
			expect(typeof row?.lat).toBe("number");
			expect(typeof row?.lng).toBe("number");
			expect(row?.timezone).toBeTruthy();
		},
	);

	it("should return a row with all expected fields", () => {
		const ip = toUint32("8.8.8.8");
		const row = db.prepare(v4Query).get(ip, ip) as GeoRow | undefined;
		expect(row).toBeDefined();
		expect(typeof row?.country).toBe("string");
		expect(typeof row?.region).toBe("string");
		expect(typeof row?.city).toBe("string");
		expect(typeof row?.lat).toBe("number");
		expect(typeof row?.lng).toBe("number");
		expect(typeof row?.timezone).toBe("string");
		expect(typeof row?.geonameId).toBe("number");
	});
});

// [ip, expectedCountry, label]
const ipv6Cases: Array<[string, string, string]> = [
	["2001:4860:4860::8888", "CA", "Google DNS"],
	["2606:4700:4700::1111", "CA", "Cloudflare DNS"],
	["2001:470:2921::", "AD", "Andorra"],
	["2001:470:3cf::", "AE", "UAE"],
	["2001:470:1818::", "AF", "Afghanistan"],
	["2001:470:181::", "AL", "Albania"],
	["2001:470:2001::", "AM", "Armenia"],
	["2001:470:18f7::", "AR", "Argentina"],
	["2001:470:26b::", "AT", "Austria"],
	["2001:201::", "AU", "Australia"],
	["2001:470:30d1::", "AZ", "Azerbaijan"],
	["2001:470:2078::", "BA", "Bosnia"],
	["2001:470:6862::", "BD", "Bangladesh"],
	["2001:5:5::", "BE", "Belgium"],
	["2001:470:155::", "BG", "Bulgaria"],
	["2001:470:37d::", "BR", "Brazil"],
	["2001:410::", "CA", "Canada"],
	["2000::", "CH", "Switzerland"],
	["2001:250::", "CN", "China"],
	["2001:470:1f2a::", "CO", "Colombia"],
	["2001:470:6e::", "CZ", "Czech Republic"],
	["2001:418:144d::", "DE", "Germany"],
	["2001:470:48b::", "DK", "Denmark"],
	["2001:470:2aa::", "EE", "Estonia"],
	["2001:470:208b::", "EG", "Egypt"],
	["2001:450:9::", "ES", "Spain"],
	["2001:470:af::", "FI", "Finland"],
	["2001:470:14f::", "FR", "France"],
	["2001:420:8c::", "GB", "United Kingdom"],
	["2001:470:21a8::", "GE", "Georgia"],
	["2001:470:1dc9::", "CY", "Cyprus"],
	["2001:200::", "JP", "Japan"],
	["2001:470:18b1::", "BY", "Belarus"],
	["2001:470:4897::", "CL", "Chile"],
	["2001:470:1f26::", "DJ", "Djibouti"],
];

describe.skipIf(!dbPath)("IPv6 lookup", () => {
	const v6Query =
		"SELECT country, region, city, lat, lng, timezone, geonameId FROM geoip_v6_ranges WHERE startBin <= ? AND endBin >= ? LIMIT 1";

	it.each(ipv6Cases)(
		"should find %s in %s (%s)",
		(ip, expectedCountry, _label) => {
			const buf = to16ByteBEBuffer(ip);
			const row = db.prepare(v6Query).get(buf, buf) as GeoRow | undefined;
			expect(row).toBeDefined();
			expect(row?.country).toBe(expectedCountry);
			expect(typeof row?.lat).toBe("number");
			expect(typeof row?.lng).toBe("number");
		},
	);

	it("should return a row with all expected fields", () => {
		const ip = to16ByteBEBuffer("2001:4860:4860::8888");
		const row = db.prepare(v6Query).get(ip, ip) as GeoRow | undefined;
		expect(row).toBeDefined();
		expect(typeof row?.country).toBe("string");
		expect(typeof row?.region).toBe("string");
		expect(typeof row?.city).toBe("string");
		expect(typeof row?.lat).toBe("number");
		expect(typeof row?.lng).toBe("number");
		expect(typeof row?.timezone).toBe("string");
		expect(typeof row?.geonameId).toBe("number");
	});
});
