import type Database from "better-sqlite3";

interface Range<T> {
	id: number;
	start: T;
	end: T;
}

/** Check both tables for overlaps while retaining only the preceding row. */
export function validateCanonicalRanges(db: Database.Database): void {
	assertDisjoint(
		db
			.prepare(
				'SELECT id, start, "end" FROM geoip_v4_ranges ORDER BY start, "end"',
			)
			.iterate() as Iterable<Range<number>>,
		"IPv4",
		(a, b) => a - b,
	);
	assertDisjoint(
		db
			.prepare(
				'SELECT id, startBin AS start, endBin AS "end" FROM geoip_v6_ranges ORDER BY startBin, endBin',
			)
			.iterate() as Iterable<Range<Buffer>>,
		"IPv6",
		Buffer.compare,
	);
}

function assertDisjoint<T>(
	rows: Iterable<Range<T>>,
	family: string,
	compare: (a: T, b: T) => number,
): void {
	let previous: Range<T> | undefined;
	for (const row of rows) {
		if (previous && compare(row.start, previous.end) <= 0) {
			throw new Error(
				`Overlapping ${family} ranges: rows ${previous.id} and ${row.id}`,
			);
		}
		previous = row;
	}
}

/** Stored coordinates must be numeric decimal degrees within bounds; (0, 0) marks an unknown location. */
export function validateCanonicalCoordinates(db: Database.Database): void {
	for (const table of ["geoip_v4_ranges", "geoip_v6_ranges"]) {
		const row = db
			.prepare(
				`SELECT id, lat, lng FROM ${table} WHERE typeof(lat) NOT IN ('integer', 'real') OR typeof(lng) NOT IN ('integer', 'real') OR lat < -90 OR lat > 90 OR lng < -180 OR lng > 180 ORDER BY id LIMIT 1`,
			)
			.get() as { id: number; lat: unknown; lng: unknown } | undefined;
		if (row) {
			throw new Error(
				`Invalid coordinates in ${table} row ${row.id}: ${row.lat}, ${row.lng}`,
			);
		}
	}
}

/**
 * Stored country codes must be empty (unknown) or two uppercase ASCII letters, for the
 * location and the network alike. The columns are NOT NULL, but the scan rejects NULL
 * anyway so it does not depend on the schema.
 */
export function validateCanonicalCountries(db: Database.Database): void {
	for (const table of ["geoip_v4_ranges", "geoip_v6_ranges"]) {
		for (const column of ["country", "asnCountry"]) {
			const row = db
				.prepare(
					`SELECT id, ${column} AS value FROM ${table} WHERE ${column} IS NULL OR (${column} != '' AND ${column} NOT GLOB '[A-Z][A-Z]') ORDER BY id LIMIT 1`,
				)
				.get() as { id: number; value: unknown } | undefined;
			if (row) {
				throw new Error(
					`Invalid ${column} in ${table} row ${row.id}: ${row.value}`,
				);
			}
		}
	}
}
