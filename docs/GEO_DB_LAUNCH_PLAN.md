# geo-db launch plan

This plan tracks the work to put geo-db.org into production.
Update the check boxes and the progress log in each pull request.
Until December 30, 2026, this project was in `jaredwray/net.info`. Older entries in this plan refer to that repository.
The other documents in this directory describe the design of each part.
If this plan and a different document disagree about the order of work, use this plan.

Review date: December 29, 2026. Commit: `28c3928`.

## Summary

The pipeline made one full private build with the live R2 storage on December 30, 2026. No data release exists.
`https://dev.geo-db.org` is online since December 29, 2026. `https://geo-db.org` is online since December 30, 2026.

| Question | Answer |
| --- | --- |
| Where does the weekly build run? | In its own GitHub Actions workflow, `geo-db-weekly-build`. It does not use Google Cloud or Docker. |
| How do the source files get to R2? | The build downloads five fixed URLs and saves the files to the `geo-db` bucket. The code exists. |
| Does an agent do that work through MCP? | No. A Grok agent monitors and diagnoses. It does not move files and does not publish. |
| Where do downloads go? | To one bucket, `geo-db`. `https://download.geo-db.org/` serves only the releases from it. |
| How does the site launch? | Cloudflare Workers. `main` goes to `dev.geo-db.org`. A GitHub release goes to `geo-db.org`. The two targets work. |

## Current state

These facts come from the live services and the code on the review date.

| Item | State | Evidence |
| --- | --- | --- |
| `geo-db.org` | Registered on December 29, 2026. It is not in Cloudflare. | The `.org` registry shows the Namecheap name servers. |
| Weekly build | 35 runs and no success. 21 runs failed from May 3 to September 20. 14 runs were skipped since then. | The current pipeline skips each run because `GEO_DB_ENABLED` is not `true`. |
| Site deployment | 35 of 35 runs failed. | `Set CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID.` |
| Benchmark and release policy | Empty benchmark. Draft policy. | `packages/geoip-db/config/` |
| Build from current sources | The download and the SQLite stage pass. | See the measurements. |

### Measurements

The September data comes from [the profile](./MMDB_PROFILE_2026-09-20.json) on 2 CPUs.
The December data comes from a machine with 4 CPUs and 15 GB of memory.
The row "GitHub build" comes from a GitHub runner with 2 CPUs and 8 GB of memory.

| Stage | Time | Peak memory | Peak scratch |
| --- | --- | --- | --- |
| Source download, December 29 | 24 seconds | 0.2 GiB | 0.5 GiB |
| SQLite, December 29 | 5 min 38 s | 1.3 GiB | 5.1 GiB |
| All build stages, September | 74 minutes | 2.84 GiB | 5.18 GiB |
| Full private build, December 30 | 49 minutes | 2.86 GiB | 6.75 GiB |
| GitHub build, December 30 | 60 minutes | 2.96 GiB | 6.75 GiB |

The December database has 7,524,254 location ranges and 584,893 ASN ranges.
The full private build used the weekly settings and a local folder in place of R2. It saved the three files.
Its peak values do not include the validation stage, but that stage stayed below the budgets.
The files are 138 MB (City), 14 MB (ASN), and 153 MB (SQLite). No transfer to R2 ran.

The disk values in this table do not include the temporary files that SQLite deletes while it uses them.
A second measurement on December 30 includes these files. It used the same source files for the two versions of the SQLite stage.

| SQLite stage | Peak disk |
| --- | --- |
| `VACUUM` in place, GeoNames files kept | 8.4 GiB |
| `VACUUM INTO`, GeoNames files deleted after the import | 4.7 GiB |

The two databases have the same content. Only the change counters in the file header are different.

A measurement on December 31 compares the SQLite stage before and after the change to the place matcher.
It used the same source files for the two versions: DB-IP City Lite of December 2026 and the other sources of December 31.
The memory values include the `tsx` process.

| SQLite stage | Time | Peak memory | Peak disk | SQLite file |
| --- | --- | --- | --- | --- |
| Name and ASCII name only | 7 min 0 s and 7 min 7 s (two runs) | 2.46 GiB | 5.68 GiB | 2.26 GiB |
| With districts in parentheses and alternate names | 8 min 16 s | 2.62 GiB | 6.22 GiB | 2.35 GiB |

The table `geonames_place_alternates` and its index add 284 MiB to the work database, and the import adds approximately 40 seconds.
The build deletes the table before it writes the public file.
The new file has a place and a time zone for 1,341,057 more location ranges. This is the cause of the remaining growth.

## Decisions

### D1. Run the build in GitHub Actions

GitHub Actions is the correct place for this job.

- The repository already has the schedule, the job separation, and the logs.
- The estimated full run is 2 to 3 hours. The job limit is 6 hours.
- The estimated cost is approximately $1 for each run at $0.006 for each minute.

A standard runner for a private repository has 2 vCPU, 8 GB of memory, and 14 GB of documented disk.
The settings request 6,144 MiB of memory and 13 GiB of scratch. The build stops at the start if the runner has less.

The second release needs more disk than the first release.
The build then keeps the previous release and copies its database for validation.

| Case | Peak scratch |
| --- | --- |
| First release | 6.75 GiB, measured before the change of the SQLite stage |
| Second release and later releases | 8.3 GiB. The first measurement was higher than its estimate, thus measure this case again. |

The build also needs disk for the checkout and the dependencies.
The first build records the free disk of the runner. This is the largest technical risk.

| Option | Result |
| --- | --- |
| GitHub standard runner | **Selected.** One system to operate. |
| GitHub larger runner | The fallback. It needs an organization on a Team or Enterprise plan. |
| Google Cloud Run | Rejected. See D8. |
| Cloudflare Workers | Not possible for the build. A Worker has 128 MB of memory. |
| Cloudflare Containers | Rejected. It needs a Docker image. See D8. |

**The build does not use Docker.** It runs from the checkout with the pinned lockfile and the pinned Go version.
Thus no image registry, no image build, and no image update are necessary.
A GitHub runner is a new virtual machine for each job.

**The weekly build has its own workflow.** The `geo-db-weekly-build` workflow replaces `build-upload-geoip-db`. See the [weekly build guide](./RELEASE_EXECUTION.md).
It does only the data work. It does not deploy a site.
It starts each Tuesday at 14:17 UTC. The owner made this decision on December 31, 2026.
A person can also start it by hand.
Phase 4 makes it start `deploy-geodb` after a successful publication.

### D2. Get the sources with code, not with an agent

The build uses five fixed URLs. The total is 538 MB each week.

| Source | Size on the review date | Update interval |
| --- | --- | --- |
| DB-IP City Lite | 84.5 MB | Monthly |
| GeoNames `allCountries.zip` | 422.6 MB | Daily |
| GeoNames postal `allCountries.zip` | 20.1 MB | Daily |
| IPtoASN IPv4 | 8.8 MB | Hourly, as the provider states |
| IPtoASN IPv6 | 2.3 MB | Hourly, as the provider states |

The existing sequence is correct:

1. The build downloads each file and calculates its SHA-256.
2. It uploads the file to `sources/<id>/<sha256>/` in the `geo-db` bucket.
3. It downloads the file again and compares the hash.
4. It writes `runs/<release-id>/sources.json`. This record seals the inputs.
5. A retry or a replay uses the sealed files. It does not use the upstream server.

The private copy is necessary. DB-IP already removed its October 2026 file.

This review found three defects in the intake:

- **The schedule can run before the monthly DB-IP file exists.**
  On Sunday, November 1, 2026, DB-IP published at 07:41 UTC. The job starts at 00:23 UTC.
  The build has no fallback, thus that run fails.
- **The policy option for the previous DB-IP edition has no effect on the intake.**
  `allowPreviousDbipEdition` controls validation. The intake always requests the current month.
- **The build does not detect an old source.**
  The freshness check uses the time of our request, not the `Last-Modified` time.
  On the review date, the IPtoASN files were six days old.

The schedule is Tuesday at 14:17 UTC. This time prevents the first defect.
The fallback needs a new field in the execution schema and in the build options. Do it after launch.

### D3. Use one bucket and `download.geo-db.org`

The owner selected one bucket and no staging on December 29, 2026.

All geo-db data goes to one new R2 bucket, `geo-db`.
The domain `download.geo-db.org` connects directly to the bucket. Cloudflare serves the files as a CDN. No Worker is necessary.
The owner made this decision on December 30, 2026.

A custom domain makes the full bucket readable. This is acceptable, because the code will be open source and the sources have open licenses.
A user cannot list the files in the bucket.

| Content | Key | For the public? |
| --- | --- | --- |
| Current release pointer | `latest.json` | Yes |
| List of releases for the site | `index.json` | Yes |
| Published releases | `releases/` | Yes |
| Source files | `sources/` | The WAF rule blocks them |
| Build records, logs, and unpublished builds | `runs/`, `schedules/`, `dispatches/`, `rollbacks/` | The WAF rule blocks them |
| Policy and benchmark | `configuration/` | The WAF rule blocks them |

**Do not remove this WAF rule.** It keeps the accuracy benchmark private. It has the action **Block**:

```text
(http.host eq "download.geo-db.org" and not starts_with(http.request.uri.path, "/releases/") and not http.request.uri.path in {"/latest.json" "/index.json"})
```

Add one cache rule for `/releases/`: make the files eligible for cache, and use the `Cache-Control` header of the file.
Cloudflare does not cache `.mmdb` files without this rule.

The publisher already sets the `Cache-Control` headers. A release file stays in the cache. `latest.json` and `index.json` do not.
Each file is below the 512 MB cache limit.

One bucket has one disadvantage. An R2 key applies to a full bucket, thus the build job can change a published file.
The manifest contains the SHA-256 of each file, thus a user can find such a change.

**Staging is not necessary.** No person uses the production data before launch.
Do the publication tests and the rollback test in the `geo-db` bucket before `geo-db.org` is announced.
`dev.geo-db.org` tests the site code with the same data.

**Do not use `geoip-hyphen-ai` for geo-db.**
The net.info API stores the licensed MaxMind file `GeoIP2-City.mmdb` in that bucket.

Each release has its own directory. The publisher never replaces a release file.

```text
latest.json                                     pointer to the current release
index.json                                      list of all releases, for the site
releases/<release-id>/manifest.json             hashes, sizes, sources, and URLs
releases/<release-id>/cityMmdb.<sha256>.<attempt>.mmdb
releases/<release-id>/asnMmdb.<sha256>.<attempt>.mmdb
releases/<release-id>/sqliteGzip.<sha256>.<attempt>.sqlite.gz
```

A release ID is `<date>.<workflow run>.<attempt>`, for example `2026-12-29.52623052694.1`.
In the September measurement, the City MMDB was 140 MB, the ASN MMDB was 12 MB, and the SQLite file was 152 MB.
Each file is below the 512 MB cache limit of the Free, Pro, and Business plans.

### D4. Use one deployment workflow for each environment

The owner selected these names on December 29, 2026.

| Application | Production | Development | State |
| --- | --- | --- | --- |
| geo-db | `deploy-geodb.yaml` | `deploy-geodb-development.yaml` | Added |

The two workflows share the `deploy-site` action.

| Event | Workflow | Source | Target |
| --- | --- | --- | --- |
| Push to `main` | `deploy-geodb-development` | `main` | `dev.geo-db.org` |
| GitHub release | `deploy-geodb` | The release tag | `geo-db.org` |
| Successful data publication | None. The site reads `index.json`. | The deployed code | The two sites |

The first two events need the Cloudflare secrets in Phase 0. Without them, the deployment fails.
The owner selected `index.json` for the third event on December 30, 2026. A Worker reads it. See the [site guide](./GEO_DB_SITE.md#current-release).
`deploy-geodb` accepts only a release tag. Unreleased site code does not go to production.

The two site configurations are in the repository. They contain no secrets and no release settings.
A production configuration change starts at the next GitHub release.

The production site reads releases with the code from its tag.
Thus release the site first when a data contract changes. Then publish data with the new contract.

### D5. Use an agent for operations, not for the data path

A Grok agent that finds and uploads files does not improve this pipeline.

- The URLs are fixed. There is nothing to find each week.
- A model cannot carry 518 MB. The MCP tool would run the same download code.
- The agent would need a write credential for the bucket.
- The same inputs must give the same result. A model does not give that guarantee.

An agent is useful for work that needs judgment:

- Read a failed build and identify the cause.
- Compare a release with the previous release and write a summary.
- Watch the source pages for a new URL, a new format, or a new license.
- Open an issue for a person to review.

Build a small MCP server after the weekly build is stable. Use a Cloudflare Worker.

| Tool | Access |
| --- | --- |
| `geo_db_status` | Read the latest release, its age, and the last run. |
| `geo_db_build_report` | Read the stage names, the check IDs, and the times of one run. |
| `geo_db_compare_releases` | Read the changes between two manifests. |
| `geo_db_source_status` | Read the upstream headers for the five fixed URLs. |
| `geo_db_start_build` | Start a build in `build` mode only. The server permits a small number each day. |

- The server requires authentication.
- The server does not return private diagnostics or benchmark records.
- The server has no tool to upload, publish, roll back, or delete.
- The xAI API does not support `require_approval`, thus the server must enforce each limit.

### D6. Owner decision: accuracy evidence for the first release

The publisher refuses each release until a reviewed benchmark passes.
The draft policy needs 100 samples and 20 networks for each address family.

This review compared the December 29 database with the public locations of connected RIPE Atlas anchors.

| Family | Anchors | Networks | Correct country | Within 50 km | Correct ASN |
| --- | --- | --- | --- | --- | --- |
| IPv4 | 1,049 | 802 | 94.5% | 72.2% | 99.9% |
| IPv6 | 971 | 724 | 93.2% | 71.3% | 99.8% |

**Do not publish these numbers.** The sample has limits:

- Most anchors are in data centers. The result does not describe home or mobile networks.
- We did not examine if DB-IP uses the same anchor data. If it does, the result is too high.

| Option | Result |
| --- | --- |
| A. Publish with the label "accuracy not measured" | It changes the contracts, the publisher checks, the public report, and the site text. |
| B. Make a benchmark from RIPE Atlas anchors | It needs an importer and an approved policy. The current contracts already accept this data. |
| C. Collect observations from users | The best evidence for home networks. It needs a retention policy and much more time. |

The owner selected option A for the first release on December 30, 2026. The policy field `accuracyStatus` controls the label.
Option B stays the goal. Do it when RIPE NCC answers.
The [location accuracy plan](./ACCURACY_VALIDATION_PLAN.md) gives the steps for option B.

**The recommendation before this decision: do B. Use A only if RIPE NCC refuses.**

- The RIPE Atlas terms require permission for commercial use. The owner decided on December 31, 2026 that this project is not commercial.
- Set `requireBaseline` to `false` for the first release. No previous release exists.
- The draft policy rejects an observation that is more than 30 days old. Import new data each month.
- The report must state that the sample contains data center networks.

### D7. Owner decision: other release conditions

- **License.** The owner decided on December 29, 2026 to include all three source licenses and to thank each source.
  - Each release includes the credits and the licenses of DB-IP, GeoNames, and IPtoASN.
  - DB-IP and GeoNames use CC BY 4.0. IPtoASN uses PDDL 1.0.
  - The home page, the footer, and the sources guide thank each source and link to it.
  - The owner selected CC BY 4.0 for the combined database. The notices file of each release and the sources guide state it.
- **Public links.** The geo-db site links to `github.com/jaredwray/geo-db`.
  The repository is private, thus a visitor gets a 404 page from these links until it is public.
- **GitHub plan.** The owner has GitHub Pro. It supports environment secrets for a private repository.

### D8. Use only GitHub Actions and Cloudflare

The owner made this decision on December 29, 2026. New work does not use Google Cloud or Docker.

The net.info API and its data are in `jaredwray/net.info`. They do not stop the geo-db launch.

## Work

An **[owner]** task needs account access or a decision. A **[code]** task needs a pull request.

### Now. Remove the workflows that we will not use

These workflows failed or never ran. A result that is always red hides a new fault.

- [x] **[code]** Remove `deploy-to-dev` and `deploy-to-prod`. They deploy only to Google Cloud.
- [x] **[code]** Remove `deploy-sites`. All 35 runs failed. The workflows in D4 replace it.
- [x] **[code]** Remove `build-upload-geoip-db`. It had 35 runs and no success. `geo-db-weekly-build` will replace it.
- [x] **[code]** Remove `geo-db-runtime`. It never ran, and it needs Docker and Google Cloud.
- [x] **[code]** Remove the hourly schedule from `geo-db-site`. It did not deploy.

This repository has these workflows: `tests`, `e2e`, `check-workflows`, `geo-db-weekly-build`, `deploy-geodb`, and `deploy-geodb-development`.

Exit: a merge to `main` has no failed workflow.

### Phase 0. Accounts and decisions

- [x] **[owner]** Register `geo-db.org`. The registration ends on December 29, 2027.
- [x] **[owner]** Add the `geo-db.org` zone to the Cloudflare account that has the R2 buckets.
- [x] **[owner]** At Namecheap, replace the name servers with the two name servers that Cloudflare gives.
- [x] **[owner]** Make sure that the GitHub plan supports environment secrets for a private repository.
- [x] **[owner]** Make a Cloudflare token that can deploy Workers and change Workers routes for this zone.
- [x] **[owner]** Set `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` as repository secrets. The two environments use them.
- [ ] **[owner]** Set "Always Use HTTPS" for the `geo-db.org` zone.
- [x] **[owner]** Make one R2 bucket, `geo-db`, without a jurisdiction.
- [x] **[owner]** Ask RIPE NCC for permission to publish aggregate accuracy results (D6).
- [x] **[code]** Credit and thank each source on the site. Link the site to the source code (D7).
- [x] **[owner]** Confirm CC BY 4.0 for the combined database (D7).
- [ ] **[owner]** Make the repository public before launch, or remove the links to it (D7).

### Phase 1. Put `dev.geo-db.org` online

This phase needs no data release. The site has an empty state.

- [x] **[code]** Add `deploy-geodb.yaml` and `deploy-geodb-development.yaml`.
- [x] **[code]** Put the two empty site configurations in the repository.
- [x] **[owner]** Complete the Cloudflare tasks in Phase 0. Then merge to `main`, or run `deploy-geodb-development` by hand.
- [x] **[code]** Tell search engines not to list the development site.
- [x] **[code]** Remove the nginx container and its check.

Exit: a merge to `main` changes `https://dev.geo-db.org`.

### Phase 2. Make one private build

- [x] **[code]** Add the `geo-db-weekly-build` workflow. It records the free disk of the runner before each build.
- [x] **[code]** Remove Docker from the build. The request keeps the commit, the lockfile hash, and the exporter hash.
- [x] **[code]** Remove the Google Cloud path in `infrastructure/geo-db` and the `cloud-run` executor.
- [x] **[code]** Put the settings in `packages/geoip-db/config/weekly-build.json`. They use one bucket, 6,144 MiB of memory, and 13 GiB of scratch.
- [x] **[code]** Set `weeklySlot` in `monitor.ts` to Tuesday at 14:17 UTC.
- [x] **[owner]** Make one R2 key that can read and write only the `geo-db` bucket.
- [x] **[owner]** Set `R2_ACCESS_KEY_ID` and `R2_SECRET_ACCESS_KEY` on the `production` environment.
- [x] Run the build in `build` mode. Record the time, the memory, the disk, and the file sizes in the progress log.

The first run ends with a warning because the draft policy and the empty benchmark have no approval. The stored files are the goal.

Exit: the bucket has all three files and the reports of one full build.

### Phase 3. Publish the first releases

- [x] **[owner]** Connect `download.geo-db.org` to the `geo-db` bucket.
- [ ] **[owner]** Add the cache rule in D3.
- [x] **[code]** Permit a first release with the label "accuracy not measured" (D6 option A).
- [x] **[code]** Set a short download name for each release file. The key contains the hash.
- [x] **[code]** Add the importer for D6 option B.
- [x] **[code]** Set the limits in the policy from the Phase 2 measurements. Set `publicationEnabled` to `true` in `weekly-build.json`.
- [x] **[owner]** Examine and approve the policy.
- [x] **[owner]** Make sure that Cloudflare does not send a challenge or a redirect on `download.geo-db.org`. The publisher downloads each file through this domain.
- [x] Run one manual `publish`. Download each file and check the hashes.
- [x] **[code]** Write `index.json` at each publication. Read it in a Worker on the two sites.
- [x] Make sure that `dev.geo-db.org` shows the first release without a deployment.
- [ ] Publish a second release. It tests the baseline comparison and the disk use.
- [ ] Do a rollback.

Exit: `dev.geo-db.org` shows two releases, and the rollback has a recorded result.

### Phase 4. Launch

- [ ] **[owner]** Publish the GitHub release `v0.2.0`. Check `https://geo-db.org` and each download.
- [x] **[code]** Add the Tuesday schedule to `geo-db-weekly-build`. Then the scheduled runs publish.
- [ ] **[code]** Send an alert when `geo-db-weekly-build` fails.

Exit: two consecutive weekly releases publish and appear on the site with no manual step.

### Phase 5. Operate

- [ ] **[code]** Add a Cloudflare Worker with a daily schedule. It sends an alert when `latest.json` is more than 8 days old.
- [ ] **[code]** Import new benchmark data each month. A person approves it.
- [x] **[code]** Use the previous DB-IP edition during the first UTC day of a month. DB-IP adds the new file during that day.
- [ ] **[code]** Report an old `Last-Modified` time for each source.
- [ ] Do the cancellation drill and the recovery drill.
- [x] **[code]** Remove the legacy commands `build:upload` and `upload:db`.
- [ ] **[code]** Remove the legacy command `build:candidate`.

### Phase 6. Agent

- [ ] **[code]** Add the MCP server in D5 to the Worker.
- [ ] **[owner]** Connect the Grok agent. Give it the read tools first.
- [ ] Enable `geo_db_start_build` after four weeks of correct reports.

The Worker alert does not use the agent. A failure of the agent must not hide a failure of the build.

## Risks

| Risk | Control |
| --- | --- |
| The `geo-db.org` registration ends. | Set automatic renewal at Namecheap. |
| The runner has too little free disk for the second release. | Measure in Phase 2. Remove unused runner software, or use a larger runner. |
| New source data contains a value that the parser rejects. This occurred three times in September. | Phase 2 finds these faults before publication. |
| RIPE Atlas stops the service or changes its terms. | Use D6 option A. |
| The benchmark becomes old and the weekly build fails. | Import new data each month. Send an alert before the limit. |
| The license of a source changes. | The agent reports it. A person decides. |

## Review record

The Fable model examined the first draft against the code on December 29, 2026.
We confirmed each accepted finding in the code.
The owner made the decisions in D3, D4, and D8 after this review.

| Finding | Result |
| --- | --- |
| A scratch volume of 10 GiB fails at the second release. | Accepted. The scratch setting is now 13 GiB. |
| D6 option A changes many files. | Accepted. The recommendation is now option B. The review recommended A before B. |
| The DB-IP fallback needs a schema change. | Accepted. The fallback is now in Phase 5. The schedule change is in Phase 2. |
| The move to GHCR needs permissions, a login, and a label change. | Not applicable now. The owner removed Docker from the plan. |
| The site configuration has a necessary order. | Accepted. See D4. |
| One settings variable cannot serve two bucket pairs. | Not applicable now. The owner selected one bucket. |
| The first draft omitted variables and key permissions. | Accepted. See Phase 0 and Phase 2. |

## Progress log

| Date | Change |
| --- | --- |
| 2026-12-29 | Wrote this plan. Built SQLite from the current sources with no error. |
| 2026-12-29 | The owner registered `geo-db.org`. |
| 2026-12-29 | The owner decided that the weekly build has its own workflow. |
| 2026-12-29 | Removed `deploy-to-dev`, `deploy-to-prod`, `deploy-sites`, `build-upload-geoip-db`, and `geo-db-runtime`. |
| 2026-12-29 | Added `deploy-geodb` and `deploy-geodb-development`. A dry run passed for each environment. |
| 2026-12-29 | The owner decided to stop the use of Docker and Google Cloud. |
| 2026-12-29 | The owner selected one R2 bucket and no staging. |
| 2026-12-29 | Added the source credits to the home page and the footer. The owner confirmed GitHub Pro. |
| 2026-12-29 | The owner selected CC BY 4.0 for the combined database. |
| 2026-12-29 | The owner completed the Cloudflare setup. `https://dev.geo-db.org` is online. |
| 2026-12-30 | Added `geo-db-weekly-build`. Removed Docker, Google Cloud, and the second bucket from the geo-db code. |
| 2026-12-30 | The owner decided that `download.geo-db.org` connects directly to the bucket. No Worker and no WAF rule are necessary. |
| 2026-12-30 | A full private build with real data passed on a local computer. The first try used too much memory. The exporter now has a limit of 2 GiB. |
| 2026-12-30 | The owner decided that a person starts `geo-db-weekly-build` by hand. Removed the schedule. |
| 2026-12-30 | Removed the MaxMind download from the test workflows. No test uses these files. |
| 2026-12-30 | The owner decided to move geo-db to its own repository, `jaredwray/geo-db`. |
| 2026-12-30 | Moved the code to `jaredwray/geo-db`. Removed the nginx container. |
| 2026-12-30 | Changed the names of the R2 secrets to `R2_ACCESS_KEY_ID` and `R2_SECRET_ACCESS_KEY`. |
| 2026-12-30 | The owner decided that the two Cloudflare secrets are repository secrets. |
| 2026-12-30 | The first deployment of `https://dev.geo-db.org` from this repository passed. |
| 2026-12-30 | The first GitHub build stopped before the download. The runner had 11 GiB of free disk and 7,931 MiB of memory. The build now removes unused runner software first. |
| 2026-12-30 | Decreased the peak disk use of the SQLite stage from 8.4 GiB to 4.7 GiB. |
| 2026-12-30 | The `tests` workflow now sends the coverage to Codecov. It also runs for each push to `main`. |
| 2026-12-30 | Prepared the first release, `v0.1.0`. The GitHub release starts the first deployment of `https://geo-db.org`. |
| 2026-12-30 | The first full build on a GitHub runner passed, release `2026-12-30.52838827526.1`. It used 60 minutes, 3,027 MiB of memory, and 6,912 MiB of scratch. The files are 138 MB (City), 14 MB (ASN), and 153 MB (SQLite). |
| 2026-12-30 | The first deployment of `https://geo-db.org` passed. It has no downloads. |
| 2026-12-30 | The owner selected D6 option A for the first release. The policy, the reports, and the site can now show "Accuracy not measured". |
| 2026-12-30 | The owner changed the MMDB database types to `geo-db-City` and `geo-db-ASN`. |
| 2026-12-30 | A build on the first UTC day of a month now uses the previous DB-IP edition. |
| 2026-12-30 | The owner approved the policy `release-validation-v1`. The build can now publish a release. |
| 2026-12-30 | The owner selected `index.json` for the site. A Worker shows each new release without a deployment. |
| 2026-12-31 | Published the first database, `2026-12-30.52866232350.1`. The three public files agree with their hashes. The development site showed the release without a deployment. |
| 2026-12-31 | The owner selected Cloudflare Web Analytics. The content policy permits its script, and the privacy page describes it. |
| 2026-12-31 | Prepared the release `v0.2.0`. The GitHub release deploys the new site to `https://geo-db.org`. |
| 2026-12-31 | The owner decided to start `geo-db-weekly-build` each Tuesday at 14:17 UTC. Added the schedule. |
| 2026-12-31 | Added the time zone and the postal code to the public release. The SQLite schema is 3. The SQLite gzip file grows by 16.2%. |
| 2026-12-31 | The owner approved the policy `release-validation-v2`. The limit for the growth of a file changed from 15% to 20%. |
| 2026-12-31 | The first build with a previous release stopped. The validation used 9.4 GiB of disk, and the budget was 9 GiB. The build now downloads the previous release after the export. The disk budget is 13 GiB. |
| 2026-12-31 | Added the RIPE Atlas importer. The owner asked the RIPE NCC for permission. The label stays until a release has a result. |
| 2026-12-31 | The owner added the WAF rule. Only `releases/`, `latest.json`, and `index.json` are public. |
| 2026-12-31 | The owner approved the accuracy claims and selected looser limits than the calculated minimum. Added the draft policy `release-validation-v3`. |
| 2026-12-31 | The owner decided to import new accuracy data in each weekly build. The owner approves the rules, and not each file. The import is off until the first measured release. |
| 2026-12-31 | The owner approved the minimum counts for each import. The [weekly build guide](./RELEASE_EXECUTION.md#weekly-benchmark-import) shows them. |
| 2026-12-31 | The owner decided that the RIPE Atlas terms do not require permission, because this project is not commercial. The message to the RIPE NCC was a courtesy. The weekly build now measures accuracy with the policy `release-validation-v3`. |
| 2026-12-31 | The place matcher now also uses the city without its district in parentheses, and the alternate names of populated places. On the December sources, the IPv4 addresses with a time zone increase from 71.9% to 98.1%. No previous match changes. The SQLite stage uses approximately 75 seconds and 0.5 GiB of disk more. |
| 2027-01-01 | Prepared the release `v0.3.0`. The GitHub release deploys the new site to `https://geo-db.org`. |
| 2027-01-02 | Prepared the release `v0.4.0`. It adds the comparison with other free databases to the site and to the weekly build. |
