import { isIP } from "node:net";
import { isDeepStrictEqual } from "node:util";
import { identifier } from "@geo-db/contracts";
import Database from "better-sqlite3";
import { toUint32 } from "../../ip/ipv4.js";
import { to16ByteBEBuffer } from "../../ip/ipv6.js";
import { isReadableSchema } from "../../release/schema.js";
import {
	assertSQLiteIntegrity,
	type PublicAsn,
	type PublicLocation,
} from "../../release/sqlite.js";
import type { Prediction } from "./types.js";

/** Read only a verified private copy. This lookup adapter does not certify the entire release. */
export function openQualityDatabase(path: string) {
	const db = new Database(path, { readonly: true, fileMustExist: true });
	try {
		const tables = (
			db
				.prepare(
					"SELECT name FROM sqlite_master WHERE type='table' ORDER BY name",
				)
				.all() as { name: string }[]
		).map((row) => row.name);
		if (
			!isReadableSchema(String(db.pragma("user_version", { simple: true }))) ||
			!isDeepStrictEqual(tables, ["asns", "locations", "release_metadata"])
		)
			throw new Error("Expected a public SQLite schema");
		assertSQLiteIntegrity(db);
		const metadata = db
			.prepare("SELECT value FROM release_metadata WHERE key='releaseId'")
			.get() as { value: string } | undefined;
		const releaseId = identifier.parse(metadata?.value);
		const locations = db.prepare(
			"SELECT * FROM locations WHERE family=? AND start<=? ORDER BY start DESC LIMIT 1",
		);
		const asns = db.prepare(
			"SELECT * FROM asns WHERE family=? AND start<=? ORDER BY start DESC LIMIT 1",
		);
		return {
			releaseId,
			close: () => db.close(),
			lookup(ip: string): Prediction {
				const family = isIP(ip);
				if (family !== 4 && family !== 6)
					throw new Error("Invalid benchmark IP");
				const key =
					family === 4
						? Buffer.from(toUint32(ip).toString(16).padStart(8, "0"), "hex")
						: to16ByteBEBuffer(ip);
				const location = locations.get(family, key) as
					| PublicLocation
					| undefined;
				const network = asns.get(family, key) as PublicAsn | undefined;
				const row =
					location && Buffer.compare(key, location.end) <= 0 ? location : null;
				if (row && (row.lat === null) !== (row.lng === null))
					throw new Error("Incomplete canonical coordinates");
				return {
					found: row !== null,
					country: row?.countryCode ?? null,
					region: row?.region ?? null,
					city: row?.city ?? null,
					asn:
						network && Buffer.compare(key, network.end) <= 0
							? network.asn
							: null,
					coordinates:
						row && row.lat !== null
							? { lat: row.lat, lng: row.lng as number }
							: null,
				};
			},
		};
	} catch (error) {
		db.close();
		throw error;
	}
}
