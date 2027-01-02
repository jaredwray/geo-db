# Independent benchmark and quality reports

This is E1 of the database build plan. It evaluates a pinned canonical SQLite database against frozen, reviewed observations and writes aggregate JSON and standalone HTML suitable for geo-db.org. It also evaluates an optional previous SQLite release on the **same selected observations**. It does not publish files or produce a complete release authorization. The [E2 release validator](./RELEASE_VALIDATION.md) combines these results with source freshness/eligibility, full artifact verification, release-wide change statistics, and the existing version-2 publication report.

The repository has no real-world benchmark, because the records are private. The calibrated accuracy floors are in the [release policy](../packages/geoip-db/config/release-validation-policy-v3.json). The checked-in [empty benchmark](../packages/geoip-db/config/benchmark-unseeded-v1.json) and [draft policy](../packages/geoip-db/config/quality-policy-v1.draft.json) intentionally produce an **incomplete** result. The draft sample counts, age, uncertainty, and network cap are starting configuration for review, not measured or approved quality targets. Its accuracy/regression thresholds remain unset. Synthetic fixtures and agreement with build-input providers cannot establish independent accuracy.

The [location accuracy plan](./ACCURACY_VALIDATION_PLAN.md) gives the steps to add a real benchmark.

## Release without an accuracy measurement

The policy field `accuracyStatus` has two values:

| Value | Meaning |
| --- | --- |
| `measured` | The benchmark must have observations. An approved policy needs calibration evidence and accuracy floors. |
| `not-measured` | The benchmark must have no observations. The policy cannot have accuracy floors. |

A policy with `not-measured` still needs the approval of the owner. The report then has a required check, `accuracy-not-measured`, and no required segments.
The version-2 release report also contains `accuracyStatus`. The site and the public report show the label "Accuracy not measured" from this field.
The evaluator rejects a `not-measured` policy if the benchmark has observations. Thus a release cannot hide a result.

## Freeze and review evidence

The schemas are exported from `@geo-db/contracts`: `benchmarkObservationSchema`, `benchmarkSchema`, and `qualityPolicySchema`. Benchmark files are private. Maintain the records in a private review system or versioned files; MongoDB can hold the working records, but the evaluator consumes an immutable JSON snapshot and requires no live database connection.

1. Obtain independently verified endpoint observations with permission for aggregate reporting. Record the IP, observation/expiry times, origin ASN and network type, expected country, any supported region/city/coordinates, coordinate uncertainty, and a digest of the retained evidence. An ASN's registration country or headquarters is not endpoint-location evidence. Provider comparisons and synthetic inputs are explicitly tagged and excluded from independent scoring.
2. Have the designated reviewer check independence, location interpretation, evidence permission, freshness, uncertainty, and whether the observation influenced the build. Record the reviewer identity, decision, and review time. Approval fields in a JSON file are audit declarations, not authentication; only the trusted review operator may produce an approved snapshot. No public observation collection or reviewer service is introduced here.
3. Mark build-improvement observations with `split: "build"`. The evaluator excludes their entire ASN from evaluation, including the other address family. It also excludes observations before the policy's holdout date. Record **all** networks used for improvement; the evaluator cannot discover undisclosed training evidence. Holding out an entire ASN is deliberately stricter than holding out one prefix. Do not duplicate the same IP under different spellings or times in a snapshot; canonical duplicates are rejected. Choose the retained evidence before inspecting candidate predictions.
4. Freeze a versioned snapshot with a public selection-method description and limitations. `selectionMethod` and `limitations` are public metadata: keep private identities, addresses, coordinates, evidence links, and review details out of these strings. Preserve the exact bytes and SHA-256. Snapshot time must follow its observations and reviews.
5. Calibrate policy floors and regression limits against independent baseline evidence. Approving a policy requires a reviewer/time, calibration-evidence digest, and explicit lookup/country floors for every required segment. Require overall, IPv4, and IPv6 segments; add country and network-type requirements appropriate to the intended claims. Increment the policy version when changing its meaning and freeze its bytes/digest. Neither the evaluator nor AI approves the policy automatically.

An observation with anycast, VPN, or unknown network type is reported as excluded because this evaluator does not establish a unique endpoint interpretation for those cases. Non-global addresses are also excluded. Residential, mobile, hosting, and institutional results remain separate. Representativeness and endpoint-versus-egress interpretation still need review; none of these categories is a guarantee of accurate labels.

## Import RIPE Atlas records

The weekly build can [import a benchmark](./RELEASE_EXECUTION.md#weekly-benchmark-import) without these commands. Use them for an analysis or a calibration.

Three commands make a benchmark from RIPE Atlas. The [location accuracy plan](./ACCURACY_VALIDATION_PLAN.md#filters) gives the filters and the reasons.
The output files contain IP addresses and locations. Keep them private. Do not put them in the repository or in the public bucket.

1. Import the records. The output directory must not exist.

   ```sh
   pnpm --filter @geo-db/geoip-db quality:import-atlas /private/import.json
   ```

   ```json
   { "version": "atlas-2027-01", "outputDirectory": "/private/atlas-2027-01" }
   ```

   | File | Content |
   | --- | --- |
   | `benchmark.json` | The observations. Each one is `pending` and `restricted`, thus the evaluator does not score it. |
   | `summary.json` | The number of records for each filter, network type, and country. It also has the pin of `benchmark.json`. |
   | `misplaced.json` | The addresses and false locations of the probes that cannot be at their stated location. |
   | `sources/` | The files from RIPE Atlas. Each file has a `.url` file with its address. |

2. Test the independence of a release. The result has only counts.

   ```sh
   pnpm --filter @geo-db/geoip-db quality:test-independence /private/independence.json
   ```

   ```json
   {
     "database": { "path": "/private/current.sqlite", "sha256": "<sha256>", "bytes": 123456 },
     "misplaced": { "path": "/private/atlas-2027-01/misplaced.json", "sha256": "<sha256>", "bytes": 1234 },
     "outputPath": "/private/independence-result.json"
   }
   ```

3. Read the summary. Then the owner approves the exact file.

   ```sh
   pnpm --filter @geo-db/geoip-db quality:approve-benchmark /private/approval.json
   ```

   ```json
   {
     "benchmark": { "path": "/private/atlas-2027-01/benchmark.json", "sha256": "<sha256>", "bytes": 1234 },
     "reviewerId": "<reviewer>",
     "reviewedAt": "2027-01-05T12:00:00Z",
     "outputPath": "/private/atlas-2027-01-approved.json"
   }
   ```

   The command changes each observation to `approved` and `aggregate-report`. It does not identify the reviewer. Only the owner can start it.

An observation is valid for 45 days after the measurement.
`config/root-sites-v1.json` has the locations of the DNS root sites. If a code is not in this file, the importer ignores the answer.

## Compare Geo DB with other free databases

The weekly build makes the results for the page `/docs/compare/` of the website. See its [`compare` job](./RELEASE_EXECUTION.md#comparison-with-other-databases).

Use this command to compare the current release by hand, and to read the independence test:

```sh
pnpm --filter @geo-db/geoip-db quality:compare /private/compare.json
```

```json
{
  "outputDirectory": "/private/compare-2027-01",
  "geolite2": "/private/GeoLite2-City.mmdb",
  "ip2location": "/private/IP2LOCATION-LITE-DB11.IPV6.BIN"
}
```

The command does these steps:

1. It downloads the current Geo DB release and the two ipapi.is files.
2. It imports a new RIPE Atlas benchmark. It applies the import rules of the weekly build.
3. It scores each database with the approved policy. All databases get the same addresses.
4. It writes `comparison.json` and `independence.json`.

`geolite2` and `ip2location` are optional. These providers need an account, thus you must download their files:

| Option | Database | License |
| --- | --- | --- |
| `geolite2` | [GeoLite2 City](https://dev.maxmind.com/geoip/geolite2-free-geolocation-data), MMDB format | GeoLite EULA |
| `ip2location` | [IP2Location LITE DB11](https://lite.ip2location.com), BIN format, IPv6 file | CC BY-SA 4.0 |

The results do not contain a database that has no file.

Obey these rules:

- Do not commit the output directory. It has private addresses. Only `comparison.json` is public.
- Delete the GeoLite2 file within 30 days after MaxMind releases a new version. The license requires this.
- Use only the DB11 file of IP2Location LITE. Other LITE databases have a different license.
- Do not use data from these databases in Geo DB.
- Read `independence.json` before you publish. A high count shows that a provider possibly copies the probe locations.

The website uses `packages/geo-db-site/results/comparison.json` only if the recent releases have no comparison.
To replace that file, copy `comparison.json` to it. Then open a pull request.
Publish all the results, also if Geo DB is not the best.

## Run an offline assessment

```sh
pnpm --filter @geo-db/geoip-db quality:report /private/quality-configuration.json
```

The configuration contains trusted operator paths and explicit pins:

```json
{
  "releaseId": "2026-09-20.123456789.1",
  "assessedAt": "2026-09-20T12:00:00Z",
  "candidate": { "path": "/private/current.sqlite", "sha256": "<sha256>", "bytes": 123456 },
  "benchmark": { "path": "/private/benchmark.json", "sha256": "<sha256>", "bytes": 12345 },
  "policy": { "path": "/private/policy.json", "sha256": "<sha256>", "bytes": 1234 },
  "baseline": { "path": "/private/previous.sqlite", "sha256": "<sha256>", "bytes": 123456 },
  "outputDirectory": "/private/reports/release-assessment-1"
}
```

Use `baseline: null` if no prior release exists. A policy requiring a baseline then remains incomplete. A reviewed initial-baseline policy may set `requireBaseline: false`; missing comparisons stay explicitly marked, and supplied baselines still receive configured regression checks. A baseline must identify a different release. The release integration must choose the actual prior published release; this standalone command does not discover or authenticate publication history.

Keep `assessedAt` fixed to reproduce a report, or advance it for a new freshness assessment. The output directory must not exist. Before invoking the command, the operator must provision a private output parent under trusted ancestors so untrusted users cannot replace the job's directory entries. This is a deployment prerequisite: the CLI creates the output directory with mode `0700` and uses exclusive file creation, but does not verify parent ownership, ACLs, or symlink ancestry. Writability alone is insufficient to establish that trust. Only trusted operators may supply the configuration and filesystem paths; this command has no HTTP entry point.

The command copies inputs into a separate private temporary workspace, verifies every size/hash, checks standalone SQLite schema/integrity and release identity, and uses those same copies throughout. Modifying caller files after the snapshot cannot change the evaluation. Temporary copies are removed before public output is written. If cleanup fails, the command fails and leaves any remaining workspace private for operator cleanup.

`quality.html` uses no scripts or external assets. `quality.json` is written last as the completion record. Success, failed quality gates, and incomplete evidence all produce both files. Malformed/corrupt inputs, reader errors, and cleanup failures produce a generic public error report with private diagnostic output; they never become ordinary missing lookups. Invalid command/configuration arguments and unwritable destinations can prevent report creation and exit nonzero. Exit 0 requires a passing benchmark result; all other outcomes exit 1.

## Scoring and report interpretation

- Missing locations remain in lookup and eligible field denominators. A found record with empty fields is distinct from a missing record, but cannot count as a correct country/city prediction. ASN lookup is independent of location coverage. Country correctness uses physical-location country, never ASN registration country.
- Region/city labels use strict Unicode NFKC, whitespace, and case normalization. Aliases, same-metro judgments, provider agreement, or AI reviews cannot add matches. Unsupported labels are null, reported with zero eligibility, and cannot support a required quality floor.
- Coordinate checks use great-circle distance. A 25/50/100 km success requires `distance + evidence uncertainty <= threshold`. Real zero coordinates remain valid. Distance median/p90/p95 use only paired coordinates; the report shows pair counts and separate eligible/found denominators so missing predictions do not improve apparent coverage.
- Samples are ranked deterministically by benchmark digest and observation ID, then capped per ASN before predictions are read. Reports separate overall, both address families, observed countries, and network types. Missing required segments or insufficient labels/networks are incomplete. Additional descriptive segments have no approved quality verdict.
- Rate intervals use a deterministic 95% percentile bootstrap that resamples entire ASN clusters, preserving within-ASN dependence. The benchmark/policy hashes and segment/metric identify the seed. Fewer than two eligible ASNs yields no interval. These intervals do not fix selection bias, dependence across ASNs, or weak labels; even a narrow interval is not a population-wide accuracy claim. Minimum sample/network gates and policy floors remain separate from the interval display.
- If every eligible observation succeeds or every observation fails, the empirical bootstrap interval collapses to that observed rate. It does not bound unseen errors or establish certainty. Interpret it with the sample/network counts, selection limitations, and separately reviewed quality policy.
- Absolute floors use raw correct/eligible proportions. Regression limits use decreases in those proportions on the identical selected cohort and frozen baseline. No missing candidate prediction is removed from that cohort. Unapproved, dependent, restricted, stale, future, or overly uncertain evidence also makes the assessment incomplete; it cannot silently disappear from an otherwise passing benchmark.

Public output includes digests, declared public selection metadata, counts, exclusions by reason, checks, aggregate distances, and segmented rates/intervals. It excludes individual IPs, raw labels/coordinates, evidence digests/links, observation IDs, reviewer identities, and local paths. Only observations permitted for aggregate reporting can contribute. Private failures are never interpolated into public HTML. Publication still requires the complete release gates in E2 and the publisher in F.

Ordinary tests use synthetic evidence and databases. The quality fixtures under `packages/contracts/fixtures/` are explicitly synthetic, including every review identity, evidence digest, network assignment, and threshold; they are not a production benchmark or a real accuracy claim.

The [September 20 full-source command check](./QUALITY_BENCHMARK_RUN_2026-09-20.json) opened and verified the 1,834,618,880-byte SQLite candidate from increment D, cleaned up the private copies, and generated both reports. With the checked-in empty benchmark, draft policy, and no baseline, it correctly reported incomplete and exited 1. This verifies the command against a full-size database; scoring correctness and failure paths are covered separately with synthetic tests. It makes no real-world accuracy or populated-benchmark performance claim.
