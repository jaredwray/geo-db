---
title: Formats & fields
order: 2
---

All three downloads originate from one canonical SQLite candidate. The release manifest records the SQLite schema, MMDB mapping and exporter versions. Check those versions before changing an integration.

## City MMDB

The database type is `geo-db-City`. Records use these standard MMDB paths when values are known:

| Field | Meaning |
|---|---|
| `country.iso_code`, `country.names.en` | Supported country or territory code and English name |
| `subdivisions[0].names.en` | Region name; a subdivision code is not fabricated |
| `city.names.en`, `city.geoname_id` | City name and matched GeoNames place ID |
| `location.latitude`, `location.longitude` | Estimated coordinates in decimal degrees |
| `location.time_zone` | IANA time zone of the matched GeoNames place |
| `postal.code` | Estimated postal code: the nearest one in the same country |

Unknown fields and empty parent objects are omitted. A real zero coordinate stays zero. An all-unknown location may be an empty record; a lookup gap is a missing record. Accuracy-radius claims are not populated.

The time zone and the postal code are in releases with SQLite schema 3 or later. Do not use the postal code as an address. The coordinates usually identify a city, and a large city has many postal codes.

## ASN MMDB

The database type is `geo-db-ASN`.

| Field | Meaning |
|---|---|
| `autonomous_system_number` | The network's ASN |
| `autonomous_system_organization` | Organization name, when available |
| `registered_country.iso_code` | Registration country or territory, when available |

Registration country is **not physical location**. Query the City database separately. ASN and location boundaries may differ, and either database may have a gap where the other has a record.

## SQLite schema 3

`PRAGMA user_version` is `3`. Earlier releases have schema `2`, with the same columns. In those releases, `postalCode` and `timezone` are always `NULL`.

The `locations` and `asns` tables have independent ranges. Both use `family` (4 or 6) and inclusive `start` / `end` BLOB endpoints: four big-endian bytes for IPv4 and sixteen for IPv6. Do not convert IPv6 endpoints to JavaScript numbers.

Find the greatest start at or below the address within its family, then check the end bound. This example checks the IPv4 address `8.8.8.8`:

```sql
SELECT * FROM (
  SELECT * FROM locations
  WHERE family = 4 AND start <= X'08080808'
  ORDER BY start DESC LIMIT 1
) WHERE end >= X'08080808';
```

Apply the same range lookup independently to `asns`. An address after the preceding range's end is a gap, not a match.

Locations contain `countryCode`, `country`, `region`, `city`, `lat`, `lng`, `geonameId`, `postalCode`, `timezone` and JSON `provenance`. Unknown values are SQL `NULL`. ASN rows contain `asn`, nullable `organization`, nullable `registrationCountryCode`, and JSON `sourceIds`.

`release_metadata` contains the release ID, source set digest, source metadata and per-family row counts. The released database opens without WAL or SHM sidecars and contains no raw benchmark observations. The complete [schema specification](https://github.com/jaredwray/geo-db/blob/main/docs/PUBLIC_SQLITE.md) and [MMDB mapping](https://github.com/jaredwray/geo-db/blob/main/docs/MMDB_EXPORT.md) live with the source code.
