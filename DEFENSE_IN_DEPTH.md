# Defense in Depth

Tracking against https://github.com/jaredwray/agentic/blob/main/skills/security/defense-in-depth/SKILL.md.

Profile: Node (pnpm), Go · publishes nothing · private

## 1. Security docs
- [x] `SECURITY.md` present — contact info + "How this repository is secured" summary — PR #3
- [x] `DEFENSE_IN_DEPTH.md` present (this file) — PR #3

## 2. CODEOWNERS and cloud bootstrap
- [x] `.github/CODEOWNERS` covers `/.github/`, `/.vscode/`, `/.cursor/`, `/.devcontainer/`, `/.claude/`, `/.codex/`, `/scripts/` with owners the maintainer names — verified 2026-12-30
- [x] Codespaces, Cursor Cloud Agents, and Claude Code on the web bootstrap Aikido Safe Chain via scripts/setup-cloud-environment.sh (--ci shims, frozen lockfile); Claude Code runs it from `.claude/hooks/session-start.sh` (web sessions only, install log on stderr, 600s timeout) and `.gitignore` keeps `.claude/settings.json` and `.claude/hooks/` tracked — PR #10
- [x] Codex cloud environments use Manual setup with `bash ./scripts/setup-cloud-environment.sh` as the setup and maintenance script (manual) — confirmed by the maintainer 2026-12-30
- [x] Claude Code on the web environments allow `malware-list.aikido.dev` (Custom network access plus the default package-manager list) (manual) — confirmed by the maintainer 2026-12-30
- [x] Dev Container `image` pinned by digest (`name:<tag>@sha256:<digest>`; not a floating tag) — verified 2026-12-30

## 3. Dependencies
- [x] No `.github/dependabot.yml`; other dependency-update tools (if any) open PRs only — never auto-merge — verified 2026-12-30

### Node (pnpm)
- [x] `packageManager: pnpm@11.3+` pinned in `package.json` — verified 2026-12-30
- [x] 7-day cooldown: `minimumReleaseAge: 10080`, `minimumReleaseAgeStrict: true`, `minimumReleaseAgeIgnoreMissingTime: false`; no first-party `minimumReleaseAgeExclude` — verified 2026-12-30
- [x] `trustPolicy: no-downgrade`; no first-party `trustPolicyExclude` — verified 2026-12-30
- [x] Lifecycle scripts blocked: `strictDepBuilds: true`, `dangerouslyAllowAllBuilds: false`, `allowBuilds: {}` baseline — PR #4
- [x] `blockExoticSubdeps: true` — verified 2026-12-30
- [x] Lockfile committed; CI installs with `pnpm install --frozen-lockfile` — verified 2026-12-30

### Go
- [x] `go.sum` committed for every module; no workflow, script, or tracked env file sets `-mod=mod`, as a flag or in `GOFLAGS` — verified 2026-12-30
- [x] Checksum database and module proxy left on: no `GOSUMDB=off`, `GOINSECURE`, or `GOPROXY=direct` in workflows, scripts, or tracked env files; `GOPRIVATE` / `GONOSUMDB` name only first-party private module paths — verified 2026-12-30
- [x] Every `go install` and `go run` of a remote module names an exact version, never `@latest` — verified 2026-12-30

## 4. GitHub Actions
- [x] `permissions: contents: read` (or `{}` + per-job grants) on every workflow — verified 2026-12-30
- [x] No `contents: write` except jobs whose purpose is mutating the repo (GitHub Release, Changesets version PR); generated output is a workflow artifact, never committed back from CI — verified 2026-12-30
- [x] Every action pinned to a full commit SHA (`npx actions-up`) — verified 2026-12-30
- [x] Every job installs Socket Firewall (`SocketDev/action` SHA-pinned, `firewall-version` pinned); every package install the firewall supports runs with the `sfw` prefix — verified 2026-12-30
- [x] `.github/workflows/check-workflows.yaml` lints workflows with zizmor on every PR — verified 2026-12-30
- [x] Workflow `name:` and job `name:` contain no spaces (kebab-case) so they can be set as required status checks — verified 2026-12-30
- [x] `persist-credentials: false` on checkouts that don't push — verified 2026-12-30
- [x] No `pull_request_target` on workflows that run untrusted PR code — verified 2026-12-30
- [x] Artifact-publishing workflows restore no dependency or build cache (setup-action caching off) to prevent cache poisoning — verified 2026-12-30
- [x] No registry publish tokens (or other registry credentials) in Actions secrets — confirmed by the maintainer 2026-12-30

## 6. Security tooling
- [x] Aikido runs on every build — verified 2026-12-30
- [x] Socket reviews every PR that changes dependencies — verified 2026-12-30

## 7. Repository lockdown
- [x] Phishing-resistant 2FA (passkeys / hardware keys) on the GitHub account and every package-registry account that can publish (manual) — confirmed by the maintainer 2026-12-30
- [x] Recovery codes stored offline in a password manager (manual) — confirmed by the maintainer 2026-12-30
- [x] `lockdown-repo.sh` applied by a repo admin (never committed to this repo); `--check` with `--required-checks` and `--allowed-actions` passes (PRs required on the default branch, merges blocked unless required status checks pass, tag ruleset, immutable releases, read-only workflow tokens, Actions allowlist, Dependabot disabled) — verified 2026-12-30
