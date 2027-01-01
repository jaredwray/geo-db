# Public SQLite schema 3

`buildPublicSQLite` in `packages/geoip-db/src/release/sqlite.ts` creates the public SQLite candidate for the versioned release pipeline. It accepts a release ID, a validated source archive, the local archive paths returned by replay, and an unused output path. It performs no downloads. This is the SQLite increment of the database build plan. The [MMDB exporter](./MMDB_EXPORT.md) adds City/ASN files and deterministic compression; the [release validator](./RELEASE_VALIDATION.md) checks the complete local bundle. Publication and scheduled execution follow in later increments.

```typescript
import { replaySourceArchive } from "./src/sources/archive.js";
import { buildPublicSQLite } from "./src/release/sqlite.js";

const files = await replaySourceArchive(privateStore, archive, intakeDirectory);
const candidate = await buildPublicSQLite({
  releaseId,
  archive,
  files,
  outputPath: `${outputDirectory}/${releaseId}.sqlite`,
});
```

The existing `pnpm build:candidate` command still produces the legacy diagnostic schema. The new function is intended for the release orchestrator; it does not change the live API's database or enable publication.

## Inputs and completion

`files` and `outputPath` are trusted local build configuration supplied by the orchestrator. They are not accepted from an HTTP request or derived from upstream archive contents. This function is not a filesystem sandbox: a caller that exposes it to untrusted users must constrain these paths at its own input boundary. Source identifiers and formats are validated before staging; destination filenames use only the five required identifiers and fixed extensions. Hash and size verification controls which bytes may be ingested and promoted, not which caller-selected files may be opened.

Exactly five cleared sources are required: `geonames` and `geonames_postal` (`geonames-zip`), `dbip` (`dbip-gzip`), and `iptoasn_v4`/`iptoasn_v6` (`asn-gzip`). Each archive is copied into a unique private staging directory while verifying its SHA-256 and byte count. Only these copies are parsed, so mutable caller files and old extraction caches cannot supply different bytes after verification. A replay may use an older archive with a new release ID; its original source identity and timestamps are preserved. An archive from before schema 3 has only four sources. The builder rejects such an archive.

GeoNames place matching reuses the existing name, administrative-division, and distance rules. If the full city name finds no place, the matcher tries the name without the district in parentheses at its end. Then it tries the alternate names of populated places. Each step applies the same administrative-division rule and the same 50 km limit, and a later step cannot change the result of an earlier step. See the [matcher steps](../packages/geoip-db/README.md#canonical-build). DB-IP and ASN parsers retain their endpoint, coordinate, country-code syntax, and ASN validation. Both range tables subtract the special-purpose intervals and retain the reachable exceptions defined in `src/ip/scope.ts`. Malformed input, overlapping intervals, a failed GeoNames stage, a failed postal code stage, or missing location/ASN coverage in either family prevents promotion. ASN 0 represents an unrouted interval and is omitted.

The excluded IPv6 space includes all of `::/96`: unspecified, loopback, and the IPv4-compatible address form deprecated by [RFC 4291 §2.5.5.1](https://www.rfc-editor.org/rfc/rfc4291.html#section-2.5.5.1). This is an explicit canonical policy choice in addition to the IANA special-purpose registry rules. A source interval crossing the boundary is trimmed to `::1:0:0`; its remaining values are preserved. [Mixed-family MMDBs use `::/96` to store IPv4](https://maxmind.github.io/MaxMind-DB/#ipv4-addresses-in-an-ipv6-tree), so retaining independent IPv6 values there would conflict with IPv4. Validation rejects older candidates that still contain such ranges before starting a writer.

The build writes a compact copy with `VACUUM INTO` and replaces the working database with it. Then it opens the copy read-only and checks its integrity before hashing. This needs less disk than a `VACUUM` in place, which also writes a temporary copy and a rollback journal. Raw GeoNames, alternate name, postal, legacy range, source-snapshot, and ingest-run tables are removed before compaction. The output opens independently without WAL/SHM files. The final hard-link promotion refuses to replace an existing output, including one created concurrently.

The result contains `path`, `sha256`, `bytes`, `sourceSetSha256`, per-family location/ASN row counts, and `cleanupErrors`. A cleanup error after promotion is reported alongside the valid artifact; callers must include it in operational reporting. Failures after staging starts throw `PublicBuildFailure`, whose `candidatePath` identifies the private working database location (the file might not yet exist if copying or opening failed). The working directory is retained for diagnosis and must remain private. After the GeoNames and postal code stages pass, the build deletes the two private archives and their extracted text, thus a later failure does not retain them. Validation errors before staging do not create a working directory. No cleanup or retry is allowed to replace a previously promoted output.

## Range representation

`locations` and `asns` are separate `STRICT, WITHOUT ROWID` tables with primary key `(family, start)`. They may have different boundaries and gaps: one location interval can cross multiple ASN intervals, and an ASN interval can have no location record.

| Column | Type | Meaning |
|---|---|---|
| `family` | INTEGER, required | 4 or 6 |
| `start`, `end` | BLOB, required | Inclusive endpoints, 4 bytes for IPv4 or 16 for IPv6, in big-endian order |

Endpoints must have matching widths and `start <= end`. Fixed-width bytes preserve exact IPv6 values and allow SQLite comparisons without converting addresses to JavaScript numbers. For a point lookup, find the row with the greatest `start` less than or equal to the encoded address within its family, then check that its `end` is greater than or equal to that address. A failed end check is a gap, not a match. Apply this independently to each table.

## Location fields

| Column | Type | Meaning and provenance |
|---|---|---|
| `countryCode` | TEXT or NULL | Supported DB-IP uppercase country/territory code; unknown or unsupported codes become NULL |
| `country` | TEXT or NULL | English name derived from the code using Node/ICU; NULL when no display name is available |
| `region`, `city` | TEXT or NULL | Trimmed DB-IP names; blank becomes NULL |
| `lat`, `lng` | REAL or NULL | Both known decimal degrees or both NULL; a real `(0, 0)` remains zero |
| `geonameId` | INTEGER or NULL | Matching GeoNames place ID, 1–4,294,967,295 for the MMDB uint32 domain; no match becomes NULL. For a city with a district in parentheses, the ID is that of the city |
| `timezone` | TEXT or NULL | IANA time zone of the matched GeoNames place. NULL if there is no matched place |
| `postalCode` | TEXT or NULL | Estimate: the nearest GeoNames postal code in the same country, less than 50 km from the coordinates. NULL if there is none |
| `provenance` | TEXT, required | JSON object mapping populated fields to source ID arrays; `geonameId` and `timezone` use `dbip` and `geonames`, `postalCode` uses `dbip` and `geonames_postal`, other fields use `dbip` |

Source parsers validate code syntax; the public builder additionally requires a Node/ICU English region name and excludes supranational and test-region markers. Unsupported codes such as `AA` and regional allocation markers such as `AP`/`EU` become NULL without removing their ranges or other populated fields. Supported territory codes such as `XK` remain available; this is not a strict ISO membership assertion. The release validator rejects candidates containing unnormalized codes. Independent accuracy and coverage checks still require the reviewed benchmark. Unsupported aliases and confidence fields are absent. Consumers must preserve NULL as unknown; MMDB export omits unknown fields rather than substituting zero, empty strings, or guessed places.

### Time zones and postal codes

The two fields are estimates. They describe the location that DB-IP gives, not the position of a device.

- A time zone needs a matched `geonameId`. The build does not guess a time zone from the country.
- A postal code comes from coordinates that usually identify a city. A large city has many postal codes, thus the code is frequently not the code of the user.
- GeoNames has postal codes for approximately 120 countries. For some countries it has only the first part of each code. Examples are Canada, Great Britain, Ireland, and the Netherlands.

## ASN fields

| Column | Type | Meaning |
|---|---|---|
| `asn` | INTEGER, required | 1 through 4,294,967,295 |
| `organization` | TEXT or NULL | IPtoASN organization; empty becomes NULL |
| `registrationCountryCode` | TEXT or NULL | Supported IPtoASN registration country/territory; missing or unsupported codes, including `AP`/`EU`, become NULL; **not physical location** |
| `sourceIds` | TEXT, required | JSON array containing `iptoasn_v4` or `iptoasn_v6` |

## Release metadata and repeatability

`PRAGMA user_version` is 3. The `release_metadata` key/value table contains `releaseId`, `sqliteSchemaVersion`, `sourceArchiveCreatedAt`, `sourceSetSha256`, `sources` (JSON source metadata), and `counts` (JSON per-family row counts). `sourceSetSha256` hashes the UTF-8 JSON serialization of the parsed source archive. No current build timestamp is written into public rows; identical release ID, archive, and input bytes produce identical fixture database bytes with the same SQLite, Node/ICU, and builder versions. Build/toolchain identities belong in the release manifest.

Tests cover independent ASN boundaries, exact IPv6 endpoints, special-purpose gaps, real zeros versus missing coordinates, allowed provenance, derived fields without evidence, bounded insertion batches, corrupt or changed archives, overlapping intervals, repeatability, standalone reopening, raw-data removal, and promotion conflicts. Full-size runtime, memory, and scratch-space measurements remain required before choosing the production executor.

## Changes from schema 2

Schema 3 has the same tables and columns as schema 2. In schema 2, `postalCode` and `timezone` were always NULL. A consumer that reads schema 2 can read schema 3 if it accepts the new `user_version`.

The build writes only schema 3. The downloader and the validator also read schema 2, because the previous published release can have that schema. See [release validation](./RELEASE_VALIDATION.md#the-first-release-with-schema-3).
