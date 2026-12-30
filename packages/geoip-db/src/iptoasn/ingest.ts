import { createReadStream, createWriteStream } from "node:fs";
import { pipeline } from "node:stream/promises";
import { createGunzip } from "node:zlib";
import { writeFileAtomically } from "../atomic-file.js";
import { parseCountryCode } from "../geo/country.js";
import { isIPv4, toUint32 } from "../ip/ipv4.js";
import { isIPv6, to16ByteBEBuffer } from "../ip/ipv6.js";

export interface AsnRecord {
	asn: number;
	asnOrg: string;
	asnCountry: string;
	networkType: string;
}

export function parseIptoasnLine(
	fields: string[],
):
	| ({ startIp: string; endIp: string; record: AsnRecord } & (
			| { type: "v4"; start: number; end: number }
			| { type: "v6"; startBin: Buffer; endBin: Buffer }
	  ))
	| undefined {
	if (fields.length < 5) {
		return undefined;
	}

	const startIp = fields[0];
	const endIp = fields[1];
	const asnStr = fields[2];
	const asnOrg = fields[4];

	const asn = Number(asnStr);
	if (!/^\d+$/.test(asnStr) || !Number.isInteger(asn) || asn > 4294967295) {
		return undefined;
	}
	// IPtoASN uses both "None" and "Unknown" for missing registration countries.
	const country = parseCountryCode(fields[3] === "Unknown" ? "" : fields[3]);
	if (country.status === "invalid") {
		return undefined;
	}
	const asnCountry = country.status === "known" ? country.code : "";

	const record: AsnRecord = {
		asn,
		asnOrg,
		asnCountry,
		networkType: "",
	};

	if (isIPv4(startIp) && isIPv4(endIp)) {
		const start = toUint32(startIp);
		const end = toUint32(endIp);
		if (start > end) return undefined;
		return { type: "v4", startIp, endIp, start, end, record };
	}

	if (isIPv6(startIp) && isIPv6(endIp)) {
		const startBin = to16ByteBEBuffer(startIp);
		const endBin = to16ByteBEBuffer(endIp);
		if (Buffer.compare(startBin, endBin) > 0) return undefined;
		return { type: "v6", startIp, endIp, startBin, endBin, record };
	}

	return undefined;
}

export async function decompressGz(
	gzPath: string,
	destPath: string,
): Promise<void> {
	await writeFileAtomically(destPath, async (temporaryPath) => {
		await pipeline(
			createReadStream(gzPath),
			createGunzip(),
			createWriteStream(temporaryPath),
		);
	});
}
