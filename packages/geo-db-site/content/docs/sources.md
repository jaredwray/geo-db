---
title: Sources & licenses
description: See how to credit Geo DB, DB-IP, GeoNames and IPtoASN when you use or share a database.
order: 5
---

## Can I use this in a commercial app?

Yes. You can use, adapt and share the Geo DB database under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Credit [Geo DB](https://geo-db.org/) and the required data sources. Link to the license. Say what you changed. Keep the notices that came with your release.

## How do I credit the data?

Open your [release report](../../reports/index.html). Select **License notices** to see the sources, licenses and changes for that version.

Credit **DB-IP** and **GeoNames**. For a web app, include [IP Geolocation by DB-IP](https://db-ip.com/) on each page that uses or displays DB-IP results. This snippet covers the DB-IP link only.

```html
<a href="https://db-ip.com/">IP Geolocation by DB-IP</a>
```

Credit for **IPtoASN** is optional. We include it to thank Frank Denis for his work.

Do not imply that the original authors endorse your use. Do not add restrictions that the license prohibits. See the [CC BY 4.0 terms](https://creativecommons.org/licenses/by/4.0/legalcode). The software license for the project does not replace the data licenses.

## Source contributions

| Source | What it provides | License |
| --- | --- | --- |
| [DB-IP City Lite](https://db-ip.com/db/download/ip-to-city-lite) | IP ranges and location estimates | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) |
| [GeoNames](https://www.geonames.org/) | Place names, IDs and time zones | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) |
| [GeoNames postal codes](https://download.geonames.org/export/zip/) | Postal codes for estimates | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) |
| [IPtoASN](https://iptoasn.com/) | IPv4 and IPv6 ranges, network numbers and organizations | [PDDL 1.0](https://opendatacommons.org/licenses/pddl/1-0/) |

## How we prepare the data

### DB-IP City Lite

We normalize the IP ranges, remove unsupported addresses and match places with GeoNames. City Lite has less coverage and lower accuracy than the full DB-IP product. A change of file format cannot fix those limits.

The [DB-IP FAQ](https://db-ip.com/faq.php) explains how you can share free downloads under their license. Paid downloads have different terms. Their standard terms prohibit redistribution or full access for third parties.

### GeoNames

We use the [GeoNames gazetteer](https://download.geonames.org/export/dump/readme.txt) to distinguish places with the same name. A match alone cannot confirm the location of an IP address.

With SQLite schema 3, we use the time zone of the matched place. We estimate the nearest postal code in the same country. The [postal code file](https://download.geonames.org/export/zip/readme.txt) covers about 120 countries. Some countries have partial codes only. Schema 2 has no time zones or postal codes.

### IPtoASN

We build network ranges separately from location ranges. A network’s registration country can differ from the country where a device connects.

### RIPE Atlas

We use [RIPE Atlas](https://atlas.ripe.net/) probe locations to test accuracy. The database does not contain them, and we do not use them to improve it.

## Credits and sponsorship

Each release report lists the source editions, dates, checksums, credits and changes. Use the notices for your version when you share the data.

Thanks to DB-IP, the [GeoNames community](https://www.geonames.org/about.html) and IPtoASN for their work. [Hyphen AI](https://hyphen.ai) sponsors Geo DB.
