import { Readable } from "node:stream";
import { isDeepStrictEqual } from "node:util";
import type Database from "better-sqlite3";
import { open } from "maxmind";
import { z } from "zod";
import { address, parseNetwork } from "./ranges.js";
import { type ExportRecord, type Kind, records } from "./records.js";
import { exporterPath, jsonLines, worker } from "./worker.js";

export function databaseType(kind: Kind): string {
	return kind === "city" ? "NetInfo-City" : "NetInfo-ASN";
}
export function description(kind: Kind, releaseId: string): string {
	return `${databaseType(kind)}; release=${releaseId}; schema=1; exporter=1; mmdbwriter=1.2.0`;
}

/** Ignore harmless adjacent equal-value segmentation, while retaining every gap and value change. */
export async function* coalesce(
	input: AsyncIterable<ExportRecord> | Iterable<ExportRecord>,
): AsyncGenerator<ExportRecord> {
	let previous: ExportRecord | undefined;
	for await (const row of input) {
		if (
			previous &&
			(row.family < previous.family ||
				(row.family === previous.family && row.start <= previous.end))
		)
			throw new Error("Exported networks are unordered or overlapping");
		if (
			previous &&
			previous.family === row.family &&
			previous.end + 1n === row.start &&
			isDeepStrictEqual(previous.data, row.data)
		) {
			previous = { ...previous, end: row.end };
		} else {
			if (previous) yield previous;
			previous = row;
		}
	}
	if (previous) yield previous;
}

/** Reopen an export and bind its format and identity without requiring the Go verifier. */
export async function openReleaseMMDB(
	kind: Kind,
	path: string,
	releaseId: string,
	buildEpoch: number,
) {
	const reader = await open(path, { cache: { max: 1024 } });
	const metadata = reader.metadata;
	if (
		!isDeepStrictEqual(
			[
				metadata.databaseType,
				metadata.ipVersion,
				metadata.recordSize,
				metadata.binaryFormatMajorVersion,
				metadata.binaryFormatMinorVersion,
				metadata.buildEpoch.getTime(),
				metadata.description,
				metadata.languages,
			],
			[
				databaseType(kind),
				6,
				32,
				2,
				0,
				buildEpoch * 1000,
				{ en: description(kind, releaseId) },
				["en"],
			],
		)
	)
		throw new Error("Generic reader metadata mismatch");
	return reader;
}

export async function verifyMMDB(
	db: Database.Database,
	kind: Kind,
	path: string,
	releaseId: string,
	buildEpoch: number,
	executable = exporterPath,
) {
	const reader = await openReleaseMMDB(kind, path, releaseId, buildEpoch);
	return worker(
		["inspect", path],
		Readable.from([]),
		async (output) => {
			const lines = jsonLines(output);
			const first = await lines.next();
			z.object({
				DatabaseType: z.literal(databaseType(kind)),
				IPVersion: z.literal(6),
				RecordSize: z.literal(32),
				BinaryFormatMajorVersion: z.literal(2),
				BinaryFormatMinorVersion: z.literal(0),
				BuildEpoch: z.literal(buildEpoch),
				Description: z.object({ en: z.literal(description(kind, releaseId)) }),
			}).parse(first.value);
			let networks = 0;
			async function* decoded(): AsyncGenerator<ExportRecord> {
				for await (const raw of lines) {
					const row = z
						.object({
							network: z.string(),
							data: z.record(z.string(), z.unknown()),
						})
						.parse(raw);
					networks++;
					yield { ...parseNetwork(row.network), data: row.data };
				}
			}
			const expected = coalesce(records(db, kind));
			const addresses = { v4: 0n, v6: 0n };
			let lookups = 0;
			let previous: ExportRecord | undefined;
			const check = (value: bigint, family: 4 | 6, data: unknown) => {
				if (!isDeepStrictEqual(reader.get(address(value, family)), data))
					throw new Error(
						`Generic reader lookup mismatch: ${address(value, family)}`,
					);
				lookups++;
			};
			const checkTail = (row: ExportRecord) => {
				const last = (1n << BigInt(row.family === 4 ? 32 : 128)) - 1n;
				if (row.end < last) {
					check(row.end + 1n, row.family, null);
					check(last, row.family, null);
				}
			};
			try {
				for await (const actual of coalesce(decoded())) {
					const next = await expected.next();
					if (next.done || !isDeepStrictEqual(actual, next.value))
						throw new Error("MMDB interval/value coverage differs from SQLite");
					const key = actual.family === 4 ? "v4" : "v6";
					addresses[key] += actual.end - actual.start + 1n;
				}
				if (!(await expected.next()).done)
					throw new Error("MMDB is missing canonical ranges");
				// Probe original SQLite boundaries too, even if equal neighbors coalesced in MMDB.
				for (const actual of records(db, kind)) {
					// Fixed seed selects an interior point without floating-point address arithmetic.
					for (const point of new Set([
						actual.start,
						actual.end,
						actual.start +
							((actual.start ^ 0x67656f6462n) %
								(actual.end - actual.start + 1n)),
					]))
						check(point, actual.family, actual.data);
					const gapStart =
						previous?.family === actual.family ? previous.end + 1n : 0n;
					if (gapStart < actual.start) {
						check(gapStart, actual.family, null);
						check(actual.start - 1n, actual.family, null);
					}
					if (previous && previous.family !== actual.family)
						checkTail(previous);
					previous = actual;
				}
				if (previous) checkTail(previous);
				return {
					networks,
					lookups,
					addressesV4: addresses.v4.toString(),
					addressesV6: addresses.v6.toString(),
					readers: [
						"maxmind@5.1.0/mmdb-lib@3.0.3",
						"maxminddb-golang/v2@2.9.1",
					],
				};
			} finally {
				await expected.return(undefined);
			}
		},
		executable,
	);
}
