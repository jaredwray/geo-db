export function isIPv6(ip: string): boolean {
	if (typeof ip !== "string" || ip === "") {
		return false;
	}

	// Handle IPv4-mapped IPv6 (e.g., ::ffff:1.2.3.4)
	const ipv4MappedMatch = ip.match(
		/^(.*):(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/,
	);
	if (ipv4MappedMatch) {
		const prefix = ipv4MappedMatch[1];
		const ipv4Part = ipv4MappedMatch[2];
		if (!isValidIPv4Part(ipv4Part)) {
			return false;
		}

		return isValidIPv6Prefix(prefix, true);
	}

	return isValidIPv6Prefix(ip, false);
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

function isValidIPv6Prefix(prefix: string, hasIPv4Suffix: boolean): boolean {
	const expectedGroups = hasIPv4Suffix ? 6 : 8;

	if (prefix.includes("::")) {
		const doubleParts = prefix.split("::");
		if (doubleParts.length !== 2) {
			return false;
		}

		const left = doubleParts[0] === "" ? [] : doubleParts[0].split(":");
		const right = doubleParts[1] === "" ? [] : doubleParts[1].split(":");
		const totalGroups = left.length + right.length;

		if (totalGroups >= expectedGroups) {
			return false;
		}

		for (const group of [...left, ...right]) {
			if (!isValidHexGroup(group)) {
				return false;
			}
		}

		return true;
	}

	const groups = prefix.split(":");
	if (groups.length !== expectedGroups) {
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
	let workingIp = ip;
	let ipv4Suffix = "";

	const ipv4Match = workingIp.match(
		/^(.*):(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/,
	);
	if (ipv4Match) {
		workingIp = ipv4Match[1];
		const ipv4Parts = ipv4Match[2].split(".").map(Number);
		const high = ((ipv4Parts[0] << 8) | ipv4Parts[1])
			.toString(16)
			.padStart(4, "0");
		const low = ((ipv4Parts[2] << 8) | ipv4Parts[3])
			.toString(16)
			.padStart(4, "0");
		ipv4Suffix = `:${high}:${low}`;
	}

	if (workingIp.includes("::")) {
		const parts = workingIp.split("::");
		const left = parts[0] === "" ? [] : parts[0].split(":");
		const right = parts[1] === "" ? [] : parts[1].split(":");
		const ipv4Groups = ipv4Suffix ? 2 : 0;
		const missing = 8 - left.length - right.length - ipv4Groups;
		const middle = Array.from({ length: missing }, () => "0000");
		const allGroups = [...left, ...middle, ...right];
		workingIp = allGroups.map((g) => g.padStart(4, "0")).join(":");
	} else {
		workingIp = workingIp
			.split(":")
			.map((g) => g.padStart(4, "0"))
			.join(":");
	}

	return workingIp + ipv4Suffix;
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
