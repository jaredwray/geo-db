import {
	createReadStream,
	mkdirSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { Readable } from "node:stream";
import { isDeepStrictEqual } from "node:util";
import { identifier, sha256 } from "@geo-db/contracts";
import Database from "better-sqlite3";
import { z } from "zod";
import { errorMessage } from "../errors.js";
import { writeHashedStream } from "../hashed-stream.js";
import { sqliteSchemaVersion } from "../release/schema.js";
import {
	assertSQLiteIntegrity,
	publicRangeCounts,
	validatePublicRanges,
} from "../release/sqlite.js";
import { gzipSQLite, verifyGzip } from "./gzip.js";
import { cidrs } from "./ranges.js";
import { type Kind, records } from "./records.js";
import { prepareWorker } from "./toolchain.js";
import { databaseType, verifyMMDB } from "./verify.js";
import { worker } from "./worker.js";

const optionsSchema = z.object({
	releaseId: identifier,
	buildEpoch: z.number().int().positive().max(253402300799),
	sqlite: z.object({
		path: z.string().min(1),
		sha256,
		bytes: z.number().int().positive().safe(),
	}),
	outputDirectory: z.string().min(1),
});
export type ExportOptions = z.input<typeof optionsSchema>;
interface Artifact {
	name: string;
	sha256: string;
	bytes: number;
}

export class ExportFailure extends Error {
	constructor(
		message: string,
		readonly directory: string,
	) {
		super(message);
		this.name = "ExportFailure";
	}
}

/** Offline export into an exclusively created private directory; export.json is written last. */
export async function exportPublicDatabase(input: ExportOptions) {
	const options = optionsSchema.parse(input);
	mkdirSync(options.outputDirectory, { mode: 0o700 });
	const path = join(options.outputDirectory, ".candidate.sqlite");
	const started = performance.now();
	const timingsMs: Record<string, number> = {};
	let db: Database.Database | undefined;
	try {
		const runtime = await prepareWorker(options.outputDirectory);
		const copied = await writeHashedStream(
			createReadStream(options.sqlite.path),
			path,
		);
		if (
			!isDeepStrictEqual(copied, {
				sha256: options.sqlite.sha256,
				bytes: options.sqlite.bytes,
			})
		)
			throw new Error("Sealed SQLite digest or size mismatch");
		db = new Database(path, { readonly: true, fileMustExist: true });
		const tables = (
			db
				.prepare(
					"SELECT name FROM sqlite_master WHERE type='table' ORDER BY name",
				)
				.all() as { name: string }[]
		).map(({ name }) => name);
		if (
			!isDeepStrictEqual(tables, ["asns", "locations", "release_metadata"]) ||
			db.pragma("user_version", { simple: true }) !==
				Number(sqliteSchemaVersion)
		)
			throw new Error(
				`Expected standalone public SQLite schema ${sqliteSchemaVersion}`,
			);
		assertSQLiteIntegrity(db);
		validatePublicRanges(db);
		const metadata = Object.fromEntries(
			(
				db.prepare("SELECT key, value FROM release_metadata").all() as {
					key: string;
					value: string;
				}[]
			).map(({ key, value }) => [key, value]),
		);
		const counts = publicRangeCounts(db);
		if (
			metadata.releaseId !== options.releaseId ||
			metadata.sqliteSchemaVersion !== sqliteSchemaVersion ||
			!isDeepStrictEqual(JSON.parse(metadata.counts), counts) ||
			Object.values(counts).some((count) => count === 0)
		)
			throw new Error("Canonical release identity or counts mismatch");
		const sourceSetSha256 = sha256.parse(metadata.sourceSetSha256);
		timingsMs.input = performance.now() - started;
		const artifacts = {} as Record<Kind | "sqlite", Artifact>;
		const parity = {} as Record<Kind, Awaited<ReturnType<typeof verifyMMDB>>>;
		for (const kind of ["city", "asn"] as const) {
			const stageStarted = performance.now();
			const header = {
				schemaVersion: "1",
				databaseType: databaseType(kind),
				releaseId: options.releaseId,
				buildEpoch: options.buildEpoch,
			};
			function* lines(database: Database.Database) {
				yield `${JSON.stringify(header)}\n`;
				for (const row of records(database, kind)) {
					for (const network of cidrs(row))
						yield `${JSON.stringify({ network, data: row.data })}\n`;
				}
			}
			const name = `${kind}.mmdb`;
			const output = join(options.outputDirectory, name);
			artifacts[kind] = {
				name,
				...(await worker(
					["build"],
					Readable.from(lines(db)),
					(stream) => writeHashedStream(stream, output),
					runtime.path,
				)),
			};
			timingsMs[`${kind}Build`] = performance.now() - stageStarted;
			const verifyStarted = performance.now();
			parity[kind] = await verifyMMDB(
				db,
				kind,
				output,
				options.releaseId,
				options.buildEpoch,
				runtime.path,
			);
			timingsMs[`${kind}Verify`] = performance.now() - verifyStarted;
		}
		db.close();
		const compressStarted = performance.now();
		const name = "database.sqlite.gz";
		const compressed = join(options.outputDirectory, name);
		artifacts.sqlite = { name, ...(await gzipSQLite(path, compressed)) };
		if (!isDeepStrictEqual(await verifyGzip(compressed), copied))
			throw new Error("Compressed SQLite round-trip mismatch");
		timingsMs.compression = performance.now() - compressStarted;
		unlinkSync(path);
		unlinkSync(runtime.path);
		timingsMs.total = performance.now() - started;
		const result = {
			schemaVersion: "1",
			releaseId: options.releaseId,
			buildEpoch: options.buildEpoch,
			sqliteSchemaVersion,
			mmdbSchemaVersion: "1",
			exporterVersion: "1",
			toolchain: {
				go: runtime.version.go,
				modules: runtime.version.modules,
				executable: runtime.executable,
				node: process.version,
				zlib: process.versions.zlib,
			},
			input: { ...copied, sourceSetSha256 },
			counts,
			artifacts,
			parity,
			timingsMs,
		};
		writeFileSync(
			join(options.outputDirectory, "export.json"),
			`${JSON.stringify(result, null, 2)}\n`,
			{ flag: "wx" },
		);
		return result;
	} catch (error) {
		throw new ExportFailure(errorMessage(error), options.outputDirectory);
	} finally {
		if (db?.open) db.close();
	}
}
