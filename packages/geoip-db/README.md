# @geo-db/geoip-db

City-level IP geolocation database builder. Ingests [DB-IP City Lite](https://db-ip.com/db/lite.php), [GeoNames](https://www.geonames.org/), and [IPtoASN](https://iptoasn.com/) data, enriches it with timezone, GeoNames ID, alias, postal, and ASN lookups, and builds each release into a fresh SQLite candidate that is promoted to `geoip-<release-id>.db` only after every stage completes.

## How It Works

`pnpm build:candidate` acquires every source first, then runs every stage against one fresh candidate database:

```
1. Acquire sources   ->  download (or reuse cached/local files), digest, verify against --pin
2. Ingest GeoNames   ->  geonames_places / geonames_alternate_names
3. Ingest postal     ->  geonames_postal_codes
4. Load IPtoASN      ->  in-memory ASN resolver
5. Build canonical   ->  geoip_v4_ranges / geoip_v6_ranges (streamed from DB-IP)
6. Promote           ->  data/geoip-<release-id>.db + data/geoip-<release-id>.sources.json
```

The release ID is chosen once when the run starts (the UTC date by default, or `--release-id`) and is recorded in the candidate's `release_metadata` table, so a run crossing midnight cannot switch files between stages. The candidate lives in a hidden staging directory beside the destination and is hard-linked into place after the last stage completes, so promotion is atomic and never replaces an existing file. Reusing a release ID fails before any stage runs; pick a new ID (for example `2026-09-12.2`) for a local rebuild on the same day.

A source that cannot be read or does not match the pin, a stage that persists a failure, an ASN or DB-IP input that cannot be loaded, or a canonical build with no IP ranges fails the run: the staging directory is removed, the command exits nonzero, and existing releases are never opened, appended to, or replaced. Failed candidates are not retained; the errors are printed instead. A staging directory that cannot be removed, or a sources sidecar that cannot be created, is reported as an error, and the command exits nonzero even when the candidate was promoted. Staging directories left behind by an interrupted process are neither adopted nor cleaned up automatically.

### Source snapshots and pins

The five inputs are independent, so they are downloaded and extracted concurrently; when one fails, the run waits for the others to settle and then reports every failure, so no download keeps running after the failure is printed. Every input file is streamed through SHA-256 before any stage runs, and the candidate records each snapshot in its `source_snapshots` table: `id`, `url`, `retrievedAt`, `bytes`, and `sha256`. Snapshots are the files as obtained (the GeoNames and postal `.zip` archives and the IPtoASN `.gz` archives, not the text extracted from them), so the digest can be checked against the upstream download. The IDs are `geonames`, `geonames_postal`, `iptoasn_v4`, `iptoasn_v6`, and `dbip`; local IPtoASN files given with `--iptoasn-file` are recorded as `iptoasn_1`, `iptoasn_2`, … in the order given. The `url` is the download URL reduced to scheme, host, and path (credentials in the URL and presigned query strings are used to fetch but never recorded or printed), or a `file:` URL for a local file. `retrievedAt` is when the local snapshot file was last written, which is the download time for cached downloads and the copy time for local files; upstream edition metadata such as `Last-Modified` is not captured yet.

Two rules keep the recorded bytes and the ingested bytes the same. Text extracted from a `.zip` is written beside the archive under a name that includes the archive digest (`allCountries-2026-09-<digest>.txt`), so replacing an archive at the same path never reuses text extracted from an earlier one. Every cached download records the URL it came from in a `.url` file beside it (`allCountries-2026-09.zip.url`); a request for a different URL that maps to the same cache name downloads again instead of relabelling the cached bytes, while a file placed in the cache by hand is adopted and marked with the first URL that uses it.

After promotion the same records are written to `geoip-<release-id>.sources.json` beside the database, and the CLI prints them, so a CI log shows exactly which bytes a release was built from. That sidecar is a valid pin: `--pin <path>` accepts any JSON with a `sources` array of `{ id, sha256, bytes }` objects (other fields are ignored) and fails the run, before any stage runs or the candidate database is created, unless every acquired source is pinned with the same digest and size and every pinned source was used. Because downloads are cached by month, a mismatch may mean a stale cache rather than a changed upstream file; the error says so, and `--force` re-downloads.

Rebuilding the same snapshots yields the same canonical content: the `geoip_v4_ranges` and `geoip_v6_ranges` rows (ignoring `id`, `runId`, and `updatedAt`), `geonames_places`, `geonames_admin1`, `geonames_postal_codes`, and the snapshot digests are identical across runs, which the test suite checks. Only build metadata deliberately varies: `ingest_runs` identifiers and timestamps, `release_metadata.createdAt`, `runId`/`updatedAt` on every range, `retrievedAt`, and the release ID itself. License, edition, and attribution fields for the release manifest are not recorded yet; see the [source policy](../../docs/SOURCE_POLICY.md).

The versioned release pipeline adds `acquireSourceArchive` and `replaySourceArchive` in `src/sources/archive.ts`. Intake fetches the enabled sources afresh with bounded retries and an abort deadline, records edition/HTTP/attribution metadata, uploads the original archives to private storage, and verifies a streamed download against each full-file digest. A durable record for each finished source permits interrupted intake to resume within 24 hours. A sealed archive is immutable; replay preserves the original source IDs and compressed-byte pins and makes no upstream requests. Default release inputs are DB-IP, GeoNames places, GeoNames postal codes, and both IPtoASN archives; boundary-derived timezone data remains excluded by policy.

`R2ObjectStore` in `src/release/objects.ts` supplies conditional JSON writes and streaming file transfers. Archive uploads receive unique physical keys under `sources/<id>/<sha256>/`; JSON manifests bind those keys to their source identities. Use a private build bucket for these archives. See the [launch plan](../../docs/GEO_DB_LAUNCH_PLAN.md) for the remaining builder/export/publisher integration.

### Public SQLite release candidate

The independent benchmark command, `pnpm quality:report CONFIG.json`, evaluates pinned public SQLite files against frozen reviewed observations and produces aggregate JSON/HTML for geo-db.org. See the [benchmark guide](../../docs/QUALITY_BENCHMARK.md) for private evidence intake, versioned policies, input pins, denominators, uncertainty, and baseline comparisons. The checked-in empty benchmark and draft policy intentionally report incomplete; a passing benchmark alone does not authorize publication.

`pnpm quality:import-atlas CONFIG.json` makes a private benchmark from RIPE Atlas records. A person must approve it before the evaluator scores it. See the [import steps](../../docs/QUALITY_BENCHMARK.md#import-ripe-atlas-records).

`pnpm quality:compare CONFIG.json` compares the current release with other free databases. See the [comparison steps](../../docs/QUALITY_BENCHMARK.md#compare-geo-db-with-other-free-databases).

`pnpm release:validate CONFIG.json` performs the complete local release assessment: source eligibility/freshness and bytes, every canonical row, City/ASN parity with two readers, canonical gzip, independent quality, published-baseline changes, and bound build measurements. It produces the existing V2 report plus aggregate JSON/HTML evidence. See [release validation](../../docs/RELEASE_VALIDATION.md) for pins, reviewed policies, output semantics, and the remaining R2 publication boundary.

`pnpm release:fetch CONFIG.json` downloads an explicitly pinned published release from a configured HTTPS origin, checks its E2 evidence and every file digest, reopens SQLite and both MMDBs, and atomically installs a versioned local bundle. See [pinned release downloads](../../docs/RELEASE_DOWNLOAD.md) for configuration, byte limits, trusted output paths, and concurrent installation behavior.

`pnpm release:report CONFIG.json` builds a static public report archive from explicitly pinned release metadata: download links and hashes, source attribution, release checks, aggregate quality evidence and versioned JSON. It needs no private credentials or benchmark observations and leaves previous snapshots intact on failure. See [public release reports](../../docs/PUBLIC_RELEASE_REPORTS.md) for empty-state builds, curated release pins, snapshot installation, and the later geo-db.org website integration.

`pnpm review:places CONFIG.json PACKETS.jsonl RESULTS.jsonl` asks an OpenAI reviewer and a Grok reviewer, independently, whether two place records name the same place. It records each answer as a contract judgment and combines the two under a versioned decision rule, where a failure never becomes agreement. It stays within a per-run spend ceiling, and archives answered judgments so that a run resumes and `--replay` rebuilds results without calls. Nothing runs until the owner configures the models, prices and ceiling. See [AI place review](../../docs/AI_REVIEW.md).

`pnpm release:publish CONFIG.json` publishes verified exports and aggregate evidence to versioned R2 keys, verifies API/public downloads, and conditionally updates discovery. It also supports discovery reads, cancellation, recovery, and pinned rollback. See [R2 publication](../../docs/RELEASE_PUBLICATION.md) for explicit bucket configuration, credentials, upload journals, and remaining staging checks.

`pnpm release:build CONFIG.json` connects fresh source intake, public SQLite, City/ASN MMDB and gzip export, release validation, and verified private storage. It records stage outcomes and produces a passing-build handoff for the separate publisher. See [private build orchestration](../../docs/RELEASE_BUILD.md) for frozen inputs, private credentials, retries, measurements, and completion semantics. Weekly scheduling, executor deployment, and retention remain G2.

`buildPublicSQLite` in `src/release/sqlite.ts` builds schema 3 from the five frozen release archives. It verifies private input copies, stores location and ASN ranges independently for both families, preserves real zero coordinates, and uses NULL for missing values. The time zone comes from the matched GeoNames place. The postal code is an estimate from the nearest GeoNames postal code. Successful builds produce a compact standalone SQLite file with only canonical ranges and release metadata; failed working directories remain private for diagnosis. Existing output files are never replaced.

`exportPublicDatabase` in `src/export/build.ts` turns that sealed candidate into City/ASN MMDBs and deterministic SQLite gzip. It verifies complete decoded interval parity with the Go reader, checks lookups with the Node reader, and writes private completion evidence after all three artifacts pass. Go 1.26.12 is required for `pnpm exporter:build` and the root test suite. See [MMDB export and profiling](../../docs/MMDB_EXPORT.md) for the pinned writer, field mapping, CLI configuration, and explicit full-size integration commands.

See [Public SQLite schema 3](../../docs/PUBLIC_SQLITE.md) for the callable API, tables, field provenance, missing-value semantics, and completion/error behavior. The existing CLI and API continue using their legacy paths until the later orchestration and consumer increments.

### GeoNames ingest

Downloads `allCountries.zip` from GeoNames (or reads `--geonames-file`) and loads populated places (feature class `P`) into `geonames_places`, keyed by their name and ASCII name in one normalized form (compatibility-decomposed, diacritics stripped, lowercased, whitespace collapsed), so `São Paulo`, `Sao Paulo`, and `SAO PAULO` find the same row. A place whose coordinates are missing, non-numeric, or out of range, or whose country code is not blank or alpha-2, fails the stage rather than being stored with a guessed value. Every first-order administrative division (feature `A`/`ADM1`) is kept as well, whatever feature classes are selected, and stored in `geonames_admin1` under its name, its ASCII name, and each of its comma-separated alternate names, marked as primary or alternate; a division without a country or admin1 code can map nothing, so it is skipped and counted in `ingest_runs.recordsSkipped`. Stage 5 uses both tables to resolve `geonameId` values. The stage also stores the comma-separated alternate names of each populated place in `geonames_place_alternates`, with the same keys. Stage 5 uses this table to find a place that DB-IP gives by a different name. Alternate names of places are not ingested yet, so `geonames_alternate_names` stays empty and every promoted range has `cityAliases` of `[]` until that stage is added. Databases built before `geonames_admin1` existed keep the older `geonames_places` key columns and must be rebuilt.

### Postal ingest

Loads the GeoNames postal `allCountries.zip` into `geonames_postal_codes`, used in stage 5 for estimated postal codes. Rows without a postal code are skipped unchecked, and rows without a country or coordinates are skipped because estimates are looked up by country and position; a row that has a postal code but a malformed country code or malformed coordinates fails the stage with its line number.

### Canonical build

Streams the DB-IP City Lite CSV (gzipped) directly into the canonical tables while enriching each range with:

- **Timezone** via [geo-tz](https://github.com/evansiroky/node-geo-tz) (lat/lng -> IANA timezone)
- **GeoNames ID** only when the row's country, region, city, and coordinates agree on one place: the city must match a `geonames_places` name or ASCII name in the row's country; when the region is the primary name of exactly one of that country's divisions in `geonames_admin1` (or, failing that, an alternate name of exactly one), the place must lie in that division, while a blank, unknown, or ambiguous region constrains nothing; and the place must lie within 50 km of the row's coordinates. The nearest such place wins (ties go to the larger population, then the lower ID), so a row without coordinates, or whose stated region or position contradicts every same-name place, keeps `geonameId` 0 rather than the most populous namesake (aliases follow once alternate names are ingested). The matcher tries four steps in sequence and stops at the first step that finds a place. Each step applies the same region check and the same 50 km limit:
  1. The city is the name or the ASCII name of a place.
  2. The city without the district in parentheses at its end is the name or the ASCII name of a place. DB-IP writes `Seattle (Downtown Seattle)` for a district of Seattle.
  3. The city is an alternate name of a populated place in `geonames_place_alternates`. GeoNames has `New York` only as an alternate name of `New York City`.
  4. The city without the district in parentheses is an alternate name of a populated place.
- **Postal code** estimated from the nearest `geonames_postal_codes` row
- **ASN metadata** only when one IPtoASN interval contains the whole location range

Every DB-IP row must parse: its endpoints must be valid, its country must be blank or an unknown marker (`ZZ`, stored as empty) or exactly two uppercase letters, and its coordinates must be either blank (an unknown location, stored as `0`, `0` and left unenriched) or decimal degrees within -90..90 and -180..180. The same country rule applies to IPtoASN registration countries (`None` is stored as empty). The resulting ranges must not overlap, and final scans reject any stored coordinate outside those bounds and any stored country or registration country that is neither empty nor alpha-2. Any of these problems fails the build and names the CSV record or row.

Special-purpose address space is never located. Every block the IANA IPv4 and IPv6 special-purpose registries mark as not globally reachable (private use, shared address space, loopback, link-local, documentation, benchmarking, the IETF protocol assignment blocks, IPv4-mapped and other transition or local-use prefixes, unique local addresses, and reserved space) plus multicast is subtracted from every DB-IP row before it is stored, while the more-specific allocations the registries mark reachable (such as the PCP and TURN anycast addresses, AMT, AS112, ORCHIDv2, and drone remote ID prefixes) are carved back out, and space whose reachability the registries leave unasserted (Teredo and 6to4) is left to the data. A row entirely inside subtracted space is skipped and counted in `ingest_runs.recordsSkipped`, a row that crosses a boundary keeps only its global part, and a row that spans a block is stored as the global pieces on either side. The build log reports both counts. The declared blocks and exceptions live in `src/ip/scope.ts`; a database created before the `recordsSkipped` column existed gains it when opened.

## Data Model

### GeoIP Range (IPv4)

| Column | Type | Description |
|--------|------|-------------|
| `id` | INTEGER | Auto-increment primary key |
| `start` | INTEGER | Range start as uint32 (e.g. `16777216` = `1.0.0.0`) |
| `end` | INTEGER | Range end as uint32 |
| `country` | TEXT | ISO 3166-1 alpha-2 (e.g. `AU`), or empty when the source has none (a blank field or the `ZZ` marker) |
| `region` | TEXT | Region/state name |
| `city` | TEXT | City name |
| `postalCode` | TEXT | Postal code |
| `lat` | REAL | Latitude in decimal degrees; `0` together with `lng` `0` means the location is unknown |
| `lng` | REAL | Longitude in decimal degrees |
| `timezone` | TEXT | IANA timezone (e.g. `Australia/Brisbane`) |
| `geonameId` | INTEGER | GeoNames place ID |
| `cityAliases` | TEXT | JSON array of alternate city names |
| `asn`, `asnOrg`, `asnCountry` | INTEGER, TEXT, TEXT | Containing network's ASN metadata; `asnCountry` is the registration country as alpha-2 (empty when IPtoASN prints `None`), not physical location |
| `networkType`, `locationConfidence` | TEXT | Reserved; currently empty |
| `runId` | TEXT | References `ingest_runs.id` |
| `updatedAt` | INTEGER | Unix epoch seconds |

### GeoIP Range (IPv6)

Same columns, but `start`/`end` are replaced by `startBin`/`endBin` (16-byte big-endian BLOBs), enabling lexicographic range queries.

### SQLite Tables

| Table | Purpose |
|---|---|
| `geonames_places` | GeoNames populated places (indexed by `geonameId` and by `countryCode` with `nameKey` or `asciiNameKey`) |
| `geonames_admin1` | Every name a GeoNames first-order administrative division is known by, mapped to its `admin1Code` (primary key `countryCode`, `nameKey`, `admin1Code`) |
| `geonames_place_alternates` | The alternate names of each GeoNames populated place, with the keys of `geonames_places` (primary key `geonameId`, `nameKey`; indexed by `nameKey`). A second import of a place replaces its rows |
| `geoip_v4_ranges` | Canonical IPv4 ranges (indexed by `start`/`end`) |
| `geoip_v6_ranges` | Canonical IPv6 ranges (indexed by `startBin`/`endBin`) |
| `geonames_alternate_names` | GeoNames alternate names (indexed by `geonameId`) |
| `geonames_postal_codes` | GeoNames postal codes (indexed by `countryCode`, `lat`, `lng`) |
| `ingest_runs` | Audit log of every stage run in this candidate; `recordsSkipped` counts DB-IP rows dropped for lying in special-purpose address space and GeoNames divisions dropped for lacking a country or code |
| `release_metadata` | `releaseId` and `createdAt` of the promoted candidate |
| `source_snapshots` | URL, retrieval time, byte size, and SHA-256 of every input file the candidate was built from |

## Generating the Database

### Prerequisites

- Node.js 24 (see `.nvmrc`)
- pnpm

### Build a Release Candidate

```sh
# 1. Install dependencies
pnpm install

# 2. Build every stage into a fresh candidate and promote it to data/geoip-<release-id>.db
pnpm build:candidate
```

`pnpm build:db` is an alias. Source downloads are cached in the data directory by month; the candidate database itself is never reused. To rebuild from exactly the same inputs, pass a previous release's sidecar as the pin and, for DB-IP, the URL of that edition:

```sh
pnpm build:candidate --release-id 2026-09-14.2 --pin data/geoip-2026-09-14.sources.json \
  --dbip-url https://download.db-ip.com/free/dbip-city-lite-2026-09.csv.gz
```

No command publishes this candidate. The [release publisher](../../docs/RELEASE_PUBLICATION.md) publishes releases. Public artifacts do not include the time zones from `geo-tz`. They use the time zone of the matched GeoNames place. See the [source policy](../../docs/SOURCE_POLICY.md).

**`pnpm build:candidate`**
- `--release-id <id>` — Release identifier for the whole run (default: today's UTC date, `YYYY-MM-DD`); letters, digits, `.`, `_`, and `-` only, and it must not already exist
- `--data-dir <dir>` — Directory for cached downloads and promoted releases (default: `data/`)
- `--output <path>` — Promote to an explicit path instead of `<data-dir>/geoip-<release-id>.db`
- `--geonames-file <path>` / `--geonames-url <url>` — Local GeoNames `.zip` or `.txt`, or an alternate download URL
- `--postal-file <path>` / `--postal-url <url>` — Local GeoNames postal `.zip` or `.txt`, or an alternate download URL
- `--dbip-file <path>` / `--dbip-url <url>` — Local DB-IP CSV (optionally gzipped), or an alternate download URL
- `--iptoasn-file <path>` (repeatable) / `--iptoasn-v4 <url>` / `--iptoasn-v6 <url>` — Local decompressed IPtoASN TSVs, or alternate archive URLs
- `--pin <path>` — JSON listing the `id`, `sha256`, and `bytes` every source must have (a previous `geoip-<release-id>.sources.json` works); any difference fails the run before a stage runs
- `--force` — Re-download cached sources even if they already exist in the data directory, and re-extract their archives
- `--batch-size <n>` — Batch size for bulk writes (default: 5000)
- `--chunk-size <n>` — GeoNames rows per chunk (default: 100000)

### Individual Stages

`pnpm ingest:geonames`, `pnpm ingest:postal`, and `pnpm build:canonical` run one stage each against the database named by `--db` (default: `data/geoip-YYYY-MM-DD.db`). They are development tools: they append to whatever database they are pointed at and provide none of the candidate isolation above, so use `build:candidate` for anything that may be published.

## Querying

### IPv4 Lookup

```ts
import Database from "better-sqlite3";
import { toUint32 } from "./src/ip/ipv4.js";

const db = new Database("data/geoip-2026-02-08.db");

const ip = toUint32("8.8.8.8"); // 134744072

const row = db.prepare(
  'SELECT * FROM geoip_v4_ranges WHERE start <= ? AND "end" >= ?'
).get(ip, ip) as { country: string; region: string; city: string;
  lat: number; lng: number; timezone: string; geonameId: number } | undefined;

if (row) {
  console.log(row);
  // { country: "US", region: "California", city: "Mountain View",
  //   lat: 37.386, lng: -122.0838, timezone: "America/Los_Angeles",
  //   geonameId: 5375480, ... }
}
```

### IPv6 Lookup

```ts
import Database from "better-sqlite3";
import { to16ByteBEBuffer } from "./src/ip/ipv6.js";

const db = new Database("data/geoip-2026-02-08.db");

const ip = to16ByteBEBuffer("2001:4860::");

const row = db.prepare(
  "SELECT * FROM geoip_v6_ranges WHERE startBin <= ? AND endBin >= ?"
).get(ip, ip) as { country: string; region: string; city: string;
  lat: number; lng: number; timezone: string; geonameId: number } | undefined;

if (row) {
  console.log(row);
}
```

## Data Sources

| Source | License | URL |
|---|---|---|
| DB-IP City Lite | CC BY 4.0 | https://db-ip.com/db/lite.php |
| GeoNames | CC BY 4.0 | https://www.geonames.org/ |
| IPtoASN | PDDL 1.0 | https://iptoasn.com/ |

Each source requires attribution, and some derived fields are restricted; see the [source policy](../../docs/SOURCE_POLICY.md) before publishing a candidate.

## Development

```sh
# Run lint + tests + coverage (all must pass at 100%)
pnpm test
```
