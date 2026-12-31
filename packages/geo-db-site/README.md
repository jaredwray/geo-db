# geo-db.org

Docula site for versioned SQLite/MMDB downloads, source attribution and verified release evidence. The default build is offline and advertises no production downloads.

```sh
pnpm --filter @geo-db/geo-db-site build
pnpm --filter @geo-db/geo-db-site test
pnpm --filter @geo-db/geo-db-site e2e
```

The build prints a JSON receipt containing the completed static directory and its snapshot digest. Serve or copy **that directory only**, not its staging parent. Tests use synthetic databases; browser tests require Playwright Chromium and the repository's pinned Go toolchain. Root `pnpm test` remains the required repository check.

See the [operator guide](../../docs/GEO_DB_SITE.md) for release discovery, explicit pins, published pages, hosting, refresh, rollback and deployment prerequisites. No database credentials are required. The site works without browser JavaScript, but some of the motion and the [theme control](../../docs/GEO_DB_SITE.md#theme) need it; see [design and motion](../../docs/GEO_DB_SITE.md#design-and-motion).

The `deploy-geodb-development` workflow deploys `main` to `https://dev.geo-db.org`.
The `deploy-geodb` workflow deploys a published release to `https://geo-db.org`.
`config/development.json` and `config/production.json` configure the two builds.
