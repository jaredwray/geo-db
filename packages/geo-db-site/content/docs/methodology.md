---
title: Quality & methodology
order: 3
---

Coverage asks whether a database represents an address or field. Accuracy asks whether a prediction agrees with reviewed evidence. A large database can have poor accuracy; a high benchmark score can still leave important groups unvalidated.

## Look for the accuracy label

Each release report says if a benchmark measured the accuracy of that release. The label "Accuracy not measured" means that we do not know how often its locations are correct. Such a release passed the source, format, and integrity checks only.

The sections below about samples, intervals, and distances apply to releases with a measured accuracy.

## Read the sample before the score

Per-release reports show supplied and selected observations, every exclusion reason, observation counts and network counts. Public reports contain aggregates, not raw IP addresses, private coordinates or evidence links.

Evaluation uses a frozen benchmark and a versioned policy. Observations must satisfy the configured review, independence, permitted-use, time and uncertainty rules. Build observations and their networks are excluded from evaluation. Samples are capped per network to limit concentration.

Synthetic tests check that the software behaves correctly. They do not establish production accuracy. No production benchmark result is advertised when a reviewed release is unavailable.

## Keep improvement and evaluation separate

1. **Review the evidence.** Check the permission, the time, and the uncertainty of each observation. A VPN, a shared exit, or a mobile network can hide the location of a public IP address. One report cannot prove the location of a full address range.
2. **Separate improvement from evaluation.** Use some observations to improve the data. Use other observations to test it. The evaluator excludes each network that the build used, for IPv4 and IPv6.
3. **Compare the same evidence.** Use the same benchmark and quality policy for the candidate and the previous release. A better result in one group must not hide a failed check in a different group.
4. **Publish the totals.** Release reports show sample sizes, exclusions, limits, and measured changes. They do not show IP addresses or device coordinates.

A candidate must pass all required release checks before publication. We do not make claims about production accuracy now. First we need a reviewed benchmark of real locations and approved quality limits. Until then, each release has the label "Accuracy not measured".

## Missing predictions count

Missing predictions remain in eligible denominators. Country, region, city, ASN and distance metrics have their own eligibility rules. Read the correct, eligible and found counts alongside every percentage.

The reports include overall, IPv4/IPv6, country and network-type segments. Required segments must pass the approved sample, network, accuracy and regression thresholds. Descriptive segments without an approved floor are labelled accordingly; a global pass does not validate every population.

## Uncertainty and distance

Confidence intervals use deterministic ASN-cluster bootstrap sampling with percentile 95% bounds. An interval is produced only when at least two eligible networks are present. Grouping by ASN reduces one source of dependence, but selection bias and correlations across networks can remain.

Distance checks use great-circle centre distance plus the observation's uncertainty. Distance percentiles use paired coordinates only, so read their count separately from the full sample. They are not accuracy radii for individual addresses.

## Compare the same observations

When a baseline is supplied, candidate and baseline columns evaluate the same selected observations. The baseline digest identifies the compared database. Without a baseline, the report explicitly says so; an absent comparison is not a zero regression.

## What verification establishes

Required release checks bind the source set, canonical SQLite, MMDB exports, compressed SQLite, notices, validation evidence and build measurements to one release. Website builds verify the public metadata and its recorded hashes. They do not download the database files or rerun the private benchmark.

After downloading a file, verify its advertised SHA-256 yourself. A passing report describes the recorded checks and, if there is one, the reviewed sample; it does not guarantee a household location or population-wide accuracy.
