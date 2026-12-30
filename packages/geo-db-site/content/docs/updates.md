---
title: Updates & corrections
order: 5
---

The build pipeline is designed for weekly releases from freshly checked upstream files. A new public release requires every required validation gate to pass. A failed build keeps the previous published release available.

A release's source editions and publication time are shown with its downloads. Use the archive to check actual update history. Once a release is published here, it stays in the archive and its page stays at the same address, verified again by every site build. Guides are not removed either: if one is renamed, its old address redirects to the new page.

## Latest, pinned and fallback releases

The website checks discovery during its build and displays the metadata-check time. It does not poll for updates in your browser. A deployment therefore remains a snapshot until the next successful site build is hosted.

- **Latest verified release** means the configured publisher's discovery record and its referenced public metadata were verified during that build. A deliberate publisher rollback can select an older release.
- **Pinned release** means a specific manifest digest was selected without latest discovery.
- **Previous verified release** means discovery failed and a separately configured fallback was reverified. It is explicitly not labelled latest. This can happen only before the site's first deployment.

Once the site is deployed, a build whose latest check fails produces no new snapshot, so the deployed site, with its current release, stays as it is; an older release never replaces it because a check failed. The archive lists exact version pins, each verified during the build; it is not a listing of every file in the download bucket.

## Reproduce a result

Keep the release ID and manifest checksum alongside your artifact checksum. Dates alone do not identify exact bytes. The release page records the code, configuration, container and source digests needed to trace a build.

## Report a problem

For a software bug, broken guide or reproducibility issue, use the [project issue tracker](https://github.com/jaredwray/geo-db/issues). Include the release ID, relevant file checksum and a description of the behavior. Do not put personal IP addresses, exact private coordinates, credentials or private benchmark evidence in a public issue.

A private geolocation-correction intake is not available on this site yet. Until a reviewed submission channel exists, do not upload personal observation data through the public issue tracker.
