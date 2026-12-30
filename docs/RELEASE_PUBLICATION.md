# Versioned R2 publication

Increment F2 adds `pnpm release:publish CONFIG.json` in `packages/geoip-db`. It publishes the exact files accepted by [release validation](./RELEASE_VALIDATION.md), verifies remote copies with the [pinned downloader](./RELEASE_DOWNLOAD.md), and conditionally advances discovery. The weekly trigger, executor, monitoring, and retention are increment G. This command does not activate the API's database.

## Configuration and invocation

One bucket, `geo-db`, holds the public releases and the private records. The domain `download.geo-db.org` makes each key readable, thus the bucket must not contain secret data. The command does not examine the privacy or the permissions of the bucket.

Supply `R2_ACCESS_KEY_ID` and `R2_SECRET_ACCESS_KEY` in the environment. The key must read and write the bucket, and it must create, complete, and abort multipart uploads. The configuration contains names, paths, and pins. It does not contain a credential. The public keys contain only the databases, the notices, the source details, and the aggregate validation results.

```sh
pnpm --filter @geo-db/geoip-db release:publish /trusted/config/publish.json
```

The following is a configuration template, not runnable production configuration. Replace the angle-bracket values and all illustrative sizes with the exact SHA-256 and byte count of each completed input file. Retain the exact original request bytes; reformatting JSON changes its identity.

```json
{
  "storage": {
    "endpoint": "https://<account-id>.r2.cloudflarestorage.com",
    "bucket": "geo-db",
    "origin": "https://<download-host>/"
  },
  "operation": {
    "action": "publish",
    "request": { "path": "/trusted/request.json", "sha256": "<sha256>", "bytes": 1 },
    "report": { "path": "/trusted/assessment/validation.json", "sha256": "<sha256>", "bytes": 1 },
    "details": { "path": "/trusted/assessment/validation-details.json", "sha256": "<sha256>", "bytes": 1 },
    "sources": { "path": "/trusted/assessment/sources.json", "sha256": "<sha256>", "bytes": 1 },
    "notices": { "path": "/trusted/assessment/notices.txt", "sha256": "<sha256>", "bytes": 1 },
    "artifacts": {
      "cityMmdb": { "path": "/trusted/exports/city.mmdb", "sha256": "<sha256>", "bytes": 1 },
      "asnMmdb": { "path": "/trusted/exports/asn.mmdb", "sha256": "<sha256>", "bytes": 1 },
      "sqliteGzip": { "path": "/trusted/exports/database.sqlite.gz", "sha256": "<sha256>", "bytes": 1 }
    },
    "scratchDirectory": "/trusted/scratch",
    "limits": {
      "metadataBytes": 5242880,
      "artifactBytes": 1073741824,
      "sqliteBytes": 3221225472
    },
    "maxAssessmentAgeMs": 21600000
  }
}
```

The R2 endpoint must use the account-specific HTTPS S3 endpoint. The download origin must end in `/`, have no credentials/query/fragment, and serve this bucket's keys under that prefix. HTTP redirects are rejected. Limits apply to each file, with metadata capped at 5 MiB. Before public writes, publication reserves 64 KiB within the manifest limit for final ETags and multipart keys. It also measures the nested JSON manifest, captured baseline, and repeated order with a 128 KiB reserve for the complete private state record's 5 MiB limit. These conservative allowances reject oversized work before uploads rather than repeatedly uploading an intent that cannot be saved. Assessment age must be positive and at most 24 hours; future or expired assessments fail a new promotion. The example's six-hour window and file limits require production calibration.

Paths and configuration are trusted operator inputs. Create the scratch parent privately under trusted ancestors before invoking the command; runtime checks do not establish filesystem ownership or ancestor ACLs. Each attempt creates a private temporary directory, freezes and hashes inputs, then removes its own directory after awaited work finishes. Allow space for the frozen files, one complete verification copy, and decompressed SQLite, plus headroom. Verification runs locally, against the R2 API, and against the public endpoint sequentially; it reopens SQLite and both MMDBs. Full-size publisher disk, memory, transfer cost, and runtime measurements remain pending.

## Publication and version retention

1. Validate and freeze the exact request, passing E2 report, bound details, source/notice documents, and three exports. Replay-mode requests cannot publish. The full F1 checks must pass before public writes.
2. Register the request immutably in private storage. Read `latest.json` directly through R2. For an existing release, require newer order and bind all four E2 baseline pins (manifest, report, details, SQLite candidate) to that exact current release. The required baseline/churn checks must pass. An initial release requires the validator's reviewed initial-release allowance and absent baseline pins.
3. Upload each large file using a new random physical key under `releases/<releaseId>/`. Record the real upload ID and completed part ETags privately before completion. Publish content-addressed metadata, then download and verify every object through both transports. While the manifest is absent, verification supplies only its planned bytes locally; it does not request a nonexistent public manifest and seed a negative cache entry.
4. Acquire publication ownership by changing private state from `active` to `publishing` with its original ETag. Freeze the complete manifest, original discovery value/ETag, and proposed pointer together. Cancellation and competing workers use this same conditional state transition.
5. Create `releases/<releaseId>/manifest.json` only if absent, accepting an existing object only when its raw bytes match exactly. Verify its actual public download, then update `latest.json` only against the frozen discovery precondition.
6. Write the public release list `index.json` for the [site](./GEO_DB_SITE.md#current-release). Then record the result privately. If this step stops, `recover` completes the list. If a later publication changed `latest.json`, its publisher writes the list. The publisher also adds the previous release before it changes `latest.json`.

The manifest records release ID/order, commit/build identity, source identities, artifact keys, SHA-256, byte counts, actual R2 ETags, and passing report identity. SHA-256 verifies content; ETags are opaque concurrency tokens. Historical manifests and their referenced files remain available after discovery changes. The application implements version retention with distinct object keys; it does not depend on R2 bucket versioning or conditional multipart completion. See [R2 S3 compatibility](https://developers.cloudflare.com/r2/api/s3/api/).

Uploaded public evidence includes `validation.<sha256>.json` and `validation-details.<sha256>.json`, alongside sources and notices. The report's required `details-sha256` check binds the detailed aggregate evidence. These JSON documents can supply geo-db.org reporting. E2's HTML report remains a local output; this increment does not deploy a website or upload HTML.

Artifact keys include the digest and a random upload-attempt ID; retries never overwrite or resume committed keys. Artifact responses use immutable caching. Small records use `no-store`; the existing record adapter labels them `application/json`, including the notice text object. Configure the public endpoint to preserve exact bytes and avoid stale discovery/negative responses. R2 API reads are strongly consistent, but custom-domain caches can retain old content or 404s; a public read-back failure prevents promotion. See [R2 consistency](https://developers.cloudflare.com/r2/reference/consistency/).

## Discovery, cancellation, recovery, and rollback

All operations use the same `storage` object. Replace `operation` with the relevant shape below. Output is one JSON value. Exit status is **0** for successful commands, **2** for an archived publication, and **1** for errors.

| Action | Operation fields and behavior |
|---|---|
| `discover` | `{ "action": "discover" }` returns `{ value, etag }` from direct R2 or `null`; malformed discovery fails closed. Consumers use the returned release ID and manifest SHA-256 with `release:fetch`. |
| `cancel` | `action`, `releaseId`, `requestSha256`, `reason`. Requires an already registered request. Changes only `active` state; repeating a cancellation returns the recorded cancellation. Once publication ownership is acquired, cancellation cannot revoke it. |
| `recover` | `action`, `kind` (`publish` or `rollback`), `id`, `bindingSha256`, `scratchDirectory`, `limits`. Reads a frozen private intent, repeats complete API/public verification, and completes only that intent. Active/cancelled requests have nothing to recover. |
| `rollback` | `action`, `operationId`, `target: { releaseId, manifestSha256 }`, `expectedPublicationId`, `reason`, `scratchDirectory`, `limits`. Verifies the exact older target through both transports and conditionally replaces the specified current publication. Reuse the same operation ID and fields to recover an interrupted rollback. |

For publication recovery, `id` is the release ID and `bindingSha256` is the SHA-256 of the raw request file. For rollback recovery, use the operation ID and the binding from private `rollbacks/<operationId>.json`; alternatively repeat the original rollback command. A rollback operation ID is an idempotency key, while the actual discovery publication ID is a fresh UUID. Rollback deliberately allows a historical assessment and records an operator reason.

`published` records that the operation observed successful promotion; another operation may subsequently supersede it. `archived` records completion without establishing the intended current pointer during reconciliation. A release could have been briefly visible before a later writer replaced it during a lost-response interval. Neither outcome promises the pointer is still current: use `discover` to inspect it. A completed retry verifies remote integrity and returns the durable outcome without promoting again.

If another release changes discovery, the publisher never refreshes its ETag and tries to force promotion. The verified manifest remains historical and the operation is archived. A frozen publish intent that expires before recovery can finish its immutable manifest but cannot advance discovery. To publish against a changed baseline, create a new request and rerun E2 with that baseline. Explicit rollback is the path for intentional restoration.

The CLI registers a publish request after local input validation. G1 [build orchestration](./RELEASE_BUILD.md) calls exported `registerRequest` before a long build, allowing early cancellation. Its optional `readyBuild` receipt binds an attempt and handoff digest using the active state's ETag. A later cancellation revokes that receipt's authority; historical `ready` build outcomes do not override cancelled publication state. Readiness does not acquire publication ownership, and cancellation remains available until F2's conditional ownership transition. Private state has no lease expiration or ownership takeover: a recovery worker must use the exact frozen intent. Lost write responses are reconciled by exact stored bytes. Small-record HTTP 429 failures receive at most two delayed retries with the original condition; discovery failures require reconciliation/recovery. SDK-wide retries are disabled. R2 requests use a 30-minute request timeout with thrown timeout errors explicitly enabled, plus a 30-minute idle-socket timeout. This accounts for R2's per-key write limit without replacing concurrency tokens. See [R2 limits](https://developers.cloudflare.com/r2/platform/limits/).

## Upload journals and cleanup

Private layout:

```text
runs/<releaseId>/request.json
runs/<releaseId>/publication.json
runs/<releaseId>/uploads/<attemptId>/intent.json
runs/<releaseId>/uploads/<attemptId>/created.json
runs/<releaseId>/uploads/<attemptId>/part-<number>.json
runs/<releaseId>/uploads/<attemptId>/completed.json
rollbacks/<operationId>.json
```

Parts upload sequentially in 10 MiB buffers, at most 10,000 parts. The uploader checks file length and SHA-256 before completion. Failures after receiving an upload ID attempt an abort; an abort failure reports both causes. A lost creation response may leave an upload whose ID was never received; its object key is already in the intent journal. Completion or journal-response loss may leave an unreferenced completed object. Retrying creates a fresh physical key.

Configure and test provider lifecycle handling for incomplete uploads. Increment G must reconcile journals and remove orphaned objects only after checking all retained manifests and active publication intents. This implementation does not delete remote data or schedule retention. Preserve referenced artifacts, manifests, source archives, and evidence for the promised retention period.

## Verification and remaining deployment checks

Ordinary tests use synthetic E2 assessments with real SQLite/MMDB/gzip fixtures and mocked transports. They cover publication, exact baseline binding, corrupt read-back, competing ownership/discovery writers, cancellation, lost responses, recovery at commit boundaries, expired assessments, pinned rollback, multipart journal failures, and CLI behavior. Synthetic passing reports establish pipeline behavior, not real-world geolocation quality.

Root `pnpm test` passed on September 21, 2026: 1,821 tests, including 90 new F2 cases; lint and TypeScript checks passed, with 100% statements, branches, functions, and lines in each package and 100% Go statement coverage.

The PR #238 review follow-up adds five regressions for early metadata/intent size rejection, repeated oversized attempts without public writes, actual SDK timeout rejection against a stalled loopback server, and short/failed multipart reads. Root `pnpm test` now passes 1,826 tests with the same full coverage, lint, typecheck, and Go results. No external provider is contacted by these regressions.

An opt-in provider transport drill lives in `test/integration/r2-publication.test.ts`. Set `GEO_DB_R2_STAGING_CONFIG` to a private JSON file with the same `storage` object and an absolute `reportPath` that does not already exist, then run:

```sh
pnpm --filter @geo-db/geoip-db exec vitest run --config vitest.config.integration.ts test/integration/r2-publication.test.ts
```

Without the variable, both cases skip and make no provider calls. With credentials/configuration, the drill creates a fresh `staging-<UUID>` prefix, tests absent/ETag writes and competition, performs actual multipart uploads, verifies API/public hashes, and deliberately corrupts one of its own unlisted objects to test rejection. It never writes a release manifest or root `latest.json`. It retains remote probe objects/journals and writes a local JSON evidence report identifying them for cleanup.

The provider drill has not been run: bucket role, private control storage, and public origin remain unresolved. Its scope is transport behavior. Full-size complete publication, interrupted execution/recovery, cancellation, rollback, cache configuration, and reference-aware cleanup still need staging evidence before production scheduling. The reviewed real-world benchmark and calibrated quality/resource policies remain separate requirements in the database build plan.
