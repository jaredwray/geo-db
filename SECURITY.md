# Security Policy

We take security seriously and work to keep this project up to date. If you discover a security vulnerability, please report it **privately** so we can investigate and ship a fix before the issue becomes public.

## Reporting a vulnerability

Please report security concerns by **email** — **do not open a public issue, pull request, or discussion** for security concerns:

**Email:** send the details to help@hyphen.ai. If the issue is urgent, include `[SECURITY]` in the subject line and we will respond as soon as possible.

When reporting, please include as much of the following as you can:

- A description of the vulnerability and its impact.
- Steps to reproduce, or a proof-of-concept.
- The affected version(s) and platform.
- Any suggested remediation, if you have one.

We will acknowledge receipt, work with you on a coordinated disclosure timeline, and credit you in the advisory once a fix is published unless you ask to remain anonymous.

## How this repository is secured

This repository follows the [defense-in-depth](https://github.com/jaredwray/agentic/blob/main/skills/security/defense-in-depth/SKILL.md) checklist. [DEFENSE_IN_DEPTH.md](./DEFENSE_IN_DEPTH.md) records the progress. These measures are in the repository:

- Each change to `main` uses a pull request. The checks `tests-node-24`, `e2e`, and `zizmor` are required. Only the owner can bypass a rule, and only in a pull request.
- Only an administrator can make a tag. A published release cannot change.
- Only actions from GitHub, verified creators, and an approved list can run.
- CI does not commit generated output.
- Each GitHub Action has a full commit SHA.
- The default workflow permission is `contents: read`.
- Socket Firewall Free examines each package install in CI.
- `zizmor` examines the workflows on each pull request.
- The lockfile is committed. CI installs with `--frozen-lockfile`.
- pnpm waits 7 days before it uses a new package version. It also blocks install scripts that are not in the list.
- `.github/CODEOWNERS` names an owner for the workflows and the scripts.
- pnpm stops an install if a new version has weaker trust evidence than an earlier version.
- Go examines each module against `go.sum`. The checksum database stays on.
- Socket examines each dependency change. Aikido scans each pull request.
- Cloud development environments install packages through Aikido Safe Chain.
- The Dev Container image has a digest.
