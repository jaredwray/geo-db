export function isIPv6(ip: string): boolean {
	if (typeof ip !== "string" || ip === "") {
		return false;
	}

	return isValidIPv6Groups(hexSuffix(ip));
}

/** Write a dotted IPv4 suffix as two hexadecimal groups. Return no address if the suffix is not valid. */
function hexSuffix(ip: string): string {
	const match = ip.match(/^(.*:)(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/);
	if (!match) return ip;
	const [, prefix, dotted] = match;
	if (!isValidIPv4Part(dotted)) return "";
	const [a, b, c, d] = dotted.split(".").map(Number);
	return `${prefix}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
}

function isValidIPv4Part(ip: string): boolean {
	const parts = ip.split(".");

	for (const part of parts) {
		const num = Number(part);
		if (num > 255) {
			return false;
		}

		if (part.length > 1 && part.startsWith("0")) {
			return false;
		}
	}

	return true;
}

function isValidIPv6Groups(ip: string): boolean {
	if (ip.includes("::")) {
		const doubleParts = ip.split("::");
		if (doubleParts.length !== 2) {
			return false;
		}

		const left = doubleParts[0] === "" ? [] : doubleParts[0].split(":");
		const right = doubleParts[1] === "" ? [] : doubleParts[1].split(":");
		const totalGroups = left.length + right.length;

		if (totalGroups >= 8) {
			return false;
		}

		for (const group of [...left, ...right]) {
			if (!isValidHexGroup(group)) {
				return false;
			}
		}

		return true;
	}

	const groups = ip.split(":");
	if (groups.length !== 8) {
		return false;
	}

	for (const group of groups) {
		if (!isValidHexGroup(group)) {
			return false;
		}
	}

	return true;
}

function isValidHexGroup(group: string): boolean {
	return group.length >= 1 && group.length <= 4 && /^[0-9a-fA-F]+$/.test(group);
}

export function expandIPv6(ip: string): string {
	const [left, right] = hexSuffix(ip)
		.split("::")
		.map((side) => (side === "" ? [] : side.split(":")));
	const missing = right ? 8 - left.length - right.length : 0;
	return [
		...left,
		...Array.from({ length: missing }, () => "0"),
		...(right ?? []),
	]
		.map((group) => group.padStart(4, "0"))
		.join(":");
}

export function to16ByteBEBuffer(ip: string): Buffer {
	if (!isIPv6(ip)) {
		throw new Error(`Invalid IPv6 address: ${ip}`);
	}

	const expanded = expandIPv6(ip);
	const groups = expanded.split(":");
	const buffer = Buffer.alloc(16);

	for (let i = 0; i < 8; i++) {
		const value = Number.parseInt(groups[i], 16);
		buffer.writeUInt16BE(value, i * 2);
	}

	return buffer;
}

export function compareBuffers(a: Buffer, b: Buffer): number {
	const len = Math.min(a.length, b.length);
	for (let i = 0; i < len; i++) {
		if (a[i] < b[i]) {
			return -1;
		}

		if (a[i] > b[i]) {
			return 1;
		}
	}

	if (a.length < b.length) {
		return -1;
	}

	if (a.length > b.length) {
		return 1;
	}

	return 0;
}

export function ipv4MappedToIPv6Buffer(ipv4: string): Buffer {
	const parts = ipv4.split(".").map(Number);
	if (
		parts.length !== 4 ||
		parts.some((p) => p < 0 || p > 255 || !Number.isInteger(p))
	) {
		throw new Error(`Invalid IPv4 address: ${ipv4}`);
	}

	const buffer = Buffer.alloc(16, 0);
	buffer[10] = 0xff;
	buffer[11] = 0xff;
	buffer[12] = parts[0];
	buffer[13] = parts[1];
	buffer[14] = parts[2];
	buffer[15] = parts[3];
	return buffer;
}
