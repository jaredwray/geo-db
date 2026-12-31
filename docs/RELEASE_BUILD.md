# Private release build orchestration

G1 of the database build plan adds `release:build`: fresh source intake, sealed SQLite, City/ASN MMDB and SQLite gzip exports, complete release validation, and verified private storage. A passing build produces the inputs for the separate [R2 publisher](./RELEASE_PUBLICATION.md). G2 adds the weekly workflow and executor deployment described in [release execution](./RELEASE_EXECUTION.md).

## Run configuration

Use Linux with readable `/proc`, the repository's Node/pnpm versions, installed workspace dependencies, and the pinned Go exporter built with `pnpm --filter @geo-db/geoip-db exporter:build`. Run from the checked-out repository. Provision a private output parent under trusted ancestors, with sufficient space for the candidate, intermediate copies, exports, baseline, assessment, and read-back. Paths are trusted operator configuration; the command does not authenticate filesystem ownership or ACLs. The output directory must not exist, and its parent must exist.

Supply `R2_ACCESS_KEY_ID` and `R2_SECRET_ACCESS_KEY` in the environment. The key must read and write the `geo-db` bucket, and it must permit multipart uploads. The SQLite, export, and validation programs receive no environment variable that starts with `R2_`.

```sh
pnpm --filter @geo-db/geoip-db release:build /trusted/config/build.json
```

Configuration has the following shape. This template uses placeholders and illustrative limits; it is not approved production sizing. Every pin must contain the exact original file's lowercase SHA-256 and byte count.

```json
{
  "storage": {
    "endpoint": "https://<account-id>.r2.cloudflarestorage.com",
    "bucket": "geo-db"
  },
  "build": {
    "request": { "path": "/trusted/request.json", "sha256": "<sha256>", "bytes": 1 },
    "configuration": { "path": "/trusted/configuration.json", "sha256": "<sha256>", "bytes": 1 },
    "policy": { "path": "/trusted/policy.json", "sha256": "<sha256>", "bytes": 1 },
    "benchmark": { "path": "/trusted/benchmark.json", "sha256": "<sha256>", "bytes": 1 },
    "baseline": null,
    "origin": "https://<download-host>/",
    "outputDirectory": "/trusted/builds/<new-attempt-directory>",
    "limits": {
      "metadataBytes": 5242880,
      "artifactBytes": 8589934592,
      "sqliteBytes": 8589934592
    },
    "intake": { "attempts": 3, "timeoutMs": 300000 },
    "budgets": {
      "maxDurationMs": 21600000,
      "maxRssBytes": 8589934592,
      "maxScratchBytes": 34359738368
    },
    "maxAssessmentAgeMs": 21600000
  }
}
```

The request uses the existing version-2 contract. For **publish** mode, the eventual publisher consumes those same raw bytes, although this command only writes private objects. G2 also permits private `build` and `replay` requests; F2 still rejects those modes. A replay requires `replayReleaseId` and a `replayArchive` file pin for that original source archive; other modes use `replayArchive: null` (the default). It must declare SQLite schema `3`, MMDB schema `1`, and exporter `1`. The configuration is `releaseValidationConfigurationSchema`, described in [release validation](./RELEASE_VALIDATION.md). It binds the actual exporter executable, policy, benchmark, and source catalog; its raw hash is `request.build.configSha256`. The command verifies the actual exporter digest. Enforcement of the declared commit, image, and lockfile belongs to G2 executor admission.

Compute `sourceDefinitionSha256` from `JSON.stringify(defaultReleaseSources(new Date(request.order.createdAt)))`. G1 fixes catalog field ordering so this hash agrees with intake's schema-normalized definitions. Earlier manually generated configurations using the pre-G1 catalog order need new request/configuration pins; do not rewrite a frozen request. Existing B archives already use the normalized order and are unchanged. Historical recorded assessments remain historical evidence.

Request, configuration, and policy files are limited to 5 MiB each; benchmark input is limited to 128 MiB. All four files are copied and verified before registering an attempt. Invalid preflight input fails without a durable build outcome because a trusted request identity has not yet been established.

Set `baseline` explicitly to `{ "releaseId": "<previous-id>", "manifestSha256": "<sha256>" }` for a subsequent release. The downloader verifies that bundle from `origin`; validation compares its canonical SQLite and evidence. `null` is appropriate only when the reviewed policy permits an initial release. G1 does not select `latest` automatically. F2 subsequently checks that the assessed baseline still matches the actual publication context.

## Stages, retries, and completion

1. Register the exact request and freeze `runs/<release-id>/build-plan.json`, including input identities, baseline, origin, limits, retries, budgets, and assessment age.
2. Save private input copies.
3. Fetch the five current source archives through the existing intake implementation, which archives and verifies compressed bytes before ingestion. DB-IP uses the UTC month selected by the original request timestamp; both GeoNames inputs and both IPtoASN inputs use current upstream bytes.
4. Build the compact schema-3 SQLite, export City/ASN MMDB and deterministic SQLite gzip, and bind measurements to their exact hashes.
5. Download the explicitly pinned baseline, if supplied. Only the validation uses it, thus its files are not on the disk during steps 3 and 4. Then run complete E2 validation against the frozen sources, reviewed benchmark/policy, measurements, and optional baseline.
6. Upload available assessment JSON/HTML, public source notices, archive/export records, measurements, and all three exports to private attempt keys. Verify every saved file by downloading and hashing it.
7. For a passing assessment, check every publisher input against the frozen metadata/artifact limits and the canonical SQLite against the decompression limit. Write a private handoff, commit its readiness receipt conditionally on the request's active publication-state ETag, and then save the durable `ready` outcome. Failed or incomplete assessments produce `failed` outcomes and retain available evidence.

Every invocation uses a fresh attempt UUID and a new local directory. Under `runs/<release-id>/builds/<attempt-id>/`, the supervisor writes `started.json`, stage start/completion records, upload intents, verified files, `handoff.json` on success, and `outcome.json`. Outcomes record request identity, status, last stage, timings, verdict, and verified private file references. Source editions, counts, sizes, and validation details are in the referenced evidence. Individual upload intents identify objects left behind if a transfer or read-back fails.

Retry the same raw request and identical frozen plan with a new output directory. Interrupted intake resumes within its existing 24-hour intake window; a sealed source archive replays exact private bytes without fetching upstream again. SQLite, export, and assessment stages run again. A changed plan requires a new request/release ID. A new build/publish request fetches fresh upstream bytes even within the same month. G2 provides explicit archived replay through the manual workflow `replay` mode and `release:run build` with an admitted replay ticket, retaining the original source times and freshness checks.

Cancellation is checked between stages against the existing private publication state. A cancelled request cannot produce a successful completed stage. Stage processes have a deadline based on the remaining duration budget; expiration kills the Linux process group and waits for exit. Resource budget failures and observation errors prevent readiness. Cancellation does not interrupt an in-flight source transfer or stage immediately.

A confirmed private `outcome.json` with `status: "ready"` records historical build completion. To act on it, automation must also read `runs/<release-id>/publication.json` directly from private storage, verify the request binding, require `state: "active"`, and match `readyBuild.attemptId` and `readyBuild.handoffSha256` to the selected attempt and exact handoff bytes. Readiness and cancellation compete on this same record's ETag: cancellation winning first prevents readiness; readiness winning first rejects a cancellation using the stale ETag. A later cancellation remains allowed and revokes readiness even if the historical outcome is saved afterward. F2's final conditional ownership transition still enforces cancellation before publication; a build receipt never grants publication authority.

A handoff, local file, or stage completion alone is insufficient: cancellation, budget checks, or the final storage write can still fail. If durable outcome storage fails, the CLI exits unsuccessfully and retains its local outcome. Missing outcomes represent interrupted/unknown attempts. The executor must capture exit status and logs and reconcile these attempts; G1 cannot report after the supervisor itself is killed.

The CLI prints stage logs and a final JSON outcome; consume the outcome file for machine-readable results. Exit 0 requires durable readiness. All local workspaces remain for diagnosis, including failed candidates and runtime caches. Errors during a stage can leave evidence only locally; G2 adds executor log retention and verified remote handoff restoration. No automatic remote deletion or incomplete-multipart cleanup is implemented here.

## Publisher handoff and measurements

The local `publication.json` is the existing publisher's library options object with exact pins, HTTPS origin, limits, scratch path, and assessment age. After checking the durable outcome and current readiness receipt, construct the CLI configuration by moving `origin` into `storage.origin`; the strict CLI operation schema rejects `origin` inside `operation`:

```js
const { origin, ...publicationOptions } = publication;
const publisherConfiguration = {
  storage: { endpoint, bucket, origin },
  operation: { action: "publish", ...publicationOptions },
};
```

Use the same private control bucket and a separate publisher identity. F2 independently rechecks all bytes and evidence before making anything discoverable. The integration test parses this exact transformed shape with `publisherCommandSchema` before exercising publication.

The remote handoff contains verified private file keys, digests, sizes, ETags, the candidate identity, baseline pin, and sampled observations. It contains no local paths or credentials. The G2 adapter checks the durable outcome and current readiness receipt, restores and verifies these files into trusted private paths, and constructs the F2 options. G1 does not automatically publish, update discovery, or activate an API database. The uncompressed SQLite stays local; its canonical gzip is retained privately.

The Linux observer samples supervisor/descendant RSS and logical bytes under the output directory every 250 ms and at stage boundaries. Symlinks are not followed, so installed baseline links are not counted twice. These are sampled high-water marks, not kernel-enforced quotas or guaranteed instantaneous peaks; process exit/file removal races are tolerated, while other observation failures block completion. RSS sums can include shared pages more than once, and logical file sizes differ from allocated disk usage.

E2 build measurements span registration through export, including private inputs and intake. The initial local pin copy/preflight, the baseline download, validation, evidence uploads, and future public publication are outside that measurement interval. The handoff contains later observations, and outcome timings cover the named stages. Stage-boundary budget checks do not replace executor memory/disk quotas or a whole-job deadline: source requests and R2 calls have their own timeouts, and a transfer can exceed the remaining overall duration before the next check. The [weekly build](./RELEASE_EXECUTION.md) requires resource headroom and supplies an outer deadline.

## Evidence and remaining deployment work

Offline integration tests use synthetic source archives with real SQLite/MMDB/gzip builds, real child processes, validation, private read-back, and the existing publisher handoff. Other cases cover sealed-source retries, changed plans, pinned baselines, incomplete/fatal reports, cancellation, corruption, stage failures, timeouts, resource observation errors, invalid pins, and durable completion failures.

Root `pnpm test` passed on September 21, 2026: 1,887 Vitest tests, including 61 new orchestration cases; lint and type checks passed, with 100% statements, branches, functions, and lines in every package and 100% Go statement coverage.

The PR #239 review follow-up adds 15 regressions for both readiness/cancellation race winners, later revocation, all three handoff byte limits, and nullish/non-Error observation and termination failures. The existing integration case now parses the documented publisher CLI transformation. Root `pnpm test` passes 1,902 tests with the same full coverage, lint, typecheck, and Go results.

The [weekly build](./RELEASE_EXECUTION.md) supplies the schedule, the frozen admission, the settings, and the time limit. No run against live R2 storage exists yet. The recovery and rollback tests, the reviewed benchmark, and the approved policy are still necessary. A synthetic test report does not show the accuracy of the production data.
