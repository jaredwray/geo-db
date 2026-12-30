import { describe, expect, it } from "vitest";
import {
	compareBuffers,
	expandIPv6,
	ipv4MappedToIPv6Buffer,
	isIPv6,
	to16ByteBEBuffer,
} from "../../src/ip/ipv6.js";

describe("isIPv6", () => {
	it("should validate correct IPv6 addresses", () => {
		expect(isIPv6("::1")).toBe(true);
		expect(isIPv6("::")).toBe(true);
		expect(isIPv6("2001:0db8:85a3:0000:0000:8a2e:0370:7334")).toBe(true);
		expect(isIPv6("2001:db8:85a3::8a2e:370:7334")).toBe(true);
		expect(isIPv6("fe80::1")).toBe(true);
		expect(isIPv6("ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff")).toBe(true);
	});

	it("should validate IPv4-mapped IPv6 addresses", () => {
		expect(isIPv6("::ffff:192.168.1.1")).toBe(true);
		expect(isIPv6("::ffff:1.2.3.4")).toBe(true);
	});

	it("should validate compression directly before a dotted IPv4 suffix", () => {
		expect(isIPv6("2001:4860::8.8.8.8")).toBe(true);
		expect(isIPv6("::8.8.8.8")).toBe(true);
		expect(isIPv6("1:2:3:4:5:6:8.8.8.8")).toBe(true);
		expect(isIPv6("1:2:3:4:5:6::8.8.8.8")).toBe(false);
		expect(isIPv6("1:2:3:4:5:6:7:8.8.8.8")).toBe(false);
	});

	it("should reject invalid IPv6 addresses", () => {
		expect(isIPv6("")).toBe(false);
		expect(isIPv6("1.2.3.4")).toBe(false);
		expect(isIPv6("gggg::1")).toBe(false);
		expect(isIPv6(":::1")).toBe(false);
		expect(isIPv6("2001:db8::85a3::1")).toBe(false);
		expect(isIPv6("::ffff:999.1.1.1")).toBe(false);
		expect(isIPv6("::ffff:1.2.3.04")).toBe(false);
	});

	it("should reject non-string inputs", () => {
		// biome-ignore lint/suspicious/noExplicitAny: test
		expect(isIPv6(null as any)).toBe(false);
		// biome-ignore lint/suspicious/noExplicitAny: test
		expect(isIPv6(undefined as any)).toBe(false);
		// biome-ignore lint/suspicious/noExplicitAny: test
		expect(isIPv6(123 as any)).toBe(false);
	});

	it("should reject too many groups", () => {
		expect(isIPv6("1:2:3:4:5:6:7:8:9")).toBe(false);
	});

	it("should reject too many groups with double colon", () => {
		expect(isIPv6("1:2:3:4:5:6:7::8")).toBe(false);
	});

	it("should reject IPv4-mapped with invalid IPv4 part (wrong octet count)", () => {
		expect(isIPv6("::ffff:1.2.3")).toBe(false);
	});

	it("should reject IPv4-mapped with non-digit IPv4 parts", () => {
		expect(isIPv6("::ffff:abc.2.3.4")).toBe(false);
	});

	it("should reject non-double-colon with invalid hex group", () => {
		expect(isIPv6("gggg:0:0:0:0:0:0:1")).toBe(false);
	});
});

describe("expandIPv6", () => {
	it("should expand :: shorthand", () => {
		expect(expandIPv6("::1")).toBe("0000:0000:0000:0000:0000:0000:0000:0001");
		expect(expandIPv6("::")).toBe("0000:0000:0000:0000:0000:0000:0000:0000");
		expect(expandIPv6("fe80::1")).toBe(
			"fe80:0000:0000:0000:0000:0000:0000:0001",
		);
	});

	it("should pad short groups", () => {
		expect(expandIPv6("2001:db8:85a3:0:0:8a2e:370:7334")).toBe(
			"2001:0db8:85a3:0000:0000:8a2e:0370:7334",
		);
	});

	it("should handle already expanded addresses", () => {
		expect(expandIPv6("2001:0db8:85a3:0000:0000:8a2e:0370:7334")).toBe(
			"2001:0db8:85a3:0000:0000:8a2e:0370:7334",
		);
	});

	it("should expand compression directly before a dotted IPv4 suffix", () => {
		expect(expandIPv6("2001:4860::8.8.8.8")).toBe(
			"2001:4860:0000:0000:0000:0000:0808:0808",
		);
		expect(expandIPv6("::8.8.8.8")).toBe(
			"0000:0000:0000:0000:0000:0000:0808:0808",
		);
	});

	it("should handle IPv4-mapped addresses", () => {
		expect(expandIPv6("::ffff:192.168.1.1")).toBe(
			"0000:0000:0000:0000:0000:ffff:c0a8:0101",
		);
	});

	it("should handle :: in the middle", () => {
		expect(expandIPv6("2001:db8::1")).toBe(
			"2001:0db8:0000:0000:0000:0000:0000:0001",
		);
	});
});

describe("to16ByteBEBuffer", () => {
	it("should convert ::1 to buffer", () => {
		const buf = to16ByteBEBuffer("::1");
		expect(buf.length).toBe(16);
		expect(buf[15]).toBe(1);
		for (let i = 0; i < 15; i++) {
			expect(buf[i]).toBe(0);
		}
	});

	it("should convert :: to all zeros", () => {
		const buf = to16ByteBEBuffer("::");
		expect(buf.length).toBe(16);
		for (let i = 0; i < 16; i++) {
			expect(buf[i]).toBe(0);
		}
	});

	it("should convert ffff:...:ffff to all 0xff", () => {
		const buf = to16ByteBEBuffer("ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff");
		expect(buf.length).toBe(16);
		for (let i = 0; i < 16; i++) {
			expect(buf[i]).toBe(0xff);
		}
	});

	it("should handle 2001:db8::1", () => {
		const buf = to16ByteBEBuffer("2001:db8::1");
		expect(buf.readUInt16BE(0)).toBe(0x2001);
		expect(buf.readUInt16BE(2)).toBe(0x0db8);
		expect(buf.readUInt16BE(14)).toBe(0x0001);
	});

	it("should throw for invalid addresses", () => {
		expect(() => to16ByteBEBuffer("invalid")).toThrow("Invalid IPv6 address");
		expect(() => to16ByteBEBuffer("1.2.3.4")).toThrow("Invalid IPv6 address");
	});
});

describe("compareBuffers", () => {
	it("should return 0 for equal buffers", () => {
		const a = to16ByteBEBuffer("::1");
		const b = to16ByteBEBuffer("::1");
		expect(compareBuffers(a, b)).toBe(0);
	});

	it("should return -1 when a < b", () => {
		const a = to16ByteBEBuffer("::1");
		const b = to16ByteBEBuffer("::2");
		expect(compareBuffers(a, b)).toBe(-1);
	});

	it("should return 1 when a > b", () => {
		const a = to16ByteBEBuffer("::2");
		const b = to16ByteBEBuffer("::1");
		expect(compareBuffers(a, b)).toBe(1);
	});

	it("should compare high bytes first", () => {
		const a = to16ByteBEBuffer("0001::");
		const b = to16ByteBEBuffer("0002::");
		expect(compareBuffers(a, b)).toBe(-1);
	});

	it("should handle different length buffers", () => {
		const a = Buffer.from([1, 2]);
		const b = Buffer.from([1, 2, 3]);
		expect(compareBuffers(a, b)).toBe(-1);
		expect(compareBuffers(b, a)).toBe(1);
	});
});

describe("ipv4MappedToIPv6Buffer", () => {
	it("should convert 1.2.3.4 to ::ffff:1.2.3.4 buffer", () => {
		const buf = ipv4MappedToIPv6Buffer("1.2.3.4");
		expect(buf.length).toBe(16);
		// First 10 bytes are 0
		for (let i = 0; i < 10; i++) {
			expect(buf[i]).toBe(0);
		}

		// Bytes 10-11 are 0xff
		expect(buf[10]).toBe(0xff);
		expect(buf[11]).toBe(0xff);
		// Last 4 bytes are the IPv4 address
		expect(buf[12]).toBe(1);
		expect(buf[13]).toBe(2);
		expect(buf[14]).toBe(3);
		expect(buf[15]).toBe(4);
	});

	it("should handle 192.168.1.1", () => {
		const buf = ipv4MappedToIPv6Buffer("192.168.1.1");
		expect(buf[12]).toBe(192);
		expect(buf[13]).toBe(168);
		expect(buf[14]).toBe(1);
		expect(buf[15]).toBe(1);
	});

	it("should throw for invalid IPv4", () => {
		expect(() => ipv4MappedToIPv6Buffer("invalid")).toThrow(
			"Invalid IPv4 address",
		);
		expect(() => ipv4MappedToIPv6Buffer("256.0.0.0")).toThrow(
			"Invalid IPv4 address",
		);
		expect(() => ipv4MappedToIPv6Buffer("1.2.3")).toThrow(
			"Invalid IPv4 address",
		);
	});
});
