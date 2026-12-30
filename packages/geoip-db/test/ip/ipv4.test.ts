import { describe, expect, it } from "vitest";
import {
	fromUint32,
	isIPv4,
	isPrivateIPv4,
	toUint32,
} from "../../src/ip/ipv4.js";

describe("isIPv4", () => {
	it("should validate correct IPv4 addresses", () => {
		expect(isIPv4("0.0.0.0")).toBe(true);
		expect(isIPv4("1.2.3.4")).toBe(true);
		expect(isIPv4("255.255.255.255")).toBe(true);
		expect(isIPv4("192.168.1.1")).toBe(true);
		expect(isIPv4("10.0.0.1")).toBe(true);
	});

	it("should reject invalid IPv4 addresses", () => {
		expect(isIPv4("")).toBe(false);
		expect(isIPv4("1.2.3")).toBe(false);
		expect(isIPv4("1.2.3.4.5")).toBe(false);
		expect(isIPv4("256.0.0.0")).toBe(false);
		expect(isIPv4("1.2.3.abc")).toBe(false);
		expect(isIPv4("1.2.3.")).toBe(false);
		expect(isIPv4(".1.2.3")).toBe(false);
		expect(isIPv4("1.2.3.-1")).toBe(false);
		expect(isIPv4("::1")).toBe(false);
	});

	it("should reject leading zeros", () => {
		expect(isIPv4("01.2.3.4")).toBe(false);
		expect(isIPv4("1.02.3.4")).toBe(false);
		expect(isIPv4("1.2.03.4")).toBe(false);
		expect(isIPv4("1.2.3.04")).toBe(false);
	});
});

describe("toUint32", () => {
	it("should convert IPv4 addresses to uint32", () => {
		expect(toUint32("0.0.0.0")).toBe(0);
		expect(toUint32("0.0.0.1")).toBe(1);
		expect(toUint32("1.0.0.0")).toBe(16777216);
		expect(toUint32("1.2.3.4")).toBe(16909060);
		expect(toUint32("255.255.255.255")).toBe(4294967295);
		expect(toUint32("192.168.1.1")).toBe(3232235777);
		expect(toUint32("8.8.8.8")).toBe(134744072);
	});

	it("should throw for invalid addresses", () => {
		expect(() => toUint32("invalid")).toThrow("Invalid IPv4 address");
		expect(() => toUint32("256.0.0.0")).toThrow("Invalid IPv4 address");
	});
});

describe("fromUint32", () => {
	it("should convert uint32 to IPv4 addresses", () => {
		expect(fromUint32(0)).toBe("0.0.0.0");
		expect(fromUint32(1)).toBe("0.0.0.1");
		expect(fromUint32(16909060)).toBe("1.2.3.4");
		expect(fromUint32(4294967295)).toBe("255.255.255.255");
		expect(fromUint32(3232235777)).toBe("192.168.1.1");
	});

	it("should round-trip correctly", () => {
		const ips = [
			"0.0.0.0",
			"1.2.3.4",
			"10.0.0.1",
			"172.16.0.1",
			"192.168.0.1",
			"255.255.255.255",
		];
		for (const ip of ips) {
			expect(fromUint32(toUint32(ip))).toBe(ip);
		}
	});

	it("should throw for invalid uint32 values", () => {
		expect(() => fromUint32(-1)).toThrow("Invalid uint32 value");
		expect(() => fromUint32(4294967296)).toThrow("Invalid uint32 value");
		expect(() => fromUint32(1.5)).toThrow("Invalid uint32 value");
	});
});

describe("isPrivateIPv4", () => {
	it("should detect 10.0.0.0/8 range", () => {
		expect(isPrivateIPv4("10.0.0.0")).toBe(true);
		expect(isPrivateIPv4("10.0.0.1")).toBe(true);
		expect(isPrivateIPv4("10.255.255.255")).toBe(true);
	});

	it("should detect 172.16.0.0/12 range", () => {
		expect(isPrivateIPv4("172.16.0.0")).toBe(true);
		expect(isPrivateIPv4("172.31.255.255")).toBe(true);
		expect(isPrivateIPv4("172.15.255.255")).toBe(false);
		expect(isPrivateIPv4("172.32.0.0")).toBe(false);
	});

	it("should detect 192.168.0.0/16 range", () => {
		expect(isPrivateIPv4("192.168.0.0")).toBe(true);
		expect(isPrivateIPv4("192.168.255.255")).toBe(true);
		expect(isPrivateIPv4("192.167.0.0")).toBe(false);
	});

	it("should detect loopback 127.0.0.0/8", () => {
		expect(isPrivateIPv4("127.0.0.0")).toBe(true);
		expect(isPrivateIPv4("127.0.0.1")).toBe(true);
		expect(isPrivateIPv4("127.255.255.255")).toBe(true);
	});

	it("should detect link-local 169.254.0.0/16", () => {
		expect(isPrivateIPv4("169.254.0.0")).toBe(true);
		expect(isPrivateIPv4("169.254.255.255")).toBe(true);
		expect(isPrivateIPv4("169.253.0.0")).toBe(false);
	});

	it("should detect CGNAT 100.64.0.0/10 (RFC 6598)", () => {
		expect(isPrivateIPv4("100.64.0.0")).toBe(true);
		expect(isPrivateIPv4("100.127.255.255")).toBe(true);
		expect(isPrivateIPv4("100.63.255.255")).toBe(false);
		expect(isPrivateIPv4("100.128.0.0")).toBe(false);
	});

	it("should detect 0.0.0.0/8", () => {
		expect(isPrivateIPv4("0.0.0.0")).toBe(true);
		expect(isPrivateIPv4("0.255.255.255")).toBe(true);
	});

	it("should detect broadcast 255.255.255.255", () => {
		expect(isPrivateIPv4("255.255.255.255")).toBe(true);
	});

	it("should return false for public IPs", () => {
		expect(isPrivateIPv4("8.8.8.8")).toBe(false);
		expect(isPrivateIPv4("1.1.1.1")).toBe(false);
		expect(isPrivateIPv4("203.0.113.1")).toBe(false);
	});

	it("should return false for invalid IPs", () => {
		expect(isPrivateIPv4("invalid")).toBe(false);
		expect(isPrivateIPv4("")).toBe(false);
	});
});
