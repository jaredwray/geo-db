import { createReadStream } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { type AsnResolver, createInMemoryAsnResolver } from "../derive/asn.js";
import { downloadToFile } from "../download.js";
import { urlFileName } from "../sources/url.js";
import { decompressGz, parseIptoasnLine } from "./ingest.js";

export interface LoadIptoasnOptions {
	filePaths?: string[];
	urlV4?: string;
	urlV6?: string;
	dataDir?: string;
	force?: boolean;
}

const DEFAULT_URL_V4 = "https://iptoasn.com/data/ip2asn-v4.tsv.gz";
const DEFAULT_URL_V6 = "https://iptoasn.com/data/ip2asn-v6.tsv.gz";

interface V4Entry {
	start: number;
	end: number;
	result: {
		asn: number;
		asnOrg: string;
		asnCountry: string;
		networkType: string;
	};
}

interface V6Entry {
	startBin: Buffer;
	endBin: Buffer;
	result: {
		asn: number;
		asnOrg: string;
		asnCountry: string;
		networkType: string;
	};
}

export async function loadAsnResolver(
	options?: LoadIptoasnOptions,
): Promise<AsnResolver> {
	const v4Entries: V4Entry[] = [];
	const v6Entries: V6Entry[] = [];

	for (const input of await resolveIptoasnInputs(options)) {
		await loadFile(input.inputPath, v4Entries, v6Entries);
	}

	const resolver = createInMemoryAsnResolver(v4Entries, v6Entries);
	console.log(
		`ASN resolver loaded: ${v4Entries.length} v4, ${v6Entries.length} v6 ranges`,
	);

	return resolver;
}

async function loadFile(
	filePath: string,
	v4Entries: V4Entry[],
	v6Entries: V6Entry[],
): Promise<void> {
	const rl = createInterface({
		input: createReadStream(filePath, { encoding: "utf8" }),
		crlfDelay: Number.POSITIVE_INFINITY,
	});

	let lineNumber = 0;
	for await (const line of rl) {
		lineNumber++;
		const trimmed = line.trim();
		if (!trimmed || trimmed.startsWith("#")) {
			continue;
		}

		const fields = line.split("\t");
		const parsed = parseIptoasnLine(fields);
		if (!parsed) {
			throw new Error(`Invalid IPtoASN row at ${filePath}:${lineNumber}`);
		}
		if (parsed.record.asn === 0) {
			continue;
		}

		if (parsed.type === "v4") {
			v4Entries.push({
				start: parsed.start,
				end: parsed.end,
				result: parsed.record,
			});
		} else {
			v6Entries.push({
				startBin: parsed.startBin,
				endBin: parsed.endBin,
				result: parsed.record,
			});
		}
	}
}

/** One IPtoASN input: the archive or file as obtained, and the decompressed TSV the loader reads. */
export interface ResolvedIptoasnInput {
	/** `iptoasn_v4`/`iptoasn_v6` for downloads; local files are numbered in the order given. */
	id: string;
	snapshotPath: string;
	inputPath: string;
	/** The download URL, or undefined for a local file. */
	url?: string;
}

/** Local files are used as given; otherwise the v4 and v6 archives are downloaded and decompressed. */
export async function resolveIptoasnInputs(
	options?: LoadIptoasnOptions,
): Promise<ResolvedIptoasnInput[]> {
	if (options?.filePaths) {
		return options.filePaths.map((filePath, index) => ({
			id: `iptoasn_${index + 1}`,
			snapshotPath: filePath,
			inputPath: filePath,
		}));
	}

	const dataDir = options?.dataDir ?? "data";
	const force = options?.force ?? false;
	const urlV4 = options?.urlV4 ?? DEFAULT_URL_V4;
	const urlV6 = options?.urlV6 ?? DEFAULT_URL_V6;

	const inputs: ResolvedIptoasnInput[] = [];
	for (const [id, url] of [
		["iptoasn_v4", urlV4],
		["iptoasn_v6", urlV6],
	]) {
		const now = new Date();
		const yearMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
		const rawName = urlFileName(url, "ip2asn.tsv.gz");
		const base = rawName.endsWith(".gz") ? rawName.slice(0, -3) : rawName;
		const gzFileName = `${id}-${base}-${yearMonth}.gz`;
		const tsvFileName = `${id}-${base}-${yearMonth}`;
		const gzPath = join(dataDir, gzFileName);
		const tsvPath = join(dataDir, tsvFileName);

		await downloadToFile(url, gzPath, { force });

		// A TSV is derived working data, not an independently reusable snapshot.
		await decompressGz(gzPath, tsvPath);

		inputs.push({ id, snapshotPath: gzPath, inputPath: tsvPath, url });
	}

	return inputs;
}
