import { isIP } from "node:net";
import { basename } from "node:path";
import { parse } from "csv-parse";
import { type CityResponse, open } from "maxmind";
import { Open } from "unzipper";
import { z } from "zod";
import { toUint32 } from "../ip/ipv4.js";
import { to16ByteBEBuffer } from "../ip/ipv6.js";
import { openIp2Reader } from "../validate/ip2location.js";
import type { Prediction } from "../validate/quality/types.js";

export interface ComparedReader {
	version: string;
	lookup: (ip: string) => Prediction;
	close: () => void;
}

const missing: Prediction = {
	found: false,
	country: null,
	region: null,
	city: null,
	asn: null,
	coordinates: null,
};
/** The benchmark has no region and no city. Thus a reader does not supply them. */
const located = (
	country: string | null,
	coordinates: Prediction["coordinates"],
): Prediction => ({ ...missing, found: true, country, coordinates });

/** Find the one data file of a ZIP archive. */
export async function findFile(archive: string, extension: string) {
	const { files } = await Open.file(archive);
	const file = files.find(({ path }) => path.endsWith(extension));
	if (file === undefined)
		throw new Error(`No ${extension} file in ${basename(archive)}`);
	return file;
}

/** Fixed-width hexadecimal text. Keys of one family sort in the order of the addresses. */
const addressKey = (ip: string) =>
	isIP(ip) === 4
		? `4${toUint32(ip).toString(16).padStart(8, "0")}`
		: `6${to16ByteBEBuffer(ip).toString("hex")}`;
const size = (start: string, end: string) =>
	BigInt(`0x${end.slice(1)}`) - BigInt(`0x${start.slice(1)}`);

const ipapiRow = z.object({
	start_ip: z.string(),
	end_ip: z.string(),
	country_code: z.string(),
	latitude: z.coerce.number(),
	longitude: z.coerce.number(),
});

/**
 * Read the two CSV archives one time and keep only the results for these addresses.
 * A range can contain smaller ranges. The smallest range gives the result.
 */
export async function readIpapi(
	archives: string[],
	addresses: string[],
): Promise<ComparedReader> {
	const keys = [...new Set(addresses.map(addressKey))].sort();
	const results = new Map<string, { size: bigint; prediction: Prediction }>();
	const dates: string[] = [];
	for (const archive of archives) {
		const csv = await findFile(archive, ".csv");
		dates.push(csv.lastModifiedDateTime.toISOString().slice(0, 10));
		const source = csv.stream();
		const rows = parse({ columns: true });
		// pipe() does not forward source errors. Without this, a read failure stalls forever.
		source.on("error", (error: Error) => rows.destroy(error));
		for await (const row of source.pipe(rows)) {
			const start = addressKey(row.start_ip);
			const end = addressKey(row.end_ip);
			let low = 0;
			for (let high = keys.length; low < high; ) {
				const middle = (low + high) >> 1;
				if (keys[middle] < start) low = middle + 1;
				else high = middle;
			}
			for (; low < keys.length && keys[low] <= end; low++) {
				const width = size(start, end);
				const earlier = results.get(keys[low]);
				if (earlier !== undefined && earlier.size <= width) continue;
				const value = ipapiRow.parse(row);
				results.set(keys[low], {
					size: width,
					prediction: located(value.country_code, {
						lat: value.latitude,
						lng: value.longitude,
					}),
				});
			}
		}
	}
	return {
		version: dates.sort()[0],
		lookup: (ip) => results.get(addressKey(ip))?.prediction ?? missing,
		close: () => {},
	};
}

export async function openGeoLite2(path: string): Promise<ComparedReader> {
	const reader = await open<CityResponse>(path);
	const { databaseType, buildEpoch } = reader.metadata;
	if (databaseType !== "GeoLite2-City")
		throw new Error(`Expected GeoLite2-City, not ${databaseType}`);
	return {
		version: buildEpoch.toISOString().slice(0, 10),
		lookup(ip) {
			const row = reader.get(ip);
			if (row === null) return missing;
			const { country, location } = row;
			return located(
				country?.iso_code ?? null,
				location ? { lat: location.latitude, lng: location.longitude } : null,
			);
		},
		close: () => {},
	};
}

export function openIp2Location(path: string): ComparedReader {
	const reader = openIp2Reader(path);
	return {
		version: reader
			.version()
			.split(".")
			.map((part) => part.padStart(2, "0"))
			.join("-"),
		lookup(ip) {
			const row = reader.lookup(ip);
			// The database uses "-" for an address that has no location.
			return row === undefined || row.country === "-"
				? missing
				: located(row.country, { lat: row.lat, lng: row.lng });
		},
		close: () => reader.close(),
	};
}
