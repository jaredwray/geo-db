# SQLite and MMDB exports

The offline exporter consumes one sealed [public SQLite schema 3](./PUBLIC_SQLITE.md) candidate and writes `city.mmdb`, `asn.mmdb`, and `database.sqlite.gz`. It creates a private output directory exclusively and writes `export.json` only after both MMDBs pass parity checks and the gzip decompresses to the original SQLite digest and byte count. An existing destination is an error. A failed directory stays private for investigation and has no successful completion result; use a new directory for retries.

This is increment D of the database build plan. Its parity evidence is not an independent geolocation accuracy benchmark or a publication approval. Benchmark/quality reports, R2 publication, scheduling, and API rollout remain later increments.

## Build and run

Install **Go 1.26.12**, keep the repository's Safe Chain shims first on `PATH`, and use `pnpm` for repository commands:

```sh
pnpm --filter @geo-db/geoip-db exporter:build
pnpm --filter @geo-db/geoip-db release:export /private/export-configuration.json
```

The JSON configuration supplies trusted local filesystem paths and the identity frozen by the build request:

```json
{
  "releaseId": "2026-09-20.123456789.1",
  "buildEpoch": 1789862400,
  "sqlite": {
    "path": "/private/canonical.sqlite",
    "sha256": "<the sealed SQLite SHA-256>",
    "bytes": 123456
  },
  "outputDirectory": "/private/exports/2026-09-20.123456789.1-attempt-1"
}
```

The parent output directory must already exist. `buildEpoch` is an explicit positive Unix timestamp in seconds, reused on a retry. The exporter verifies a private copy of the candidate before opening it, then checks integrity, table names, schema version, release identity, recorded row counts, overlap, and coverage in both families. Later mutation of the caller's file cannot alter the exported data. Source files and network credentials are not inputs to this command.

Filesystem paths are trusted operator/job configuration, and their parent directories must be owned by the build identity. The current callers are the local export and profiling commands. A remote trigger must allocate its own private workspace and choose these paths server-side. Hash verification checks file consistency; it does not grant permission to read an arbitrary client-selected path.

The equivalent library entry point is `exportPublicDatabase` in `packages/geoip-db/src/export/build.ts`. Its result binds the original SQLite hash/size and source-set hash to artifact hashes/sizes, row and address counts, reader versions, export settings, and stage durations. It records Node/zlib versions because those are part of byte reproducibility. Gzip uses level 9, fixed strategy/memory settings, a zero timestamp, and no source filename.

## Writer and toolchain

Selected [MaxMind's Go mmdbwriter v1.2.0](https://github.com/maxmind/mmdbwriter/tree/v1.2.0), pinned in `exporter/go.mod` and `go.sum`, instead of maintaining a custom MMDB binary encoder. The [weekly build](./RELEASE_EXECUTION.md) uses Go 1.26.12 and makes a static worker. The Node adapter reads ordered SQLite rows incrementally and sends JSON records with backpressure; the Go writer retains its search tree and deduplicated values in memory. City and ASN workers run sequentially so both trees are not resident together.

The worker also shares identical country and subdivision subrecords across distinct city/coordinate records. These values remain immutable through insertion and serialization. A per-build cache holds at most 16,384 entries; additional values are encoded normally. This reduces repeated nested maps that the writer's whole-record deduplication cannot share, without dropping or changing lookup fields.

Each export first copies the worker into its private workspace and hashes that copy. Its `version` command reports the Go compiler and module versions embedded in the executable. The adapter requires exporter version 1, Go 1.26.12, mmdbwriter v1.2.0, and maxminddb-golang/v2 v2.9.1; missing build information, replaced dependencies, and mismatched versions fail before exporting. All build and inspection stages use that same private copy. `export.json` records the executable digest/size and reported versions, so a stale binary cannot silently inherit the expected provenance. The digest identifies the executable; this check is not an authenticity signature for an untrusted binary.

Both databases use format 2.0, IPv6 trees with IPv4 support, 32-bit tree records, English names, an explicit epoch, and branded database types `geo-db-City` and `geo-db-ASN`. The description embeds release ID, record schema 1, exporter version 1, and writer version. Sorting and integer-only CIDR conversion preserve exact inclusive endpoints and produce the minimal cover for each interval. Equal adjacent values may be merged by the writer; gaps and value changes must remain identical.

Writer options are `IncludeReservedNetworks: true` and `DisableIPv4Aliasing: true`. SQLite has already applied our scope policy: the writer must neither remove reachable exceptions such as `192.0.0.9` nor replace canonical Teredo/6to4 values with IPv4 aliases. These cases are exercised in fixtures. MMDB stores IPv4 at the IPv6 `::/96` subtree; conflicting canonical IPv6 intervals are rejected. Generic readers can expose that storage subtree through IPv6 spellings, so consumers should treat it as the IPv4 storage convention, not additional canonical IPv6 coverage. IPv4-mapped, Teredo, and 6to4 aliases are not synthesized. See the [MMDB format](https://maxmind.github.io/MaxMind-DB/) and [pinned writer options](https://github.com/maxmind/mmdbwriter/blob/v1.2.0/tree.go).

Root `pnpm test` requires the pinned Go toolchain. It runs the existing lint/type/Vitest/V8 checks plus `gofmt`, `go vet`, Go tests, and a check that every Go coverage block was executed. TypeScript coverage must remain 100% for statements, branches, functions, and lines; Go reports and enforces 100% statement coverage. CI installs the pinned Go version before the existing root test command.

The export, profiling, and exporter-toolchain entry points are included in lint, type checking, and coverage. Their tests cover CLI arguments, source intake failures, frozen stage inputs, resource reporting, compiler selection, and Go coverage enforcement.

## Record schema 1

| Canonical field | MMDB field | Encoding |
|---|---|---|
| Location country code/name | `country.iso_code`, `country.names.en` | UTF-8 strings |
| Region | `subdivisions[0].names.en` | UTF-8 string |
| City/place ID | `city.names.en`, `city.geoname_id` | UTF-8 string, uint32 |
| Latitude/longitude | `location.latitude`, `location.longitude` | float64 pair; real zero remains zero |
| Time zone | `location.time_zone` | UTF-8 string, IANA name of the matched place |
| Postal code | `postal.code` | UTF-8 string, estimate |
| ASN | `autonomous_system_number` | uint32, including 4,294,967,295 |
| ASN organization | `autonomous_system_organization` | UTF-8 string |
| ASN registration country | `registered_country.iso_code` | UTF-8 string; not physical location |

Unknown fields are omitted, including empty parent objects. An all-unknown location retains an empty record so its interval is distinguishable from a lookup gap. The time zone and postal code fields were added to schema 1 with SQLite schema 3. They are optional, thus the schema number did not change. Confidence, estimated accuracy, continent IDs, and subdivision codes are not fabricated. Detailed field provenance and source notices stay in SQLite/release metadata; MMDB contains the documented lookup fields only.

Canonical GeoNames IDs are restricted to 1–4,294,967,295, matching the MMDB uint32 field. A larger upstream ID fails the SQLite build instead of producing a candidate that cannot be exported.

Full-source validation found that IPtoASN uses the literal `Unknown` as well as `None` for missing registration countries. Both retain the ASN range, become NULL in SQLite, and omit the country in MMDB. Malformed country values still fail parsing; provider markers do not imply a physical location.

It also found a DB-IP interval beginning at `::2` after the old scope filter removed only unspecified and loopback addresses. Canonical builders now exclude the entire deprecated IPv4-compatible `::/96` block, trimming crossing intervals without changing their remaining values. The SQLite validator rejects a collision before starting either MMDB worker, including candidates built with the earlier schema-2 policy. Existing candidates must be rebuilt from their frozen sources; exports never silently remove canonical rows.

The net.info reader dependency `@maxmind/geoip2-node` accepts the branded City database and maps its standard fields; the fixture test exercises that typed reader as well as the generic `maxmind` interface. Do not change the upper case of `City` and `ASN`: the typed GeoIP2 libraries look for these words in the database type.

- `City`: the MaxMind libraries for Node.js, Python, Java, PHP, and .NET accept `geo-db-City`.
- `ASN`: the Node.js library accepts `geo-db-ASN`. The Python, Java, PHP, and .NET libraries require `GeoLite2-ASN`, which is a MaxMind product name. Use a generic MMDB reader with these languages.
- Go: `geoip2-golang` accepts only its list of MaxMind names. Use `maxminddb-golang`.

The live API continues to load its existing configured databases. Exporting these files does not install them in the API or change the API's current missing-value behavior.

## Parity and failure checks

For every export, `maxminddb-golang/v2@2.9.1` enumerates the entire decoded network tree. The adapter compares normalized intervals and decoded values against SQLite, covering all represented addresses without expanding them into individual IPs. The Node `maxmind@5.1.0` reader independently checks metadata plus interval endpoints, a fixed-seed interior address, adjacent gap endpoints, and family tails. A mismatch or either reader's failure prevents the completion record.

Fixtures exercise independent location/ASN boundaries, unknown and zero values, exact IPv6 boundaries across 64 bits, maximum uint32, reserved exceptions, writer alias behavior, deterministic rebuilds, corrupt inputs, changed metadata/ranges, worker errors, early termination, and gzip round-trip failures. Failure cleanup closes active SQLite iterators and reaps subprocesses.

## Explicit full-size profiling

Ordinary tests use synthetic sources and need no upstream/R2 credentials. The following opt-in commands use a persistent directory so the same input bytes can be retried:

```sh
pnpm --filter @geo-db/geoip-db profile:export acquire ../../data/full-export-profile
pnpm --filter @geo-db/geoip-db profile:export sqlite ../../data/full-export-profile
pnpm --filter @geo-db/geoip-db profile:export export ../../data/full-export-profile
```

Only `acquire` downloads the current sources. It seals their hashes, HTTP metadata, timestamps, and definitions locally; this profiling path does not archive them to R2. Each stage writes elapsed time, peak Node RSS, sampled aggregate RSS for Node and child workers, sampled scratch usage, and the optional `GOMEMLIMIT` setting inherited by Go workers. RSS is summed per process and can double-count shared pages; sampling can miss short-lived peaks, particularly during synchronous SQLite work. Measurements are development observations and must be repeated on the chosen production executor with at least the planned headroom. Profiles and raw files remain private under ignored `data/` directories. Measured results are recorded with this increment in the planning document.

## Measured full-source run

The [September 20, 2026 development profile](./MMDB_PROFILE_2026-09-20.json) records a successful build from four frozen public source snapshots: DB-IP City Lite September 2026, GeoNames, and IPtoASN IPv4/IPv6. The corrected SQLite contains 7,748,977 location ranges and 580,102 ASN ranges. Full parity passed for 14,346,126 City networks and 707,714 ASN networks; the independent Node reader passed 23,240,999 City and 2,018,804 ASN lookups. The gzip round-trip matched the original 1,834,618,880-byte SQLite file and SHA-256.

| Measured stage | Elapsed |
|---|---:|
| Source acquisition | 25s |
| Canonical SQLite build | 21m 58s |
| Export input verification | 3m 20s |
| City build | 13m 13s |
| City parity and independent lookups | 32m 08s |
| ASN build | 19s |
| ASN parity and independent lookups | 1m 21s |
| SQLite gzip and round-trip | 1m 25s |
| Complete export | 51m 46s |

| Artifact | Bytes | SHA-256 |
|---|---:|---|
| `city.mmdb` | 139,914,207 | `5a5e30bdffd98a3cb7abd42cd80d5a6ec9fa705c639ac712f6d9abbe4c760736` |
| `asn.mmdb` | 12,363,675 | `3db406a26d7c44e8b12a31d76a885af548cec07f3dee2fdbb202c91c2021229a` |
| `database.sqlite.gz` | 151,790,495 | `692dde4d2022dce37a9f732cff14ba88aec78f9f38116d04c2562808bdf071d5` |

The successful stage durations sum to 74m 09s; they were measured separately on a shared Linux development host with two visible CPUs and about 7.76 GiB RAM. Export used `GOMEMLIMIT=2GiB`, which is a soft Go runtime setting, not a process RSS cap. Peak sampled Node/worker RSS was 2.84 GiB during export; maximum measured scratch was 5.18 GiB during SQLite construction. Node's OS-reported maximum RSS was 0.89 GiB for SQLite and 0.55 GiB for export. The report includes exact bytes, timestamps, source and executable hashes, toolchain versions, failed attempts, and sampling limitations.

These measurements exclude R2 archival/publication/download checks, the independent accuracy benchmark, and monetary cost. Scratch sampling excludes OS temporary files and retained failed attempts moved outside the measured directory. Reprofile the chosen production executor with the planned headroom before selecting GitHub runner or Cloud Run resources. This run proves SQLite/MMDB parity and gzip integrity; full-size byte-for-byte replay and independent geolocation quality remain staging and later-increment checks.
