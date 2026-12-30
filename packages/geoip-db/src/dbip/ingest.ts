import { createReadStream, existsSync } from "node:fs";
import { join } from "node:path";
import { createGunzip } from "node:zlib";
import { downloadToFile } from "../download.js";
import { parseCoordinates } from "../geo/coordinates.js";
import { parseCountryCode } from "../geo/country.js";
import { isIPv4, toUint32 } from "../ip/ipv4.js";
import { to16ByteBEBuffer } from "../ip/ipv6.js";
import { urlFileName } from "../sources/url.js";

export interface DbipStreamOptions {
	url?: string;
	filePath?: string;
	dataDir?: string;
	force?: boolean;
}

/** DB-IP publishes one City Lite edition per month under a dated file name. */
export function getDefaultDbipUrl(): string {
	const now = new Date();
	const year = now.getFullYear();
	const month = String(now.getMonth() + 1).padStart(2, "0");
	return `https://download.db-ip.com/free/dbip-city-lite-${year}-${month}.csv.gz`;
}

/** The CSV (optionally gzipped) the canonical build streams: a local file or a cached download. */
export async function resolveDbipInput(
	options?: DbipStreamOptions,
): Promise<{ snapshotPath: string; url?: string }> {
	if (options?.filePath) {
		if (!existsSync(options.filePath)) {
			throw new Error(`File not found: ${options.filePath}`);
		}

		return { snapshotPath: options.filePath };
	}

	const url = options?.url ?? getDefaultDbipUrl();
	const fileName = urlFileName(url, "dbip-city-lite.csv.gz");
	const dataDir = options?.dataDir ?? "data";
	const destPath = join(dataDir, fileName);

	await downloadToFile(url, destPath, { force: options?.force });

	return { snapshotPath: destPath, url };
}

export async function getDbipCsvStream(
	options?: DbipStreamOptions,
): Promise<NodeJS.ReadableStream> {
	const { snapshotPath } = await resolveDbipInput(options);
	return readCsv(snapshotPath);
}

/** Decompress when needed and surface read failures on the returned stream. */
function readCsv(filePath: string): NodeJS.ReadableStream {
	const fileStream = createReadStream(filePath);
	if (!filePath.endsWith(".gz")) {
		return fileStream;
	}

	const gunzip = createGunzip();
	// pipe() does not forward source errors; without this a read failure stalls forever.
	fileStream.on("error", (error: Error) => gunzip.destroy(error));
	return fileStream.pipe(gunzip);
}

export function parseDbipRow(
	row: string[],
	runId: string,
): { type: "v4" | "v6"; doc: Record<string, unknown> } | undefined {
	if (row.length < 8) {
		return undefined;
	}

	const [ipStart, ipEnd, , countryText, region, city, latStr, lngStr] = row;
	const countryCode = parseCountryCode(countryText);
	const coordinates = parseCoordinates(latStr, lngStr);
	if (countryCode.status === "invalid" || coordinates.status === "invalid") {
		return undefined;
	}
	// An unknown country is stored as an empty string, like an unknown location.
	const country = countryCode.status === "known" ? countryCode.code : "";
	// Blank coordinates mean the location is unknown, which (0, 0) marks downstream.
	const lat = coordinates.status === "known" ? coordinates.lat : 0;
	const lng = coordinates.status === "known" ? coordinates.lng : 0;

	const now = Math.floor(Date.now() / 1000);

	if (isIPv4(ipStart)) {
		if (!isIPv4(ipEnd)) {
			return undefined;
		}
		const start = toUint32(ipStart);
		const end = toUint32(ipEnd);
		if (start > end) {
			return undefined;
		}
		return {
			type: "v4",
			doc: {
				start,
				end,
				country,
				region: region || "",
				city: city || "",
				postalCode: "",
				lat,
				lng,
				timezone: "",
				geonameId: 0,
				runId,
				updatedAt: now,
			},
		};
	}

	try {
		const startBin = to16ByteBEBuffer(ipStart);
		const endBin = to16ByteBEBuffer(ipEnd);
		if (Buffer.compare(startBin, endBin) > 0) {
			return undefined;
		}
		return {
			type: "v6",
			doc: {
				startBin,
				endBin,
				country,
				region: region || "",
				city: city || "",
				postalCode: "",
				lat,
				lng,
				timezone: "",
				geonameId: 0,
				runId,
				updatedAt: now,
			},
		};
	} catch {
		return undefined;
	}
}
