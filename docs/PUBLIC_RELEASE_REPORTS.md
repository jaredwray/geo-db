Public release reports — September 22, 2026

`pnpm --filter @geo-db/geoip-db release:report CONFIG.json` generates a static release archive, a download/report page for each pinned release, and aggregate JSON for geo-db.org. It reads only public HTTPS metadata and needs no R2 credentials, benchmark observations, database files, Mongo connection, or model service.

This is the H1 reporting increment. The Docula website shell, live latest-release discovery, hosting and deployment are a later increment. The generated index is deliberately a curated snapshot of explicit release pins. “Featured” means the release selected in the configuration, not a claim that it is currently `latest.json`. No production release or accuracy result is invented when the archive is empty.

Configuration

Create a private output parent under trusted ancestors, then supply this JSON. `outputDirectory` is that existing parent; the command creates a new immutable snapshot beneath it. Local configuration paths and the output parent are trusted operator inputs, not public request parameters.

```json
{
  "origin": "https://downloads.example.invalid/",
  "releases": [],
  "featuredReleaseId": null,
  "outputDirectory": "/trusted/report-output"
}
```

The empty configuration is valid and builds without network requests. To add a release, put `{ "releaseId": "2026-09-20.123456789.1", "manifestSha256": "<64 lowercase hexadecimal characters>" }` in `releases`. Obtain the exact manifest digest from the trusted publisher result or approved discovery record. Up to 100 explicitly pinned releases can be included in one snapshot; each ID may appear only once. `featuredReleaseId`, when set, must identify one of those pins. The HTTPS base URL must end in `/`, with no credentials, query, or fragment. Prefixes and approved mirrors are supported.

```sh
mkdir -m 700 /trusted/report-output
pnpm --filter @geo-db/geoip-db release:report /trusted/report-config.json
```

The command prints JSON containing `path`, `snapshotSha256`, and `releases`, and exits nonzero if verification or installation fails. Example output layout:

```text
reports.<snapshot-sha256>/
  index.html
  index.json
  report.css
  snapshot.json
  releases/<release-id>.<manifest-sha256>/
    index.html
    report.json
```

`path` is an atomic local symlink to the completed snapshot. A competing generator or existing destination is never replaced, including a dangling symlink. An identical repeated build returns `EEXIST`; the existing verified snapshot stays usable. A different set of pins or different rendered bytes creates a different snapshot digest. Temporary metadata is removed before installation; a failed build removes its staging directory and leaves every prior snapshot untouched. The command does not change a served site's current pointer, upload assets, or delete old snapshots. Resolve/copy only the returned snapshot when preparing deployment, not its parent directory. Local files remain private until the operator prepares hosting permissions or uploads the selected public assets.

Cleanup failures also fail the command. If verification and cleanup both fail, the reported `AggregateError` retains the original error and the cleanup error, including nested failures when both metadata and staging cleanup fail. A cleanup failure may leave private scratch for operator inspection, but does not install a new snapshot or remove a prior snapshot.

Verification and public content

The generator reuses F1/F2's `readReleaseBundle` checks: manifest pin and release identity, supported formats, a complete passing report, required checks, detailed-evidence digest, source/notices bytes, build measurements and cross-document bindings. Every requested metadata object is bounded at 5 MiB, fetched from the configured origin with redirect refusal, and checked against its expected SHA-256 and size where recorded. A missing, corrupt, incomplete or incompatible configured release aborts the whole new snapshot. A prior snapshot remains available; a failed request is never silently relabelled as a complete archive.

An additional aggregate allowlist checks quality-report counters/rates, confidence intervals, selection totals and verdict consistency. The overall quality sample and country/region/city counters must agree with the release report; candidate, benchmark, release identity and assessment time must also match. Presentation fields are explicitly selected from the verified details. Unknown nested observation fields are rejected, and unrelated top-level diagnostic fields are omitted. Rendering escapes public text. Approved source notices and methodological prose are still a publisher responsibility; schema checks cannot determine whether arbitrary prose contains private information.

Selected observations plus all exclusions must equal the supplied count. Segment scopes are unique, each segment has baseline statistics exactly when a baseline digest is present, and paired-coordinate counts cannot exceed segment samples. Confidence intervals are present exactly when the metric covers at least two networks. Unknown-field row and address counts cannot exceed their table totals; decimal address comparisons preserve integers beyond JavaScript's safe number range. These checks apply to current and baseline statistics where supplied.

Each release page includes:

- City MMDB, ASN MMDB and compressed SQLite links, exact byte sizes and SHA-256 hashes.
- Required and optional release checks, per-family range/address totals, unknown-field counts and baseline changes.
- Benchmark selection, exclusions, denominators, per-family/country/network results, missing predictions, confidence intervals, distance percentiles and baseline comparisons on the same sample.
- Source editions, retrieval/check times, source hashes, license links, attribution and transformations.
- Build commit/image/lockfile/configuration pins and measured build resources.

Download URLs are constructed from the configured HTTPS origin and validated release object keys. Arbitrary artifact URLs in the manifest do not choose where a download link points. Source and license URLs remain the publisher-approved HTTPS attribution links.

The generator verifies **metadata**, not the database downloads themselves, and does not rerun the private benchmark. Users must check downloaded bytes against the advertised hashes; `release:fetch` performs complete database download, decompression and reader checks. Passing synthetic tests establish reporting behavior, not real-world accuracy. The reports state that benchmark results describe the selected sample and that IP geolocation is an estimate.

`index.json` has schema version `1`, kind `public-release-report-index`, `discovery: "explicit-pins"`, the optional featured ID, and entries containing each manifest pin, relative report path, request/assessment timestamps and verdict. `report.json` contains the verified manifest/report, the manifest pin, selected aggregate details and build metrics. It is a presentation document, not a byte-identical copy of the remote manifest. `snapshot.json` lists every other generated file with its SHA-256 and byte count; the SHA-256 of its exact bytes identifies the local snapshot. These assets can feed the planned Docula shell without importing private evidence.

Release pages use semantic tables, a skip link, keyboard focus styling, responsive overflow, light/dark styles and a restrictive content-security policy with no scripts. The geo-db.org site adds its [theme control](./GEO_DB_SITE.md#theme) and one script to these pages. The policy of these site pages also permits the script of Cloudflare Web Analytics, which Cloudflare adds to the hosted pages. CSS and archive links are relative so the snapshot can be previewed beneath a path prefix. Source links remain separate from the Hyphen AI sponsorship credit.

Printing resets the complete color palette to dark text on white cards, including when the browser prefers a dark theme. Archive identifiers, links, timestamps and build provenance are escaped at the rendering boundary in addition to their input validation.

Production still needs approved release pins, a real public download origin, independent benchmark evidence, staging verification, website integration and hosting. Track that work in the database build plan.
