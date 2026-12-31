---
title: How we check the data
description: Learn how we check the files, measure coverage and test location accuracy. See how we count a lookup with no result.
order: 3
---

**Coverage** tells you whether a lookup returns a result. **Accuracy** tells you how often that result is right. An IP address can have a city listed even when the city is wrong.

## What we check before publication

We check the source files, database formats and file integrity. We check that the MMDB exports agree with SQLite. We also check the compressed file, license notices and build records.

The website checks the report and its recorded hashes. It does not download the databases or repeat the private tests. [Check your file](../getting-started/#verify-the-download) against its SHA-256 checksum.

Look for the accuracy status in [All releases](../../reports/index.html). **Not measured** means we did not test those locations against an independent set of known locations. Tests with sample files can check the software. They cannot tell us how often real locations are correct.

## How we count missing results

**Example only.** Imagine a test with 100 addresses that have a known city. The database gets 80 right, gets 10 wrong and has no answer for 10.

It returns a city for 90% of the addresses and gets 80% right. The 10 missing answers still count.

Country, region, city, ASN and distance each have their own rules for which test cases count. Read the counts for eligible cases, matches and correct results beside each percentage.

## How to read a benchmark

Check which countries and networks the test includes. Look at the number of examples in each group. A result for one group may tell you very little about another.

Reports show totals for IPv4, IPv6, countries and network types. Each required group must meet its own limits for sample size, network count, accuracy and any drop in performance. Other groups may have no approved minimum. The report identifies those groups.

When we compare releases, we use the same cases and policy for both. The baseline checksum identifies the database we used for comparison. Without a comparison, you cannot tell whether accuracy changed.

## Where the known locations come from

We compare the database with [RIPE Atlas](https://atlas.ripe.net/) probes. These are small devices that volunteers and companies host. Each host tells RIPE Atlas where the device is.

We remove a probe if:

- its location came from an IP location database
- its location is disputed
- it answers too quickly to be where its host says it is
- we could not confirm its address in the last 24 hours

The test has limits. Europe has more probes than other regions, and few probes use mobile networks. RIPE Atlas does not give us city names, so we test the country and the distance instead. We test only the network types that hosts tell us.

## How we select test cases

We fix the test data and policy version before the test. Automatic rules check each observation for independence, age and uncertainty. A VPN, mobile network or shared connection can hide a device’s location.

We exclude the observations and networks we used to improve the database. We limit the number of cases per network. Reports show how many cases we received, kept and excluded, with reasons for exclusions. We omit IP addresses, private coordinates and links to private evidence.

## How we calculate confidence intervals

We group observations by ASN because addresses on one network can have related results. We use a deterministic bootstrap by ASN and report the 95% percentile interval. We need at least two eligible networks to calculate an interval.

The sample can still have selection bias. Results on different networks can also be related.

## How we compare distances

We calculate the great-circle distance between the two coordinates and add the uncertainty of the reference location. Distance percentiles cover only pairs with both coordinates. Check the pair count separately. These percentiles cannot give you an accuracy radius for a specific address.
