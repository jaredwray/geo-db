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

These measures are in the repository:

- CI does not commit generated output.
- Each GitHub Action has a full commit SHA.
- The default workflow permission is `contents: read`.
- Socket Firewall Free examines each package install in CI.
- `zizmor` examines the workflows on each pull request.
- The lockfile is committed. CI installs with `--frozen-lockfile`.
- pnpm waits 7 days before it uses a new package version. It also blocks install scripts that are not in the list.
- `.github/CODEOWNERS` names an owner for the workflows and the scripts.
- Cloud development environments install packages through Aikido Safe Chain.
