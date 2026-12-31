import type Database from "better-sqlite3";
import type { PublicAsn, PublicLocation } from "../release/sqlite.js";
import { type Interval, interval } from "./ranges.js";

export type Kind = "city" | "asn";
export type RecordData = Record<string, unknown>;
export interface ExportRecord extends Interval {
	data: RecordData;
}

export function cityRecord(row: PublicLocation): RecordData {
	const data: RecordData = {};
	const country: RecordData = {};
	if (row.countryCode !== null) country.iso_code = row.countryCode;
	if (row.country !== null) country.names = { en: row.country };
	if (Object.keys(country).length) data.country = country;
	if (row.region !== null) data.subdivisions = [{ names: { en: row.region } }];
	const city: RecordData = {};
	if (row.city !== null) city.names = { en: row.city };
	if (row.geonameId !== null) city.geoname_id = row.geonameId;
	if (Object.keys(city).length) data.city = city;
	if ((row.lat === null) !== (row.lng === null))
		throw new Error("Incomplete coordinates");
	const location: RecordData = {};
	if (row.lat !== null) {
		location.latitude = row.lat;
		location.longitude = row.lng;
	}
	if (row.timezone !== null) location.time_zone = row.timezone;
	if (Object.keys(location).length) data.location = location;
	if (row.postalCode !== null) data.postal = { code: row.postalCode };
	return data;
}

export function asnRecord(row: PublicAsn): RecordData {
	const data: RecordData = { autonomous_system_number: row.asn };
	if (row.organization !== null)
		data.autonomous_system_organization = row.organization;
	if (row.registrationCountryCode !== null)
		data.registered_country = { iso_code: row.registrationCountryCode };
	return data;
}

/**
 * SQLite keeps the sort on disk; only one record is materialized at a time.
 * Schema 2 has no postal code and no time zone. Use `schema2Fields` to compare with it.
 */
export function* records(
	db: Database.Database,
	kind: Kind,
	schema2Fields = false,
): Generator<ExportRecord> {
	const table = kind === "city" ? "locations" : "asns";
	for (const row of db
		.prepare(`SELECT * FROM ${table} ORDER BY family, start`)
		.iterate() as Iterable<PublicLocation | PublicAsn>) {
		yield {
			...interval(row),
			data:
				kind === "city"
					? cityRecord(
							schema2Fields
								? {
										...(row as PublicLocation),
										postalCode: null,
										timezone: null,
									}
								: (row as PublicLocation),
						)
					: asnRecord(row as PublicAsn),
		};
	}
}
