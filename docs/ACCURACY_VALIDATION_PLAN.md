# Location accuracy plan

This plan completes option B of decision D6 in the [launch plan](./GEO_DB_LAUNCH_PLAN.md#d6-owner-decision-accuracy-evidence-for-the-first-release).
Its goal is to measure location accuracy for each release.
Then the site can remove this text: "We did not measure location accuracy for this release."

## Summary

- The code to measure accuracy exists. The evaluator, the policy, the reports, and the site label are complete.
- Each weekly build imports independent test data from RIPE Atlas.
- The site removes the text without a code change when a release has the status `measured`.
- RIPE Atlas has sufficient data for a first benchmark. It includes home networks.
- The benchmark needs a private location. The WAF rule gives it.

Do not delete the text before a release has a result. The text is correct for the current release.

## What we will claim

| Claim | Decision |
| --- | --- |
| Correct country | Yes. |
| Distance to the known location: within 50 km and within 100 km | Yes. |
| Correct network (ASN) | Yes. |
| Correct city name or region name | No. RIPE Atlas does not give a city name for each probe. |
| Accuracy for mobile networks | No minimum. The sample is too small. The report shows the result. |
| Accuracy for all internet users | No. The sample is not a random sample. |

Show the result for home networks before the total. Data centers are the largest group in the total.

## Test data

### Sources

| Source | Decision | Reason |
| --- | --- | --- |
| RIPE Atlas probes and anchors | Use first | A host sets each location. The terms require permission only for commercial use. This project is not commercial. |
| Observations from net.info users, with consent | Use second | We own this evidence. The contracts exist. It needs a retention policy. |
| UNICEF Giga school connections | Examine | It has many mobile networks. We must first confirm access and the license. |
| Geofeeds and cloud address lists | Do not use | DB-IP asks operators to send geofeeds. The test can compare the source with itself. |
| MaxMind, IP2Location, and other databases | Do not use | They are estimates. Their licenses also have limits. We [compare them with Geo DB](./QUALITY_BENCHMARK.md#compare-geo-db-with-other-free-databases), but they are not test data. |

### Sample size

We ran the importer on December 31, 2026. The API returned 15,040 probes.
The table uses the filters below and a maximum of five addresses for each network.

| Group | Addresses | Networks | Sufficient? |
| --- | --- | --- | --- |
| All | 4,426 | 1,966 | Yes |
| IPv4 | 2,760 | 1,877 | Yes |
| IPv6 | 1,666 | 1,256 | Yes |
| Home | 1,541 | 684 | Yes |
| Data center | 2,448 | 1,175 | Yes |
| Office and academic | 331 | 237 | Yes, for a report |
| Mobile | 106 | 60 | No, not for a minimum |

### Filters

The importer applies these filters before the review. The evaluator cannot find a location that came from a GeoIP database, thus the importer must remove it.

1. Keep only public, connected probes that have an address, an ASN, and coordinates.
2. Remove each probe with the tag `system-auto-geoip-city` or `system-auto-geoip-country`.
   - RIPE Atlas set these locations from a GeoIP database. Thus they are not independent.
   - On the count date, 2,218 probes had the city tag and 433 probes had the country tag.
3. Remove each probe with the tag `system-geoloc-disputed`. On the count date, 109 probes had it.
4. Remove each probe that cannot be at its stated location.
   - Each probe asks the DNS servers E-root and F-root for their name. The name contains the airport code of the site.
   - Compare the round-trip time with the speed of light in fiber. Permit 100 km for the distance from the site to the airport.
   - Remove a probe that has no such answer from the last 24 hours. We cannot check its location.
   - [A 2024 study](https://arxiv.org/html/2409.19109v2) found that 1.5% of the probes fail this test. Half of them were more than 1,000 miles from the stated location.
5. Set the network type from the tags of the host.
   - `home` becomes `residential`.
   - `datacentre`, and each anchor, becomes `hosting`.
   - `office` and `academic` become `institutional`.
   - `mobile`, `lte`, `4g`, and `5g` become `mobile`.
   - A VPN tag becomes `vpn`. The tag `ipv6-tunnel` does the same for the IPv6 address only. No tag, or tags that disagree, becomes `unknown`. The evaluator excludes these two types.
6. Set the uncertainty to 5 km. RIPE Atlas moves each location by a maximum of 1 km. The host can also make a small error.
7. Set the region and the city to `null`.
8. Keep an address only if a measurement came from it in the last 24 hours. The list of probes can contain an old address.
9. Keep one probe for a shared address. If the locations are more than 10 km apart, remove all of them.

### Independence test

DB-IP can copy the locations of RIPE Atlas probes, because they are public. Then the result is too high.
Do this test before the approval of the first policy:

1. Take the probes that filter 4 removes. Their stated locations are false.
2. Look up their addresses in the database.
3. Count how many results are within 50 km of the false location.

The command `quality:test-independence` does these steps. It also gives the count for large errors of 500 km or more.
Use the count for large errors first. A small error can agree with the database by chance.

If many results agree with a false location, DB-IP possibly copies this data. Do not publish a result from this source.
If few results agree, record the count in the calibration file. The test decreases the risk but does not prove independence.

## Policy

The owner approved these proposals on December 31, 2026. The owner approves the final values after the calibration.

| Setting | Proposal | Reason |
| --- | --- | --- |
| `accuracyStatus` | `measured` | It removes the text from the site. |
| Required segments | All, IPv4, IPv6, residential, hosting | The sample is sufficient for each one. |
| `minSamples` and `minNetworks` | 500 and 200 | The smallest required group has three times this size. |
| Minimum rates | `lookup`, `country`, `within50km`, `within100km` | These are the claims in this plan. |
| `maxSamplesPerNetwork` | 5 | One large network cannot control the result. |
| `maxObservationAgeDays` | 45 | An address can move to a different user. Each build imports new data, thus this limit applies only if the import fails. |
| `requireBaseline` | `false` for the first measured release, then `true` | The first run establishes the comparison. |

Calculate each minimum from the current public release, before the candidate exists:

1. Run `quality:report` with the current release and the new benchmark. The command can read its SQLite schema.
2. For each required segment and metric, find the lower end of the 95% interval.
3. Round it down to a full percent. This value is the minimum.
4. Permit a maximum drop of 2 points for `country` and 4 points for the distance metrics.
5. Record the inputs, the results, and the independence test in a calibration file.

The first calculation used release `2026-12-30.52866232350.1` and eight different samples. The owner then selected looser limits:

| Group | Country | Within 50 km | Within 100 km |
| --- | --- | --- | --- |
| Home | 96% | 57% | 66% |
| Data center | 92% | 67% | 71% |
| IPv4 | 94% | 62% | 69% |
| IPv6 | 92% | 62% | 68% |
| All | 94% | 63% | 69% |

The minimum for `lookup` is 99% in each group. With 100%, one missing address stops a release.
These values are in `release-validation-policy-v3.json`. The settings of the weekly build use this policy.

A minimum finds a release that is worse than usual. It does not state that the database is good.

**A failed check stops the publication.** This is also true for a benchmark that is too old.
Thus each build imports new data. It shows a warning when it uses earlier data.

## Privacy

The benchmark contains IP addresses and approximate home locations. It must not be public.

- Without the WAF rule, `download.geo-db.org` makes the full bucket readable. Do not remove the rule.
- The build copies the benchmark to `runs/<release-id>/inputs/`. The file `runs/<release-id>/execution.json` gives its exact key.
- Thus the WAF rule in [D3](./GEO_DB_LAUNCH_PLAN.md#d3-use-one-bucket-and-downloadgeo-dborg) must be active **before** the first upload of a benchmark. The owner added it on December 31, 2026.
- Do not commit a benchmark to the repository. Commit only its key, hash, and size in `weekly-build.json`.
- The public report has only totals. It has no IP address and no location.

## Work

An **[owner]** task needs account access or a decision. A **[code]** task needs a pull request.

### Step 1. Permission and privacy

- [x] **[owner]** Send the message below to `atlas@ripe.net`. The owner sent it on December 31, 2026.
- [x] **[owner]** Decide if the project needs permission. The owner decided on December 31, 2026 that it does not, because the project is not commercial. The message was a courtesy.
- [x] **[owner]** Add the WAF rule. A test on December 31, 2026 found that files in `runs/` return 403 and release files return 200.
- [x] **[owner]** Approve the claims and the policy proposals in this plan. The owner approved them on December 31, 2026.

> We publish geo-db.org, a free IP location database with the license CC BY 4.0. A company sponsors the project.
> We want to compare each release with the public locations of RIPE Atlas probes and anchors.
> We will publish only totals, for example the percentage of correct countries for each network type.
> We will not publish probe data, IP addresses, or locations. We will not use the data to improve the database.
> We will credit RIPE Atlas. Do you permit this use? Which credit text do you prefer?

Exit: the benchmark location is private.

### Step 2. Importer

- [x] **[code]** Add `quality:import-atlas`. It downloads the probes, saves the source files, applies the filters, and writes a benchmark file.
- [x] **[code]** Write a private summary. It gives the count for each filter, network type, and country.
- [x] **[code]** Add the independence test.
- [x] **[code]** Use synthetic probes in the tests. Do not put real probe data in the repository.

The importer writes each record as `pending` and `restricted`. The evaluator does not score such a record.
The command `quality:approve-benchmark` records the approval of the owner for the full file.
The weekly build does not use this command. The owner approves the import rules one time. See step 6.
See the [benchmark guide](./QUALITY_BENCHMARK.md#import-ripe-atlas-records) for the commands.
The current contracts and the evaluator need no change.

Exit: `quality:report` gives a result for the current public release with a real benchmark.

### Step 3. Calibration

- [x] **[code]** Run a trial calibration and the independence test. The results are private.
- [x] **[code]** Add `release-validation-policy-v3.json` with the new limits and the status `pending`.
- [x] **[code]** Write the calibration file. Put its hash in the policy. The file has no rates, because no release has a result.
- [x] **[owner]** Approve the import rules and the policy. The merge of the pull request for step 5 confirms the approval.

Exit: an approved policy has the status `measured`.

### Step 4. Site text

The home page and the report must be on the production site to show the results.

- [x] **[code]** Home page: show one line and a link to the results for a measured release.
- [x] **[code]** Release report: show home networks first. Show "Not tested" for a metric without data. Put the countries in one table.
- [x] **[code]** Method page and sources page: add the text below in the pull request for step 5.

The home page and the report use the status of the release. Thus the first two changes do not show before a measured release.
The method page and the sources page are the same for each release. Their new text is not true before a release has a result. Thus deploy the production site after the first measured release.

**Method page.** Add this text before "How we select test cases":

> ## Where the known locations come from
>
> We compare the database with [RIPE Atlas](https://atlas.ripe.net/) probes. These are small devices that volunteers and companies host. Each host tells RIPE Atlas where the device is.
>
> We remove a probe if:
>
> - its location came from an IP location database
> - its location is disputed
> - it answers too quickly to be where its host says it is
> - we could not confirm its address in the last 24 hours
>
> The test has limits. Europe has more probes than other regions, and few probes use mobile networks. RIPE Atlas does not give us city names, so we test the country and the distance instead. We test only the network types that hosts tell us.

**Sources page.** Add this text after "IPtoASN":

> ### RIPE Atlas
>
> We use RIPE Atlas probe locations to test accuracy. The database does not contain them, and we do not use them to improve it.

If the RIPE NCC prefers a different credit text, use it.

### Step 5. First measured release

- [x] **[code]** Add the text for the method page and the sources page from step 4.
- [x] **[code]** Put the import rules and the pin of the new policy in `weekly-build.json`.
- [ ] Run the workflow in `build` mode. Read the report.
- [ ] Run the workflow in `publish` mode.
- [ ] Make sure that the home page does not show the old text.

Earlier releases keep the label "Not measured" in the archive. We did not measure them, and their reports do not change.

Exit: `https://geo-db.org` shows a measured release.

### Step 6. Operation

- [x] **[code]** Import new data in each weekly build. See the [weekly build guide](./RELEASE_EXECUTION.md#weekly-benchmark-import). Step 5 starts it.
- [x] **[code]** Compare each import with the rules. Use the last good import if there is a problem, and show a warning.
- [x] **[code]** If the build and the previous release are below the same minimum, tell the reader to examine the benchmark first.
- [ ] **[code]** Set `requireBaseline` to `true` after the first measured release.
- [ ] **[owner]** Decide if net.info asks users to share a location for this test. Approve the retention policy first.

## If RIPE Atlas is not available

Keep the text on the site. Start with these two sources:

1. Ask net.info users to confirm or correct their location, with consent. This source includes home and mobile networks.
2. Rent small servers in known data centers for a short time. This source is quick, but it covers only data centers.

A `measured` policy needs sufficient samples in each required segment. Servers alone are not sufficient for a claim about home networks.

## Risks

| Risk | Control |
| --- | --- |
| DB-IP copies RIPE Atlas locations. | Do the independence test. Add net.info observations later. |
| The sample has too many probes from Europe and from technical users. | State this limit beside the result. Show the result for each country. |
| A host moves a probe and does not change its location. | Use filters 3 and 4. Import new data in each build. |
| The import fails and stops the weekly release. | Use the last good import for 43 days. Show a warning in the workflow. |
| No person examines each import. | Compare the counts with the approved rules. Save each benchmark in the private part of the bucket. |
| A person uses the result as a promise for one address. | Keep the text about estimates on the site. |

## Sources for this plan

- [RIPE Atlas terms, version 3.5](https://www.ripe.net/about-us/legal/ripe-atlas-service-terms-and-conditions/), article 4.5: commercial use needs prior permission.
- [DB-IP questions and answers](https://db-ip.com/faq.php): DB-IP accepts geofeeds. The Lite files have lower accuracy than the paid files.
- [Trust, But Verify, Operator-Reported Geolocation](https://arxiv.org/html/2409.19109v2): the errors in RIPE Atlas locations.
- [Lost in the Prefix](https://arxiv.org/abs/2605.21937): a 2026 test of DB-IP Lite with RIPE Atlas and UNICEF Giga data.
- [RIPE Atlas Measurements and Geolocation Providers](https://arxiv.org/abs/2610.27318): a provider can copy the public probe locations.
