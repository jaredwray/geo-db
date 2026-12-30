export function isIPv4(ip: string): boolean {
	const parts = ip.split(".");
	if (parts.length !== 4) {
		return false;
	}

	for (const part of parts) {
		if (part === "" || !/^\d+$/.test(part)) {
			return false;
		}

		const num = Number(part);
		if (num < 0 || num > 255) {
			return false;
		}

		if (part.length > 1 && part.startsWith("0")) {
			return false;
		}
	}

	return true;
}

export function toUint32(ip: string): number {
	if (!isIPv4(ip)) {
		throw new Error(`Invalid IPv4 address: ${ip}`);
	}

	const parts = ip.split(".").map(Number);
	return (
		((parts[0] << 24) | (parts[1] << 16) | (parts[2] << 8) | parts[3]) >>> 0
	);
}

export function fromUint32(n: number): string {
	if (n < 0 || n > 0xffffffff || !Number.isInteger(n)) {
		throw new Error(`Invalid uint32 value: ${n}`);
	}

	return `${(n >>> 24) & 0xff}.${(n >>> 16) & 0xff}.${(n >>> 8) & 0xff}.${n & 0xff}`;
}

export function isPrivateIPv4(ip: string): boolean {
	if (!isIPv4(ip)) {
		return false;
	}

	const n = toUint32(ip);

	// 10.0.0.0/8
	if (n >= 0x0a000000 && n <= 0x0affffff) {
		return true;
	}

	// 172.16.0.0/12
	if (n >= 0xac100000 && n <= 0xac1fffff) {
		return true;
	}

	// 192.168.0.0/16
	if (n >= 0xc0a80000 && n <= 0xc0a8ffff) {
		return true;
	}

	// 127.0.0.0/8 (loopback)
	if (n >= 0x7f000000 && n <= 0x7fffffff) {
		return true;
	}

	// 169.254.0.0/16 (link-local)
	if (n >= 0xa9fe0000 && n <= 0xa9feffff) {
		return true;
	}

	// 100.64.0.0/10 (CGNAT / RFC 6598)
	if (n >= 0x64400000 && n <= 0x647fffff) {
		return true;
	}

	// 0.0.0.0/8
	if (n <= 0x00ffffff) {
		return true;
	}

	// 255.255.255.255
	if (n === 0xffffffff) {
		return true;
	}

	return false;
}
