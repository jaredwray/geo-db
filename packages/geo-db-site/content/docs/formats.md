---
title: Formats & fields
description: See the fields in City, ASN and SQLite. Learn what a missing value means and how to query IP ranges.\norder: 2
---

City gives you a location estimate. ASN gives you network details. SQLite includes both. Each dataset covers different IP ranges, so one lookup can succeed when the other has no match.

## What does a missing value mean?

| What you see | What it means |
| --- | --- |
| No record | This database has no range that covers the address. |
| A City record with no fields | The address matches a range, but we have no location details for it. |
| An absent MMDB field or SQL `NULL` | We don’t have a value for that field. |
| A latitude or longitude of `0` | Zero is a valid coordinate. Keep it. |
| A registration country in ASN | The network is registered there. Use City for a location estimate. |

## City MMDB

The database type is `geo-db-City`. Each record includes only the fields we know.

| Field | Meaning |
|---|---|
| `country.iso_code`, `country.names.en` | Supported country or territory code and English name |
| `subdivisions[0].names.en` | Region name, without a subdivision code |
| `city.names.en`, `city.geoname_id` | City name and matched GeoNames place ID |
| `location.latitude`, `location.longitude` | Estimated coordinates in decimal degrees |
| `location.time_zone` | IANA time zone of the matched GeoNames place |
| `postal.code` | Nearest postal code in the same country (an estimate) |

City omits empty parent objects and does not include an accuracy radius. Time zones and postal codes are available only in files from releases with SQLite schema 3 or later.

## ASN MMDB

The database type is `geo-db-ASN`.

| Field | Meaning |
|---|---|
| `autonomous_system_number` | The network's ASN |
| `autonomous_system_organization` | Organization name, when available |
| `registered_country.iso_code` | Registration country or territory, when available |

## Which version am I using?

Run `PRAGMA user_version;` in SQLite. The release manifest also lists the SQLite schema, MMDB field mapping and exporter versions.

- **Schema 2** always returns `NULL` for `postalCode` and `timezone`.
- **Schema 3** can include a time zone and an estimated postal code. That code may cover a different part of the city. Do not use it as a street address.

## Look up an IP address in SQLite

The `locations` and `asns` tables have independent ranges. Both use `family` (4 or 6) and inclusive `start` and `end` BLOB values. Each value uses four big-endian bytes for IPv4 or sixteen for IPv6. Do not convert IPv6 endpoints to JavaScript numbers.

Find the largest `start` at or below the address in its family. Check that the address does not exceed `end`. This example checks the IPv4 address `8.8.8.8`.

```sql
SELECT * FROM (
  SELECT * FROM locations
  WHERE family = 4 AND start <= X'08080808'
  ORDER BY start DESC LIMIT 1
) WHERE end >= X'08080808';
```

Apply the same range lookup independently to `asns`. If the address exceeds `end`, the lookup has no match.

Locations contain `countryCode`, `country`, `region`, `city`, `lat`, `lng`, `geonameId`, `postalCode`, `timezone` and JSON `provenance`. Unknown values are SQL `NULL`. ASN rows contain `asn`, nullable `organization`, nullable `registrationCountryCode`, and JSON `sourceIds`.

`release_metadata` contains the release ID, source set digest, source metadata and per-family row counts. The released database opens without WAL or SHM sidecars and contains no raw benchmark observations. The complete [schema specification](https://github.com/jaredwray/geo-db/blob/main/docs/PUBLIC_SQLITE.md) and [MMDB mapping](https://github.com/jaredwray/geo-db/blob/main/docs/MMDB_EXPORT.md) live with the source code.
