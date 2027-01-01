# geo-db

Free IP geolocation databases with the evidence attached. The website is [geo-db.org](https://geo-db.org).

The current release is `v0.3.0`. The site shows each new database without a deployment.

## Packages

| Package | Contents |
| --- | --- |
| [packages/geoip-db](./packages/geoip-db) | Builds, checks, and publishes the City and ASN databases |
| [packages/geo-db-site](./packages/geo-db-site) | The website: downloads, quality reports, and guides |
| [packages/contracts](./packages/contracts) | The data and release contracts |
| [packages/site-host](./packages/site-host) | Deploys the website to Cloudflare Workers |

## Development

Install these tools:

- Node.js, with the version in `.nvmrc`
- pnpm
- Go 1.26.12

Then run these commands:

```sh
pnpm install --frozen-lockfile
pnpm test
```

`pnpm test` runs the lint, the type checks, and all tests with 100% coverage.

## Workflows

| Workflow | Start | Result |
| --- | --- | --- |
| `tests` | A pull request, a push to `main`, or by hand | Runs the tests and sends the coverage to Codecov |
| `e2e`, `check-workflows` | A pull request | Checks the change |
| `geo-db-weekly-build` | Each Tuesday at 14:17 UTC, or by hand | Builds the databases and saves them in the `geo-db` bucket. A scheduled run also publishes them |
| `deploy-geodb-development` | A push to `main`, or by hand | Deploys https://dev.geo-db.org |
| `deploy-geodb` | A published GitHub release, or by hand with a release tag | Deploys https://geo-db.org |

Set these secrets on GitHub:

| Secret | Location | Used by |
| --- | --- | --- |
| `CLOUDFLARE_API_TOKEN` | Repository | The two site deployments |
| `CLOUDFLARE_ACCOUNT_ID` | Repository | The two site deployments and the weekly build |
| `R2_ACCESS_KEY_ID` | `production` environment | The weekly build |
| `R2_SECRET_ACCESS_KEY` | `production` environment | The weekly build |
| `CODECOV_TOKEN` | Repository | The coverage upload in `tests` |

Do not set the Cloudflare secrets on an environment. An environment secret replaces the repository secret with the same name.

The [launch plan](./docs/GEO_DB_LAUNCH_PLAN.md) tracks the remaining work. The [weekly build guide](./docs/RELEASE_EXECUTION.md) describes the build.

## Data sources

Thank you to the projects that make this database possible:

- [IP Geolocation by DB-IP](https://db-ip.com), CC BY 4.0
- [GeoNames](https://www.geonames.org/), CC BY 4.0
- [IPtoASN](https://iptoasn.com/), PDDL 1.0

The combined database uses CC BY 4.0. The [sources guide](./packages/geo-db-site/content/docs/sources.md) gives the credits and the terms.
