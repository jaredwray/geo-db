---
title: Updates & reporting problems
description: Check for new databases, select a release for your app or report a problem without sharing private data.
order: 5
---

We check our sources every week. Some sources change less often. We publish a new release only when it passes the required checks. If a check fails, the previous release stays available.

## Which release should I use?

Start with the current release on the [downloads page](../../#downloads). We may switch back to an earlier version if we find a problem. If we can’t load the list, we show the last available copy or a message.

## How do I check for updates automatically?

Read the [download index](https://download.geo-db.org/index.json). Match `currentReleaseId` to an entry in `releases`. That entry has the file URLs, sizes and SHA-256 checksums.

The newest entry comes first. It may differ from the current release. Ignore fields you don’t recognize. We may add fields later.

## Reproduce a result

Save the release ID and the checksums for the manifest and your file. To repeat a lookup, choose the same release from [All releases](../../reports/index.html). Check the file against the checksum you saved.

## Found a bug or a broken link?

[Open a GitHub issue](https://github.com/jaredwray/geo-db/issues). Tell us what happened, what you expected and which release you used. For a file problem, include its checksum.

## Is a location wrong?

We don’t have a private way to accept location corrections yet. GitHub issues are public. Please leave out personal IP addresses, private coordinates, passwords, tokens and private test data.
