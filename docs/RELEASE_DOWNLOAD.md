# Pinned release downloads

Increment F1 adds `pnpm release:fetch CONFIG.json` in `packages/geoip-db` and reusable verification in `src/publish/`. It consumes the published version-2 contract and E2 validation evidence. F2 reuses these checks for [R2 publication, discovery, and rollback](./RELEASE_PUBLICATION.md); weekly orchestration remains G. The downloader does not create public releases or change the API's active database; the API serves an installed release only when its deployment pins one (see [Serving an installed release](#serving-an-installed-release)).

Run from the repository root:

```sh
pnpm --filter @geo-db/geoip-db release:fetch /trusted/config/fetch.json
```

Example configuration (replace the example origin and pins with trusted release values):

```json
{
  "origin": "https://downloads.example.org/",
  "pin": {
    "releaseId": "2026-09-20.123456789.1",
    "manifestSha256": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
  },
  "outputDirectory": "/trusted/releases",
  "limits": {
    "metadataBytes": 5242880,
    "artifactBytes": 1073741824,
    "sqliteBytes": 8589934592
  }
}
```

The operator supplies a trusted HTTPS base URL ending in `/`, the exact release ID and full-file SHA-256 of its immutable manifest, and an existing output directory. A base URL can include a path prefix. Credentials, query strings, fragments, redirects, and arbitrary object paths are rejected. Artifact URLs inside the manifest are informational: every request uses its validated object key under the configured origin. This permits verifying the same release through its R2 API adapter and public download endpoint without allowing manifest URLs to select another server.

The manifest hash is a caller-supplied trust anchor, not a signature or proof of the publisher's identity. Obtain it through the trusted release/discovery channel. This command deliberately requires a pin and does not choose `latest`, list objects, or follow an unpinned alias. Historical releases remain downloadable by their original pin.

## Verification and installation

1. Read only `releases/<releaseId>/manifest.json`, enforce the metadata limit, and hash its exact bytes before parsing. Require published state, the requested workflow identity, SQLite schema 2 or 3, MMDB schema 1, and exporter version 1.
2. Fetch the manifest-pinned `validation.json`. Require a passing version-2 bundle, unique check IDs, and all core E2 checks marked required/pass. An optional initial-release baseline check may remain incomplete, as permitted by the reviewed E2 policy.
3. Fetch `releases/<releaseId>/validation-details.<sha256>.json`, using the digest in the required `details-sha256` check. Verify the detail identities, artifact sizes/hashes, source/notice file digests, and build measurement identities/times. Preserve the original detail bytes locally, including the aggregate evidence fields that the downloader does not interpret.
4. Fetch and verify `sources.json` and `notices.txt` against both the manifest and bound details. Require the source document's identity and complete source list to match the manifest exactly.
5. Stream both MMDB files and SQLite gzip to disk, verifying full-file SHA-256 and byte counts. Decompress SQLite in a bounded pipeline and require its SHA-256 to match the canonical candidate. Reopen SQLite read-only, check integrity, public schema and release identity, and reopen both MMDBs with the expected format, release description, language and build epoch. E2's full interval parity, source assessment and benchmark results are accepted through the pinned evidence; consumers do not repeat those expensive assessments or require the Go exporter.
6. Expose the completed bundle at `<outputDirectory>/<releaseId>.<manifestSha256>` using an atomic relative symlink to its private staging directory on the same filesystem. No release path exists until every check passes. Existing paths, including dangling symlinks, are never replaced. Concurrent attempts have exactly one winner; losers remove only their own staging directory and return an error.

The installed directory contains `manifest.json`, `validation.json`, `validation-details.json`, `sources.json`, `notices.txt`, `cityMmdb`, `asnMmdb`, `sqliteGzip`, and `canonical.sqlite`. Local data filenames are fixed, independent of remote upload-attempt names. Success prints the installed path and exits 0. Any failure exits nonzero. Repeating an already installed pin returns `EEXIST`; it does not trust an existing cache or replace its contents. Use a fresh output parent when intentionally fetching another verified copy.

The private `.fetch-*` directory is the installed symlink's backing storage and must be retained. Ordinary failures clean up the attempt's directory. Process termination or machine failure can leave unlinked `.fetch-*` directories; operators may remove those only after confirming that no installer is running and no installed version points to them. Activation, reader draining, garbage collection, and crash-durable filesystem syncing are outside this installer.

## Serving an installed release

The net.info API serves an installed release when `GEO_DATA_RELEASE` names it. The value is the installed directory's name, `<releaseId>.<manifestSha256>`, and the API looks for it under `data/releases` in its working directory, so set `outputDirectory` to that path. Before it listens, the API:

1. Requires `manifest.json` to hash to the pinned SHA-256, satisfy the published-release contract, and describe the pinned release ID.
2. Requires `cityMmdb` to match its manifest byte count and SHA-256 and to open as a `geo-db-City` database. The name was `NetInfo-City` until December 30, 2026. The net.info API must accept the new name before it can serve a release.

Any failure stops startup, so an instance never serves a missing, truncated or substituted file. The API does not repeat the downloader's evidence checks, but it hashes the files it serves again, because installed files remain mutable (see below). `/healthz` reports the release ID as the data version, and lookup cache keys include it. With `GEO_DATA_RELEASE` blank or unset, the API serves the MaxMind files in `data/`. To switch releases or roll back, deploy with another installed pin. The deployment workflows do not fetch a release yet; that follows the first publication.

## Resource and trust boundaries

All configuration is trusted local operator input. The output parent must be private and beneath trusted ancestors before running the command. `mkdtemp` creates the attempt directory with private permissions; it does not authenticate parent ownership, ACLs, symlink ancestry, or another process sharing the same account. Installed files remain mutable by that account. Do not expose this CLI configuration directly to untrusted web requests.

Limits are positive safe-integer byte counts. Metadata is additionally capped at 5 MiB per document. An artifact whose declared size exceeds the artifact limit is rejected before transfer; a stream that exceeds its declared size is stopped immediately. Unknown-size manifest/details reads use the metadata cap, and decompression uses the SQLite cap. Transfers are sequential, with a 30-minute deadline per HTTP object. Budget disk for all three compressed/export files plus the decompressed SQLite and metadata. The Node MMDB reader loads each file into memory, so choose the artifact cap and process memory accordingly; byte limits do not guarantee a particular peak RSS or reserve disk space.

ETags are required transport metadata but are never treated as file hashes. SHA-256 covers every received byte. The HTTP adapter requests identity encoding and bypassed caching; it cannot guarantee that a custom domain's cache policy honors those requests. A stale or corrupt pinned object fails verification; a cached 404 fails the attempt. Cloudflare documents that the direct R2 API is strongly consistent while custom-domain caching can retain stale content or negative results. F2 must use the direct API for conditional discovery updates and configure/test the public endpoint separately. See [R2 consistency](https://developers.cloudflare.com/r2/reference/consistency/).

`readReleaseBundle` and `downloadObject` accept the read-only portion of the existing `ObjectStore`, so the subsequent publisher can reuse the same evidence and byte checks against `R2ObjectStore`. These low-level helpers require a caller-owned private scratch directory, validated limits, and cleanup on failure. `fetchRelease` provides those lifecycle checks for consumers.

## Validation scope

Ordinary tests generate a synthetic passing E2 assessment with real SQLite, gzip and City/ASN MMDB exports. They exercise successful installation, malformed and inconsistent pinned evidence, missing/truncated/corrupt/oversized transfers, decompression bombs, reader failures, HTTP origin restrictions, CLI exits, and concurrent installation. HTTP and R2 object transport are mocked; no live R2, production download domain, or real-world benchmark claim follows from these tests. Full-size remote read-back and provider concurrency/cache behavior remain explicit F2 staging checks.

Root `pnpm test` passed on September 20, 2026: 1,730 tests (78 new F1 tests), 100% statements, branches, functions and lines in every package, plus 100% Go statement coverage. Lint and TypeScript checks passed in the same run.

The September 21 review follow-up replaces the details-check `filter()[0]` lookup with `find()` and adds a missing-evidence regression: only the manifest and report may be fetched before rejection, and private scratch must be removed. Root `pnpm test` passes 1,731 tests (79 F1 tests), with lint, TypeScript, 100% coverage in all four categories, and 100% Go statement coverage.
