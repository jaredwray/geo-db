# Complete local release validation

E2 of the database build plan adds `pnpm --filter @geo-db/geoip-db release:validate CONFIG.json`. It verifies the actual sealed SQLite, City MMDB, ASN MMDB, and gzip files, evaluates the independent benchmark, and writes the existing version-2 publication report plus detailed public evidence. It performs no uploads or pointer updates. R2 publication/discovery and weekly execution remain increments F and G.

## Frozen inputs

Every pin is `{ "path": "/private/file", "sha256": "<64 lowercase hexadecimal characters>", "bytes": 123 }`. JSON inputs are limited to 128 MiB each. The CLI configuration has these fields:

| Field | Meaning |
|---|---|
| `assessedAt` | UTC assessment timestamp; advancing it can change freshness outcomes. |
| `request` | Pin for a version-2 release request. The MMDB build epoch is the original request timestamp, floored to seconds. |
| `configuration` | Pin for `releaseValidationConfigurationSchema`: schema version `1`, `sourceDefinitionSha256`, `benchmarkSha256`, `validationPolicySha256`, and `exporterSha256`. Its exact file hash must equal `request.build.configSha256`. |
| `archive` | Pin for the sealed source archive from fresh intake. Its normalized `sourceArchiveSchema` JSON hash must equal the canonical database's `sourceSetSha256`. The raw file digest is recorded separately. |
| `policy` | Pin for `releaseValidationPolicySchema`, containing the benchmark policy, freshness requirements, calibrated release-change limits, and resource budgets. |
| `benchmark` | Pin for the private independent observation snapshot described in the [benchmark guide](./QUALITY_BENCHMARK.md). |
| `candidate` | Pin for the compact standalone public SQLite schema-3 candidate. |
| `artifacts` | Object with `cityMmdb`, `asnMmdb`, and `sqliteGzip` file pins. |
| `sourceFiles` | Map from the five original source IDs to private compressed archive paths. The validator streams their bytes against the sealed archive's hashes and sizes. |
| `buildMetrics` | Pin for trusted observer measurements, or `null` for an incomplete assessment. |
| `baseline` | `null`, or an object with `manifest`, `report`, `details`, and uncompressed `candidate` pins for an older published release. |
| `outputDirectory` | New private directory for this assessment; must not already exist. |

The request, configuration, archive metadata, policy, benchmark, candidate, artifacts, measurements, and baseline files are copied into a private workspace and verified before use. Changing the caller's files afterward cannot change the assessment. Source archive bodies are streamed once for verification and are not consumed afterward. Paths and configuration are trusted operator inputs, not public request parameters. Provision a private output parent under trusted ancestors; directory creation and exclusive writes do not authenticate parent ownership or ACLs.

The command snapshots the actual Go verifier executable and checks its version/modules and full-file digest against the frozen configuration. Requests must name SQLite schema `3`, MMDB schema `1`, and exporter `1`. Executor admission in G must enforce the request's actual commit, image, lockfile, and configuration; declarative request fields are not runtime attestation.

## Required checks

- **Sources:** exactly the implemented DB-IP, GeoNames places, GeoNames postal, and two IPtoASN definitions, formats, public permissions, notices, and URLs; complete matching compressed bytes; no future checks or modification times; recent upstream checks; bounded intake and ASN check skew. Normal builds require retrieval under the current request. Replays retain the original release/archive identity and timestamps and can fail current freshness requirements.
- **DB-IP edition:** the current UTC month, or the immediately previous month only when explicitly enabled inside the policy's month-boundary grace. The checked-in policy uses 24-hour checks/intake/skew and a 72-hour grace, with previous-edition reuse enabled. A build that starts on the first UTC day of a month selects the previous edition, because DB-IP adds the new file during that day. The release report shows the edition.
- **Canonical SQLite:** exact schema/metadata allowlists; no extra tables, columns, views or triggers; no free-list pages, WAL mode or trailing bytes; integrity checks; a streaming scan of every row for range widths/order/nonoverlap, supported country/territory codes, matching English country names, coordinates, cleared provenance, postal codes without coordinates, time zones without a matched place or an IANA name, and global-address scope. Real zero coordinates remain populated. Both families must have location and ASN coverage. Stored counts and source identities must match independently calculated values.
- **Exports:** complete decoded interval/value parity against SQLite with both existing MMDB readers, original range-boundary/gap/seeded-interior probes, and frozen metadata. Gzip must round-trip to the candidate's exact size/hash and match canonical recompression; extra gzip headers or members cannot hide additional payloads. The verifier checks these files directly and does not accept `export.json` as proof of success.
- **Independent quality:** E1 evaluates candidate and baseline on the identical selected observations using the nested reviewed policy. Missing predictions stay in denominators. The nested policy's canonical JSON digest is reported inside the detailed benchmark result; the version-2 release report binds the entire outer policy's exact file digest.
- **Release changes:** row/address coverage loss, unknown-field increases by both row and address count, coalesced range churn, artifact growth, build duration, peak process RSS, and peak scratch. Limits use integer basis points. IPv6 counts are decimal strings and comparisons use integer arithmetic, including single-address changes above JavaScript's safe-integer range. Churn counts added/removed/changed/unchanged coalesced intervals; it is not an estimate of affected people or traffic.

An approved release policy requires an approved benchmark policy, calibration evidence, all release-change limits, and absolute resource budgets. The checked-in [policy](../packages/geoip-db/config/release-validation-policy-v3.json) has limits from the [calibration file](../packages/geoip-db/config/release-calibration-v1.json). `calibrationSha256` is the hash of that file. The owner approved the policy on December 31, 2026. A change to the policy needs a new approval. It uses `accuracyStatus: "measured"`. The [accuracy calibration](../packages/geoip-db/config/accuracy-calibration-v1.json) supports its accuracy limits; see the [benchmark guide](./QUALITY_BENCHMARK.md). Unsupported or unreviewed evidence cannot become passing merely because the files open successfully.

### Limits of the checked-in policy

The largest measured change is between the DB-IP editions of November and December 2026, or between the ASN files of September and December 2026.

| Limit | Largest measured value | Limit value |
| --- | --- | --- |
| Row decrease | 6.1% (IPv6 locations) | 15% |
| Address decrease | 1.2% (IPv6 ASN) | 10% |
| Increase of unknown fields | 0.8 percentage points | 5 percentage points |
| Range churn | 56.6% (IPv6 locations) | 75% |
| Growth of a file | 16.2% (SQLite gzip, the change to schema 3) | 20% |
| Growth of the build time | Not measured | 100% |
| Growth of memory and scratch | Not measured | 50% |
| Build time, without validation | 37 minutes | 2 hours |
| Peak memory | 2.96 GiB | 4 GiB |
| Peak scratch | 6.75 GiB | 9 GiB |

The change limits apply when a previous release exists. The first release uses only the last three limits.

### The first release with schema 3

The previous release can have SQLite schema 2, in which `postalCode` and `timezone` are always NULL. The validator then compares only the fields that both releases have. Thus the range churn does not count the two new fields. All other limits apply without a change. When the two releases have schema 3, the range churn includes the two fields.

## Previous release and measurements

The baseline must be an older version-2 published manifest/report bundle. The report's bytes must match the manifest reference; the canonical SQLite digest must match the manifest; the details digest must match a required passing `details-sha256` check. Detail identities, artifact metadata, and measurement identities must agree with that bundle. The validator rescans the previous SQLite and recalculates its benchmark scores; it does not reuse old aggregate accuracy or coverage counters as ground truth.

F must supply the actual prior published release selected from uncached discovery and reject a promotion if that baseline no longer matches the publication context. This offline command verifies the supplied older bundle but cannot prove it is the current remote `latest`. For an initial release, an explicitly reviewed benchmark policy may set `requireBaseline: false`; missing comparisons remain visible as optional/incomplete. A supplied invalid baseline always fails.

Build measurements use `releaseBuildMetricsSchema`: schema version `1`, `releaseId`, `requestSha256`, `candidateSha256`, all three `artifactDigests`, `completedAt`, total build `durationMs`, `peakRssBytes`, and `peakScratchBytes`. All measurements are positive integers. They must be collected by the trusted build observer and pinned with the run; the validator checks their identities and timestamps, not the truth of self-reported historical measurements. They cover the build through export, excluding this assessment and future R2 operations. Validation stage durations are recorded separately. Production executor profiling and whole-job headroom checks remain required in G; a missing measurement is incomplete, not zero resource consumption.

## Output and publication boundary

Completed assessments write:

- `validation.json`: the existing version-2 report with exact request, source-set, candidate, artifact, benchmark, and policy identities; written last as the completion record.
- `validation-details.json`: complete segmented quality evidence, current/baseline statistics, range churn, measurements, baseline/input hashes, verifier digest, parity counters and stage timings. Its exact bytes are bound by the report's required `details-sha256` check. This avoids changing the version-2 contract's shape.
- `validation.html`: standalone report with all release checks and the benchmark report, with no external assets or scripts.
- `sources.json` and `notices.txt`: public source metadata and notices, with their hashes/sizes in the bound details. Ineligible source declarations are not copied into public output.

Reports contain aggregate benchmark results only; individual IPs, labels, coordinates, review identities, evidence links, and local paths stay private. Declared public selection/limitation text still requires the E1 review process. Raw exceptions go to private diagnostics and never become public check reasons. Invalid configuration, unreadable/mismatched input pins, and malformed identity documents produce a generic `release-validation-error` envelope where a V2 report cannot truthfully be assembled. Failed operational checks after identity parsing produce a failed V2 report with incomplete dependent checks. Failed cleanup blocks success. Write failures can prevent the completion record; publishers must require a complete, parsed passing report and every referenced file.

Exit 0 means all required local checks passed. Failure and incomplete outcomes exit 1. Timing fields vary between assessments; fixed inputs reproduce deterministic scoring, not wall-clock measurements.

The future publisher must verify the detailed evidence against `details-sha256`, verify the public source/notice hashes and all data artifact bytes, upload/read back each artifact, validate the manifest/report bundle, and then perform conditional publication. A convenient immutable key for the small details object is `releases/<release-id>/validation-details.<sha256>.json`, created conditionally; this is a convention for F to enforce, not an upload performed here. Neither a passing local report nor a declared published-manifest shape establishes publication authority by itself.

## Development validation

The September 20 [profile](./RELEASE_VALIDATION_PROFILE_2026-09-20.json) records a replay of the retained September 19 sources and a complete scan of all 7,748,977 location / 580,102 ASN ranges. The replay took 17m 49s, the scan took 3m 53s, and the compact SQLite is 1,834,610,688 bytes with SHA-256 `53a657ef6a962e63355cba44bd5316a0a973ada452c6a98b69192537f4fc02c3`. Node maximum RSS across these two stages was 1,035,292,672 bytes; this is a development process measurement, not production executor headroom or a complete job resource budget.

The first scan rejected 867 ASN ranges containing `AP`/`EU` regional allocation markers. The [public builder](./PUBLIC_SQLITE.md) now records these countries as NULL while preserving ranges, ASN numbers, organizations, and source IDs. Every rebuilt ASN row was compared with the original candidate: 807 IPv4 and 60 IPv6 registration-country fields changed, with no other ASN changes. The validator continues to reject unnormalized older candidates.

Root `pnpm test` passes all 1,652 Vitest tests, lint/type checks, 100% coverage in all four categories, and 100% Go statement coverage. Tests exercise actual MMDB/gzip files, both readers, prior published-bundle bindings, exact IPv6 comparisons, tampering, stale inputs, incomplete policies, and failure/cleanup paths. An actual package CLI invocation also passed against synthetic fixtures; its report/file hashes are in the profile.

The full-size measurements cover SQLite replay and scanning. New full-size MMDB/gzip exports, populated independent-benchmark scoring, the entire production E2 invocation, remote baseline discovery, and publication remain staging work. The previous D export profile describes its older candidate. Neither those historical results nor the synthetic CLI pass establishes a passing production release or independent accuracy.

The review follow-up makes `AP` an explicit excluded marker and shares supported/unsupported English-name lookups between country validation and the builder. Only uppercase alpha-2 codes enter the cache, bounding it to 676 entries. A read-only rescan of the same hash verified identical statistics for all 8,329,079 ranges with 250 ICU lookups; the profile retains the original timings and adds this scan separately. Its 221.2s duration on a shared host is not a controlled speedup benchmark.
