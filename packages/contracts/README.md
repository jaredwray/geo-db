# Shared contracts

Private workspace package `@geo-db/contracts` exports Zod schemas and inferred TypeScript types directly from TypeScript. It has no cloud clients, credentials, filesystem access, or provider calls. Builder, verifier, and site tests use the same JSON fixtures via `@geo-db/contracts/fixtures/*.json`.

All fixtures are synthetic. Documentation-range IPs, invented places, placeholder hashes, and `.example.invalid` URLs are examples, not downloadable releases or accuracy evidence. The observation's one-day retention is a test value, not an approved collection policy.

```ts
import { releaseBundleSchema } from '@geo-db/contracts';
import manifest from '@geo-db/contracts/fixtures/complete-release.json';
import report from '@geo-db/contracts/fixtures/passing-report.json';

const release = releaseBundleSchema.parse({ manifest, report });
```

| Contract | Meaning |
|---|---|
| Candidate / published manifest | Candidates may omit artifacts and contain blocked sources. Published manifests require City MMDB, ASN MMDB, compressed SQLite, notices, and a passing report reference, all under the same release prefix. |
| Release bundle | Validates the report's release, policy, and benchmark identity against the manifest. |
| Canonical location / ASN | Independent inclusive ranges: fixed-width lowercase hexadecimal endpoints, 8 digits for IPv4 and 32 for IPv6. ASN registration country is separate from physical location. |
| Verification report | Coverage and country/region/city counts remain separate; required check outcomes determine pass, fail, or incomplete. No required checks means incomplete. |
| Independent benchmark / quality policy | Private reviewed observations, network/time holdouts, evidence permission/uncertainty, and versioned calibrated segment floors. Synthetic fixtures cannot establish production accuracy. |
| Observation / contribution / review / override | Private records link consent, dataset version, retention, evidence, provider judgments, human decisions, and expiring correction scope. Model agreement alone does not authorize a change. |
| Page register | Every page a site has published, by path, with a redirect target for each retired one. `keepPublishedPages` checks a build's pages against it, failing when a registered page is missing or a new page is unregistered, and returns the redirect pages to write. The site uses it, so a published page stays published. |

Canonical unknown fields use `null`; zero latitude/longitude is valid and must not be treated as missing. Every populated canonical location field needs source provenance. ISO country codes are checked for two-letter uppercase syntax; the builder must validate actual assigned codes. Object generations are decimal strings to avoid JavaScript integer precision loss. IPv6 endpoints must never be converted to JavaScript numbers.

The original contracts use `schemaVersion: "1"` and reject unknown properties. Breaking shape or semantic changes require a new version and explicit migration; do not silently reinterpret archived records. Legacy verifier reports remain in their existing format until P05 adds an adapter or migration. The R2 release contracts below introduce version 2 explicitly.

Schemas establish data shape and local consistency, not publication authority. P04 must pin real source editions, verify downloaded bytes, resolve provenance references, and enforce the [source policy](../../docs/SOURCE_POLICY.md). P05 must calculate the checks from a reviewed benchmark and policy, including sample sufficiency, freshness, and regressions; callers cannot establish quality merely by declaring checks passed. P06 must verify actual artifact hashes, sizes, object generations, and permitted public contents before promotion. URL declarations do not verify object identity or access policy. P11 must authenticate reviewers, check linked decisions and evidence permissions, enforce retention, and validate override scope before applying changes.

Run `pnpm test` from the repository root for lint, typechecks, consumer compatibility, and four 100% coverage thresholds. The fixtures support website development before real release artifacts exist.

The database release pipeline adds explicit version 2 contracts in `src/release-v2.ts`. Version 1 remains available for existing consumers. R2 artifacts use opaque ETags and full-file SHA-256 instead of numeric object generations. `releaseRequestSchema` freezes the workflow identity and build configuration; `r2ReleaseBundleSchema` requires a passing report for the exact request, sources, candidate, exported files, benchmark, and policy. `latestReleaseSchema` names an immutable manifest and records publication/rollback identity. These schemas validate declared metadata; the publisher must verify the stored bytes and enforce conditional writes.

The `*-v2.json` fixtures are synthetic, including every hash, counter, source, and report.

`quality.ts` adds version-1 independent benchmark and policy inputs. See the [benchmark review and reporting guide](../../docs/QUALITY_BENCHMARK.md) for intake, snapshot pins, scoring, public reports, and remaining release integration. The quality fixtures contain invented observations, reviews, and thresholds; production evidence and policy approval must come from the designated review process.

`release-validation.ts` adds version-1 composite validation policies, frozen configuration, and trusted build measurements. The E2 validator produces the existing version-2 report and binds detailed evidence through a required digest check, preserving the V2 shape. See [complete local validation](../../docs/RELEASE_VALIDATION.md) for calculated gates and the publisher's remaining responsibilities.
