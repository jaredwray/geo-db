---
title: Getting started
order: 1
---

Choose a release, verify the file, and keep its version with your results. Downloads appear only after a release passes the required source, export, integrity and quality checks.

## Choose a format

- **City MMDB** serves location estimates in applications that use an MMDB reader.
- **ASN MMDB** answers network ownership questions independently of location coverage.
- **SQLite (gzip)** contains canonical location and ASN ranges, release metadata and source provenance. Decompress it before opening.

Each format includes its applicable IPv4 and IPv6 records. A missing location does not imply a missing ASN, or the reverse.

## Verify the download

Copy the download URL and SHA-256 from the same release page. For example, on Linux:

```sh
CITY_URL='COPY_CITY_DOWNLOAD_URL'
CITY_SHA256='COPY_CITY_SHA256'
curl --fail --location "$CITY_URL" --output city.mmdb
printf '%s  %s\n' "$CITY_SHA256" city.mmdb | sha256sum --check -
```

On macOS, use `shasum -a 256 -c` for the final check. Stop if the checksum differs. Do not use a successful HTTP response as proof that you received the intended database.

For SQLite, verify the compressed file's checksum first, then decompress it:

```sh
gzip -dc database.sqlite.gz > database.sqlite
sqlite3 -readonly database.sqlite 'PRAGMA integrity_check;'
sqlite3 -readonly database.sqlite \
  "SELECT key, value FROM release_metadata WHERE key = 'releaseId';"
```

The expected integrity result is `ok`. Check that the release ID matches the page you selected. The uncompressed candidate checksum is recorded separately in the release manifest.

## Make a first lookup

Use a generic MMDB reader for the branded `NetInfo-City` and `NetInfo-ASN` database types. With the `maxmind` Node.js reader in your own application:

```js
import maxmind from 'maxmind';

const city = await maxmind.open('./city.mmdb');
const asn = await maxmind.open('./asn.mmdb');
console.log(city.get('8.8.8.8'));
console.log(asn.get('8.8.8.8'));
```

This illustrates the reader interface, not a guaranteed result for that address. Preserve a missing lookup and omitted fields as unknown. See [formats and fields](../formats/) before mapping records into an existing application.

## Keep your deployment reproducible

Store the release ID, manifest SHA-256 and artifact SHA-256 with your application configuration. Verify and open a new database before switching readers. Keep the prior verified files for rollback. A website's latest release changing should not silently change the database used by an already deployed application.
