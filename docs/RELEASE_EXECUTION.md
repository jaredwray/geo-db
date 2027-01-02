# geo-db weekly build

The `geo-db-weekly-build` workflow makes the City and ASN databases.
It connects the [private build command](./RELEASE_BUILD.md) to the [versioned publisher](./RELEASE_PUBLICATION.md).
It runs on GitHub-hosted runners. It does not use Docker or Google Cloud.

The [geo-db launch plan](./GEO_DB_LAUNCH_PLAN.md) tracks the remaining work.

## Schedule and modes

The workflow starts each Tuesday at 14:17 UTC. A person can also start it by hand from the default branch.
The net.info API imports the latest release each Thursday at 14:17 UTC, 48 hours later.

| Mode | Result |
| --- | --- |
| `build` | Downloads the sources, makes the databases, checks them, and saves all files. It publishes nothing. |
| `publish` | Does the same work. Then it publishes the files if each check passes. |
| `replay` | Builds again from the saved source files of an earlier release. It publishes nothing. |

A manual run uses `build` if you do not select a different mode.
A scheduled run uses `publish` when `publicationEnabled` is `true` in the settings file. If not, it uses `build`.
The code rejects a publication when `publicationEnabled` is `false`.

## Jobs

| Job | Work |
| --- | --- |
| `admit` | Freezes the request, the settings, the policy, the benchmark, and the current release. It gives a small ticket to the next jobs. |
| `build` | Downloads the sources, makes the three files, checks them, and saves them to R2. |
| `compare` | Scores the build and [other free databases](#comparison-with-other-databases) on the same addresses. It runs only in the `publish` mode. |
| `publish` | Restores the saved files, checks them again, publishes them, and then changes `latest.json` and `index.json`. |
| `record-failure` | Writes a failure record to R2 when a job fails or a person cancels it. |

Each job has a new checkout and builds the MMDB exporter from the same commit with the same pinned Go version.
Admission records the commit, the lockfile hash, and the exporter hash. Each later job compares them and stops if one is different.

To run a failed job again, use **Re-run failed jobs**. The job then uses the same ticket and the same saved source files.
**Re-run all jobs** makes a new release request.

### Comparison with other databases

The `compare` job runs before the `publish` job. It does these steps:

1. It restores the saved build, and the benchmark and the policy that assessed it.
2. It downloads GeoLite2 City, ipapi.is, and IP2Location LITE DB11.
3. It scores each database on the same addresses.
4. It saves only the totals, in `releases/<release-id>/comparison.json`. The runner deletes the other databases.

The website shows this file on `/docs/compare/` after the publication. It needs no deployment.

A failure of this job gives a warning and does not stop the release. The website then shows the results of an earlier release.
The job also fails if a different database has the correct country for less than half of the IPv4 or IPv6 addresses. That database is probably damaged.

The job needs the MaxMind secrets. Without `IP2LOCATION_TOKEN`, the results do not contain IP2Location.
A second run of the job does not change a saved file.

## Settings

The file `packages/geoip-db/config/weekly-build.json` contains the settings. A change needs a pull request.

| Setting | Meaning |
| --- | --- |
| `storage` | The bucket and the public download address |
| `policy` | The key, the SHA-256, and the size of the file |
| `benchmark` | The key, the SHA-256, and the size of the file, or the rules for a weekly import |
| `publicationEnabled` | Permits a publication |
| `limits`, `intake`, `budgets`, `resources` | The size, time, memory, and disk limits |

Admission uses the policy and the benchmark from `packages/geoip-db/config` when a file with the same name exists there.
Then a person does not upload these files. If no such file exists, admission reads the key from the bucket.
The WAF rule in the [launch plan](./GEO_DB_LAUNCH_PLAN.md) (D3) keeps the benchmark in the bucket private. Do not put a private benchmark in `config`.

When you change the policy or the benchmark, change its SHA-256 and its size in the settings file. A test compares them.

### Weekly benchmark import

The settings use these rules and a policy with the status `measured`:

```json
{
  "source": "ripe-atlas",
  "approval": {
    "reviewerId": "<reviewer>",
    "reviewedAt": "<time>"
  },
  "minimumAddresses": { "all": 10000, "ipv4": 6500, "ipv6": 3500, "residential": 2200, "hosting": 1800 },
  "minimumKeptPercent": 60,
  "minimumRemovedProbes": { "geoipLocation": 1000, "impossibleLocation": 20 }
}
```

The `admit` job then does these steps in each run:

1. It imports the RIPE Atlas records and applies the [filters](./ACCURACY_VALIDATION_PLAN.md#filters). The time limit is 5 minutes.
2. It compares the counts with the rules. A filter that finds too few false locations is possibly broken, thus this is also a problem.
3. It saves the benchmark and a summary in `runs/<release-id>/inputs/`. The build and the previous release use this same benchmark.
4. It writes the key of the benchmark to `benchmarks/latest.json`.

If the import fails or does not obey a rule, the job uses the benchmark from `benchmarks/latest.json` and shows a warning.
If that benchmark is 44 days old or no such benchmark exists, the job stops. Then no release occurs.

The owner approves the rules, and not each file. Each record shows the reviewer `atlas-import-rules`.
The workflow log shows only the number of addresses and networks. The full log is private.
To stop the import, use `release-validation-policy-v2.json` and the pin of `benchmark-unseeded-v1.json`. The site then shows "Not measured" for each new release.

## Secrets

Set these secrets in GitHub:

| Secret | Location | Value |
| --- | --- | --- |
| `CLOUDFLARE_ACCOUNT_ID` | Repository | The Cloudflare account that has the bucket. The site deployments use the same secret. |
| `R2_ACCESS_KEY_ID` | `production` environment | An R2 key that can read and write only the `geo-db` bucket |
| `R2_SECRET_ACCESS_KEY` | `production` environment | The secret of that key |
| `MAXMIND_ACCOUNT_ID` | `production` environment | The number of the MaxMind account. Only the `compare` job uses it. |
| `MAXMIND_LICENSE_KEY` | `production` environment | A license key of that account. Only the `compare` job uses it. |
| `IP2LOCATION_TOKEN` | `production` environment | Optional. The download token of an IP2Location LITE account. Only the `compare` job uses it. |

Do not use the key of the `geoip-hyphen-ai` bucket. That bucket has licensed MaxMind files.

Only the last step of each job gets the secrets. The SQLite, MMDB, and validation programs do not get them.

## Bucket

One bucket, `geo-db`, contains all data. The WAF rule in the [launch plan](./GEO_DB_LAUNCH_PLAN.md) (D3) permits only the first row of this table. Without the rule, `download.geo-db.org` makes each key readable.

| Key | Content | For the public |
| --- | --- | --- |
| `latest.json`, `index.json`, `releases/` | Published releases and their comparisons | Yes, at `https://download.geo-db.org/` |
| `sources/` | Source files | No |
| `runs/` | Requests, saved builds, and reports | No |
| `schedules/`, `dispatches/`, `rollbacks/` | Run records and logs | No |
| `configuration/` | Policy or benchmark | No |
| `benchmarks/latest.json` | The key of the last good benchmark import | No |

The domain `download.geo-db.org` does not exist yet. A private build does not need it.
A publication needs it, because the publisher reads each file through the public address.

## Results

The job summary shows the status, the last stage, the assessment, the time of each stage, and the size of each file.
It also shows the free disk and the memory of the runner.

| Build status | Meaning | Job result |
| --- | --- | --- |
| `ready` | Each check passed. The files can be published. | Success |
| `incomplete` | All files are saved, but the policy or the benchmark has no approval. | Success with a warning in `build` and `replay`. Failure in `publish`. |
| `failed` | A stage or a check failed. | Failure |

The owner approved the current policy on December 31, 2026. A build with a policy that has no approval is `incomplete`.

R2 keeps the last 16 MiB of each log under `dispatches/`.
The GitHub log shows the last 20 lines only after a failure. These lines can contain a source record or a file path.

## Limits

The settings request 6,144 MiB of memory and 20 GiB of disk. The script stops before the build if the runner has less.
A new GitHub runner has approximately 11 GiB of free disk. Thus the `build` and `publish` jobs first remove large tools that the build does not use.
The budgets use a maximum of 70% of these limits. The build stops when a stage uses more than its budget.
The validation uses the most disk, approximately 10 GiB. It keeps two copies of the new and the previous SQLite file.
The script stops a build or a publication after 5 hours. GitHub stops the job after 355 minutes.

## Operator commands

`scripts/run-geo-db.sh ACTION` runs one step on a Linux computer with a clean checkout, `jq`, and the MMDB exporter.
Set the same environment variables that `.github/actions/run-geo-db/action.yml` sets.

- `recover` completes a publication that stopped after it started to change the public files.
- `cancel` records a cancellation. Do this before you stop the workflow run.

`pnpm --filter @geo-db/geoip-db release:run ACTION` also has two commands that only read data:

- `health` reports a missing scheduled run and a release that is more than 8 days old.
- `retention` reports old files that no release uses. It does not delete a file. It does not report the files of an `incomplete` build.

No workflow runs `health` or `retention` now. Phase 5 of the launch plan adds an alert.
