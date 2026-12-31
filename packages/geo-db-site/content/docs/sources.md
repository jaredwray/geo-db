---
title: Sources & licenses
order: 4
---

geo-db.org builds on the work of people who make useful geographic and network data available to everyone. We are grateful to the teams and contributors behind DB-IP, GeoNames and IPtoASN. Their work gives us the foundation to build a database whose origins can be inspected, whose releases can be reproduced, and whose quality can be measured.

Every release page records the actual source editions, retrieval and freshness-check times, SHA-256 hashes, attribution, license links and transformations. Keep the release's notices with redistributed files. The project's software license does not replace the licenses of its upstream data.

## Licenses in each release

The geo-db.org database uses the [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) license. You can use it, change it, and share it, also in a commercial product. Give credit to geo-db.org, and keep the credits of the sources.

Each release includes the credits and the licenses of all three sources. Each source keeps its own license.

- DB-IP City Lite and GeoNames use CC BY 4.0. You must keep their credits when you share the data.
- IPtoASN uses PDDL 1.0. It does not require a credit. We give one because the work deserves it.

## Source contributions

| Source | Contribution | Upstream license |
|---|---|---|
| [DB-IP City Lite](https://db-ip.com/db/download/ip-to-city-lite) | Base location ranges and estimates | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) |
| [GeoNames](https://www.geonames.org/) | Matched place identities, administrative names and time zones | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) |
| [GeoNames postal codes](https://download.geonames.org/export/zip/) | Estimated postal codes | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) |
| [IPtoASN](https://iptoasn.com/) | Separate IPv4 and IPv6 ASN ranges and organization data | [PDDL 1.0](https://opendatacommons.org/licenses/pddl/1-0/) |

These are the intended public inputs. The manifest and notices for the release you download identify the exact included versions and applicable terms. Upstream editions change at different intervals, so a fresh weekly build may legitimately retain a source edition after checking it again.

### DB-IP City Lite: the location foundation

DB-IP City Lite supplies IP ranges with estimated countries, regions, cities and coordinates. We normalize those ranges, exclude unsupported address space and match supported places against GeoNames. DB-IP describes Lite as a monthly subset with reduced coverage and accuracy; processing it into our formats does not remove those limitations. See the [City Lite download and license information](https://db-ip.com/db/download/ip-to-city-lite).

Thank you to DB-IP for making this starting point available under an open license. We retain the credit [IP Geolocation by DB-IP](https://db-ip.com/). DB-IP's terms require web applications to link back to DB-IP on pages that display or use results from the data; keep that requirement in mind when building with a release.

DB-IP's [redistribution FAQ](https://db-ip.com/faq.php) explicitly permits redistribution of its free downloads, including commercial use, subject to the license. That covers the City Lite input our public builder selects and permits adaptations such as SQLite and MMDB exports when the attribution and other conditions are met. Its standard paid-download terms prohibit redistribution or giving third parties full access; a paid database cannot be substituted into these public releases on the same basis. Other included sources retain their own terms.

### GeoNames: giving places a shared identity

The GeoNames gazetteer helps us associate supported location records with place identifiers and administrative names. A place name can have multiple spellings or refer to several places; a matched identity makes the result easier to interpret and trace. A match does not independently prove that an IP address is located there.

The [gazetteer documentation](https://download.geonames.org/export/dump/readme.txt) identifies its license as CC BY 4.0. We credit GeoNames and describe our normalization and matching in release notices. Thank you to the GeoNames community for maintaining and improving this shared reference, and for allowing other projects to build on it.

A matched place also gives the time zone of a record. The time zone is an estimate, because the location is an estimate.

GeoNames also publishes a [postal code file](https://download.geonames.org/export/zip/readme.txt) with the CC BY 4.0 license. We use the nearest postal code in the same country as an estimate. The file includes approximately 120 countries. For some countries, it has only the first part of each code.

### IPtoASN: understanding the network

[IPtoASN](https://iptoasn.com/), maintained by Frank Denis, provides IPv4 and IPv6 ranges associated with autonomous system numbers and network descriptions. We build these ranges separately from location ranges so network ownership information does not overwrite a location estimate. A network's registration country is not evidence of a device's physical country.

IPtoASN publishes its data under the [Public Domain Dedication and License, PDDL 1.0](https://opendatacommons.org/licenses/pddl/1-0/). That dedication does not require attribution, but we keep the source credit, snapshot identity and transformation notes for traceability and to recognize the work. Thank you for keeping this network reference openly available.

## Preserve provenance

CC BY 4.0 permits sharing and adaptation, including commercial use, subject to its terms. Preserve appropriate source credit, link the license, and identify changes; do not suggest that the original creators endorse your use or add restrictions that the license prohibits. Read the [CC BY 4.0 summary and legal code](https://creativecommons.org/licenses/by/4.0/) alongside the notices for your release.

The builder normalizes source records, matches place identities, removes unsupported address space and retains intentional gaps. SQLite records the supported field provenance. Source agreement alone is not independent evidence that an estimated location is correct.

Releases with SQLite schema 2 do not contain time zones or postal codes. We do not use time zone boundary data. Private diagnostic providers and raw benchmark observations are not public release sources.

## Attribution and sponsorship

Open data takes continuing work: collecting records, maintaining downloads, reviewing corrections and keeping place and network information useful as the world changes. We thank DB-IP, the GeoNames community and IPtoASN for sharing that work, and everyone who takes the time to report an incorrect location. geo-db.org would not have the same foundation without those contributions.

We carry those credits into each release so the people and projects behind the data remain visible when it is downloaded and reused. [GeoNames accepts donations](https://www.geonames.org/about.html). You can also support these projects by visiting their sites, following their contribution guidance, reporting issues with useful evidence, and preserving their credits in your own applications.

[Hyphen AI](https://hyphen.ai) sponsors geo-db.org. That support helps us build and maintain the project; it does not replace upstream attribution or imply that a source endorses the resulting database.

Consult the notices accompanying your chosen release for its terms and attribution requirements. If required source permission or notices are missing, the release must remain unpublished.
