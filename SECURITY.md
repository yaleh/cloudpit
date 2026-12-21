# Security Policy

## Supported Versions

Cloudpit 3.x is the supported line; security fixes are published there and every release is
built from the default branch. Pre-rename builds (the upstream CloudCLI 2.x line) are not
supported by this fork.

| Version | Supported          |
| ------- | ------------------ |
| 3.x     | :white_check_mark: |
| < 3.0   | :x:                |

## Reporting a Vulnerability

Cloudpit uses **GitHub Private Vulnerability Reporting**. Open a report from this repository's
**Security** tab → **Report a vulnerability**. That channel is private to the maintainer and, if
you are a collaborator, to the maintainers you add.

- Do **not** open a public issue, discussion or pull request for a security problem.
- Do **not** paste real secrets into a report. Redact tokens, API keys, cookies, session IDs,
  home-directory paths and agent transcripts; reproduce with synthetic values instead.
- Include the affected version, the surface (web UI, API, WebSocket, MCP or electron), and the
  smallest reproduction you can share.

## Response Expectations

Best effort, in this order: acknowledgement within 7 days, an initial assessment within 14
days, and a fix or mitigation plan for confirmed reports as soon as it is practical. You will
be credited in the release notes if you want to be, and the report stays private until a fixed
release is published.

## Scope

In scope: Cloudpit's own server, web client, electron shell, MCP tools and release artifacts.
Out of scope: vulnerabilities in the coding agents Cloudpit launches, in the upstream
siteboon/claudecodeui code inherited by this fork, or in a deployment's own reverse proxy and
host configuration. Report those to their own maintainers.
