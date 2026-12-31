---
title: Getting started with IP lookups
description: Download the City database, check the file and look up your first IP address with Node.js.
order: 1
---

Start with one file. You’ll download the City database, check your copy and look up an IP address on your computer.

Already use geo-db.org? See [formats and fields](../formats/) or [check for updates](../updates/).

## Choose a format

- **City MMDB** gives you a location estimate.
- **ASN MMDB** tells you which network announces the IP address.
- **SQLite** lets you query both datasets with SQL.

All three files support IPv4 and IPv6. For the Node.js example, you only need City MMDB.

## Verify the download

1. Go to [Downloads](../../#downloads).
2. Copy the link for **Download City MMDB**.
3. Expand **SHA-256 checksum** on the same card.
4. Replace the two placeholders below with the link and the checksum.
5. Run the commands in your project folder.

On Linux, use these commands. On macOS, replace `sha256sum --check -` with `shasum -a 256 -c`.

```sh
CITY_URL='COPY_CITY_DOWNLOAD_URL'
CITY_SHA256='COPY_CITY_SHA256'
curl --fail --location "$CITY_URL" --output city.mmdb
printf '%s  %s\n' "$CITY_SHA256" city.mmdb | sha256sum --check -
```

If the checksums differ, stop. Make sure the link and checksum came from the same release. Then download the file again.

## Run your first lookup

Run `pnpm add maxmind` in your Node.js project. Save this example as `lookup.mjs` in the same folder as `city.mmdb`.

```js
import maxmind from 'maxmind';

const city = await maxmind.open('./city.mmdb');
console.log(city.get('8.8.8.8'));
```

Run `node lookup.mjs` from that folder. Look for `country.iso_code` and `city.names.en`. You may get a country without a city, or no match at all. Leave unknown values blank.

## Find the network (optional)

Download ASN MMDB. Check the file against its own checksum. Save it as `asn.mmdb` in the same folder. Add these lines to `lookup.mjs` and run the example again.

```js
const asn = await maxmind.open('./asn.mmdb');
console.log(asn.get('8.8.8.8'));
```

Use a generic MMDB reader that supports `geo-db-City` and `geo-db-ASN` if you choose another language.

## Use SQLite instead

Save the SQLite download as `database.sqlite.gz`. Check the compressed file’s checksum before you decompress it. Then run these commands.

```sh
gzip -dc database.sqlite.gz > database.sqlite
sqlite3 -readonly database.sqlite 'PRAGMA integrity_check;'
sqlite3 -readonly database.sqlite \
  "SELECT key, value FROM release_metadata WHERE key = 'releaseId';"
```

The integrity check should return `ok`. Check that the release ID matches the one you chose. The [SQLite example](../formats/#look-up-an-ip-address-in-sqlite) shows how to look up an address.

## Update an app in production

Save the release ID and the SHA-256 checksums for the manifest and each file you use. Check the new files and open them before you switch versions. Keep the old files in case you need to switch back.
