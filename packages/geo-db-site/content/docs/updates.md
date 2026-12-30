---
title: Updates & corrections
order: 5
---

The build pipeline is designed for weekly releases from freshly checked upstream files. A new public release requires every required validation gate to pass. A failed build keeps the previous published release available.

A release's source editions and publication time are shown with its downloads. Use the archive to check actual update history. Once a release is published here, it stays in the archive and its page stays at the same address. Guides are not removed either: if one is renamed, its old address redirects to the new page.

## Latest release and archive

The website shows a new release approximately five minutes after we publish it. Your browser does not check for updates. Load the page again to see a new release.

- **Latest verified release** is the current release that we selected. We verified its files before we published it. If a release has a problem, we can select an older one.
- The archive lists each release that we published. It is not a list of every file in the download bucket.

If the website cannot read the release list, it shows the last good list or says that the list is not available.

## Find new releases with a program

Read [`index.json`](https://download.geo-db.org/index.json). `currentReleaseId` names the current release. `releases` starts with the newest release and gives the URL, size and SHA-256 of each file. Ignore fields that you do not know, because we can add fields.

## Reproduce a result

Keep the release ID and manifest checksum alongside your artifact checksum. Dates alone do not identify exact bytes. The release page records the code, configuration, container and source digests needed to trace a build.

## Report a problem

For a software bug, broken guide or reproducibility issue, use the [project issue tracker](https://github.com/jaredwray/geo-db/issues). Include the release ID, relevant file checksum and a description of the behavior. Do not put personal IP addresses, exact private coordinates, credentials or private benchmark evidence in a public issue.

A private geolocation-correction intake is not available on this site yet. Until a reviewed submission channel exists, do not upload personal observation data through the public issue tracker.
