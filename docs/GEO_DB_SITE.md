# geo-db.org site — H2

`packages/geo-db-site` builds a static Docula 3.0.0 website around H1's [verified release reports](./PUBLIC_RELEASE_REPORTS.md). The home page contains downloads, sizes and hashes from the selected manifest. The version archive keeps every release the site has published: once published, a page stays published (see [Published pages](#published-pages)). Seven guides cover first lookups, field mappings, benchmark methodology, a comparison with other free databases, source credits, updates/corrections and privacy/use. Cross-product navigation links net.info and Hyphen AI.

The site has two small scripts. One is for motion on the home page, and one is for the [theme](#theme). It has no geolocation requests. The theme choice is its only cookie. Cloudflare adds [Web Analytics](#web-analytics) to each page. A Cloudflare Worker adds the [current release](#current-release) to the static pages. The build can also read public metadata. The database artifacts themselves are not downloaded by the website builder; readers must verify downloaded bytes, and database publication still requires F2's complete artifact read-back. HTTPS origin configuration and manifest pins provide the trust boundary; a digest discovered from the same origin is an integrity binding, not an independent signature.

## Build and configuration

From the repository root, after installing the workspace dependencies through the required package-manager protections:

```sh
pnpm --filter @geo-db/geo-db-site build
# Explicit operator-owned config and private output parent:
pnpm --filter @geo-db/geo-db-site build /absolute/site-config.json /absolute/site-output
```

The default `config/empty.json` uses `https://geo-db.org/` for canonical URLs and makes no release requests. It produces a useful guide/empty-download site without pretending synthetic data is a production release.

Example configuration for a site that is already deployed (replace the illustrative origin with the approved one):

```json
{
  "schemaVersion": "1",
  "siteUrl": "https://geo-db.org/",
  "origin": "https://downloads.example/",
  "publishedSite": "https://geo-db.org/",
  "discoverLatest": true,
  "fallback": null,
  "archive": []
}
```

For the first deployment, set `publishedSite` to `null`. That build may also name a `fallback` pin, such as `{ "releaseId": "2026-09-20.123456789.1", "manifestSha256": "<64 lowercase hexadecimal characters>" }`, to use if latest discovery fails. Once a snapshot is deployed, set `publishedSite` to it and remove the fallback.

All three URLs must be public HTTPS base URLs without credentials, query or fragment, ending in `/`. The site URL may include plain directory segments for previews. The origin is an approved **public download endpoint**, not an R2 S3 endpoint or a private bucket. The builder does not need cloud or R2 credentials. Operator configuration is trusted: URLs are not an untrusted HTTP request parameter, and the CLI does not enforce network-level public-IP restrictions. Do not pass arbitrary user-supplied origins to it.

`publishedSite` names the deployed site this build continues. The build reads its `snapshot.json` and `releases.json`, uncached, without redirects and up to 8 MiB each, and requires `releases.json` to be the file `snapshot.json` inventories, so both come from one deployment. Every release that `releases.json` lists must verify again from the origin and keeps its page; the build fails rather than drop any `.html` page that `snapshot.json` lists. A published site that cannot be read, or a published release that no longer verifies, stops the build, and the deployed site stays as it is. A published site that lists releases needs `origin` to verify them.

`archive` adds exact `{releaseId, manifestSha256}` pins for releases the published site does not list, for example when building the first deployment or rebuilding a lost site. It has no size limit. Every archive entry must verify before a new snapshot is created. A fallback may also appear there with the identical digest. Do not rebind an existing release ID to a different manifest; a published release whose pin conflicts with an archive entry stops the build. The builder never lists a bucket, and it takes only pins from the published site, verifying each one. The latest, pinned or fallback current release is included in this snapshot's archive, and every later build that continues the site keeps it.

| Configuration/outcome | Site state | Downloads |
|---|---|---|
| No releases, discovery off | `empty` | None |
| Archive pins only | `archive` | On individual retained release pages |
| Discovery off, explicit fallback pin | `pinned` | That verified pin, labelled pinned |
| Latest pointer and referenced metadata pass verification | `latest` | The release named by the pointer |
| Latest unavailable/invalid, configured fallback verifies (first deployment only) | `fallback` | Labelled previous verified release; no fabricated latest publication time |
| Latest unavailable/invalid while continuing a published site | Build fails | The deployed site stays as it is |
| Published site unreadable, a published release fails to verify, or a published page would be dropped | Build fails | The deployed site stays as it is |
| Required archive, fallback, renderer, page register or cleanup fails | Build fails | Earlier completed snapshots stay untouched |

Latest discovery uses an uncached, nonredirecting, bounded `latest.json` request and the shared v2 schema. It verifies the pinned manifest and H1's complete public report bindings, checks matching release order and publication time, and honors an explicit rollback pointer even when the archive has a newer release. A failed candidate is not retained as an archive entry. Without a fallback, discovery failure aborts. A build that continues a published site takes no fallback: a failed check never replaces the published current release with an older one. Metadata cleanup failure also aborts rather than being treated as a reason to publish a fallback.

All states display when metadata was checked. For a build with release settings, “Latest” means latest verified **at build time**. The Worker replaces this release when `index.json` exists.

## Current release

The publisher writes `https://download.geo-db.org/index.json` after each publication and each rollback.
The list has the current release, each published release, and the URL, size, and SHA-256 of each file.
`releaseIndexSchema` in `packages/contracts` defines the format. A reader must ignore fields that it does not know.

The Worker in `packages/geo-db-site/src/worker` reads this list for each page. A new release appears immediately, without a deployment.

| Path | Content from the Worker |
|---|---|
| `/` | The static home page with the current release and its downloads |
| `/docs/compare/` | The comparison guide with the results of the current release, and its `comparison.json` |
| `/reports/` | The list of all releases |
| `/reports/releases/<releaseId>.<manifestSha256>/` | The report of one release, and its `report.json` |

All other paths are static files. `/releases.json` and `/reports/index.json` describe only the deployed build. Use `index.json` to find releases.

The Worker has these rules:

- The list cannot select a different server. Each URL must be in the directory of its release at `RELEASE_ORIGIN`.
- The home page and the release list trust `index.json`. The publisher verified each file before it wrote the list.
- The Worker verifies the metadata of a release against the manifest hash before it shows the report. It keeps the verified page for one hour.
- The comparison guide uses `releases/<releaseId>/comparison.json`. If the current release has no such file, it uses one of the four releases before it.
- If no comparison exists or a read fails, the guide shows the static results of the site build.
- If the list does not exist, the static pages say that no release exists.
- If a read fails, the Worker uses the last good list for a maximum of seven days. Each Cloudflare location has its own copy.
- Without a good list, the home page says that the release list is not available. The report pages return HTTP 503.

`config/development.json` and `config/production.json` have no release settings, because the Worker reads the releases.
A deployment thus does not need a published release. The e2e tests run the Worker in the Cloudflare runtime.

## Web analytics

The owner selected Cloudflare Web Analytics on December 31, 2026. The automatic setup in the Cloudflare dashboard adds the script to each page of the two sites. The build does not add it.

- The script comes from `https://static.cloudflareinsights.com`. It sends its data to `/cdn-cgi/rum` on the site.
- The policy thus has this server in `script-src`, and has `connect-src 'self'`.
- The policy is in three files: `packages/site-host/src/sites.ts`, `head.hbs`, and `packages/geoip-db/src/reporting/render.ts`. Change the three together. A browser test finds a page that blocks the script.
- Do not add `no-transform` to `Cache-Control`. Cloudflare then does not add the script.
- `content/docs/privacy.md` tells visitors which data the script sends. Change it if the setup changes.

## Design and motion

CSS does the continuous motion. `src/client.ts` does the motion that needs a script:

- A visitor can turn the globe by hand. A scroll also turns it.
- Each section comes into view when the visitor scrolls to it.
- A light goes with the pointer across the cells.

Only the home page has this script, and it is complete without the script. The build removes the types from `src/client.ts` and writes `site.js`. The policy permits script files from the site and from Cloudflare Web Analytics only. Thus a browser refuses a script in a page and a script from a different server. `site.js` makes no request.

- `content/public/site.css` has the design of the home page and the guides. `content/public/theme.css` has the theme control of all pages. `reportStyle` in `packages/geoip-db/src/reporting/render.ts` has the design of the report pages. Change the two together.
- `src/globe.ts` makes the globe. The globe turns without the script. Its facets are flat images in a CSS 3D scene. The browser paints each facet one time and then turns the scene.
- The build writes the positions of the facets to `globe.css`, because the policy also refuses inline styles.
- The [comparison command](./QUALITY_BENCHMARK.md#compare-geo-db-with-other-free-databases) makes `results/comparison.json`. `src/compare.ts` puts these results in the static comparison guide. The Worker replaces them with the results of the [current release](#current-release). The bars are SVG images, because the policy refuses inline styles.
- The land data in `src/land.ts` comes from Natural Earth (public domain). The arcs and the places on the globe are an illustration. They do not show release data.
- Each data source has one color. The globe, the pipeline, and the source credits use the same color.
- The Geist fonts are in `content/public/fonts`, with their license. The policy permits fonts from the site only (`font-src 'self'`).

These rules keep the motion accessible:

- If the visitor asks the system for less motion, the globe does not move and the other motion stops.
- The **Pause motion** control stops all continuous motion.
- In these two conditions, the script adds no motion of its own. A visitor can still turn the globe by hand.
- Without the script, all text is visible.

`social.png` is the preview image for links. `social.svg` is its source. Install the Geist font before you change it to PNG.

## Theme

A control in the header of each page selects the light theme, the dark theme, or the theme of the system. The system theme is the default.

- A change sets the cookie `theme` to `light`, `dark`, or `system` for one year. Before the first change, the site sets no cookie.
- `src/theme-client.ts` reads the cookie and sets `data-theme` on the root element. The build writes it to `theme.js`.
- `theme.js` is not a module, because a module starts after the first paint. The visitor would then see the incorrect colors for a moment.
- Each color in `site.css` and `reportStyle` uses `light-dark()`. `theme.css` changes only `color-scheme`.
- Without the script, the control is hidden and the system selects the theme.
- Print always uses the light colors.

## Snapshot boundary and reproducibility

Use an operator-owned private output parent whose ancestors cannot be modified by other users. This is a prerequisite, not an ownership/ACL check performed by the CLI. The CLI creates a missing parent with mode 0700; it does not repair permissions of an existing directory. Inputs, templates, metadata scratch and generated output initially live under a unique `.site-*` staging directory.

After verification and Docula rendering, scratch inputs are removed. `snapshot.json` inventories every other public regular file with SHA-256 and byte count. The CLI prints `{path, snapshotSha256, state, current, checkedAt}` only after creating a non-replacing `site.<snapshotSha256>` directory symlink to the completed public tree. Competing identical builds have one winner; an existing destination is not overwritten. Cleanup errors remain visible alongside primary failures. Failed cleanup may require operator removal of private scratch, but cannot install a new snapshot.

Copy the **contents of the returned directory** with symlink dereferencing. Never host the output parent or blindly upload its `.site-*` children. Inventory hashes identify the generated bytes; repeat builds can differ because check times and Docula outputs can change. Retain the receipt, exact configuration, commit, lockfile, static artifact and final container digest together. The hashes detect corruption when compared with a trusted receipt; they are not signatures.

`releases.json` records discovery state and the selected pin. Each release path is relative to that JSON file's directory. `reports/index.json` exposes the same releases with paths relative to `/reports/`. Per-release `report.json` contains H1's public allowlisted aggregate evidence. No private observations, database binaries, source archives or credentials enter the site tree. Report URLs contain both release ID and manifest digest; HTML at these URLs can still change with a renderer update, so the supplied host requires cache revalidation instead of declaring every report asset immutable.

## Published pages

A page the site has published stays published. A later build may regenerate a page at the same address, but never removes one:

- **Release pages** stay because each build verifies again every release the published site lists. Their URLs contain the release ID and manifest digest, so a release page's address never changes.
- **Every other page**, from the guides to the release index, is listed in [`src/pages.ts`](../packages/geo-db-site/src/pages.ts). The build fails if a listed page is not generated or a generated page is not listed, so deleting a guide's Markdown file cannot remove its page. To rename or retire a page, move its path to `redirects`, naming the page that replaces it. The build writes a redirect page at the old path: an instant `meta refresh` with a canonical link and a visible link, which works on any static host. The sitemap leaves redirect pages out. Never delete an entry.
- **The published site** has the final say: with `publishedSite` set, the build fails rather than drop any `.html` page that the deployed `snapshot.json` lists, redirect pages included.

`pnpm test` checks the register offline against a real Docula build. The published-site check needs the deployed site, so it runs in configured builds.

## CI and refresh

The `tests` workflow runs the site tests for each pull request. The [e2e workflow](../.github/workflows/e2e.yml) runs the Chromium and axe accessibility checks. Both use synthetic releases and need no credentials.

## Workers deployment

Two workflows publish a completed snapshot to Cloudflare Workers.
`deploy-geodb-development` deploys `https://dev.geo-db.org` after a push to `main`.
`deploy-geodb` deploys `https://geo-db.org` after a published release.
`config/development.json` and `config/production.json` configure the two builds.

Before enabling refresh, approve the public origin and retained pins, run latest/unavailable/corrupt-origin drills in staging, and connect successful artifacts to the chosen host's promotion process. Alert on failed refreshes, prolonged fallback, and a deployed `checkedAt` older than the agreed freshness budget. The six-hour website freshness target is provisional and separate from the eight-day database publication alarm. Monitor the deployed snapshot independently: successful artifact builds alone cannot prove the site was updated.

## Hosting and rollback

Cloudflare Workers hosts the static files. The `deploy-geodb-development` workflow deploys `main` to `https://dev.geo-db.org`. The `deploy-geodb` workflow deploys a release tag to `https://geo-db.org`.

The `prepare` command of `packages/site-host` copies the built site and writes the response headers. It stops if a page contains a script that is not `/site.js` or `/theme.js`.

To roll back the site, start `deploy-geodb` by hand and select an older release tag. The Worker of that tag reads the current `index.json`. Tag `v0.1.0` has no Worker. A database rollback is a separate operation. See [release publication](./RELEASE_PUBLICATION.md).

## Verification and remaining gates

Run `pnpm test` at the root and `pnpm --filter @geo-db/geo-db-site e2e` with Playwright Chromium installed. The site's test commands compile the pinned Go exporter before constructing real synthetic SQLite/MMDB fixtures through the existing validator and report verifier. Production site builds need no exporter. Browser checks cover desktop/mobile, light/dark, print palette, latest/pinned/fallback/empty states, local links, no horizontal overflow, keyboard access, no-JavaScript navigation and axe WCAG checks. They do not establish production accuracy or fully replace manual accessibility review.

See the [launch plan](./GEO_DB_LAUNCH_PLAN.md) for the remaining work.
