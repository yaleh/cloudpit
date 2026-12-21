# Documentation

`docs/` holds two different kinds of material, for two different readers:

- **Product documentation** — stable pages for people who use or operate Cloudpit. Start with the five groups below: user, admin, reference, development.
- **Development records** — dated notes produced while building the product: proposals, plans, evidence, experiments and analysis. They are internal records, not product documentation.

This file is the single entry point. The repository [README](../README.md) links here, and every page in the groups below is one click away. Documentation is plain Markdown on purpose — there is no static-site generator to install or run.

## Reading order

1. **Using Cloudpit** — [Getting started](./user/getting-started.md), then [Workspace and sessions](./user/workspace-and-sessions.md).
2. **Self-hosting an instance** — [Deployment](./admin/deployment.md), [Auth and access](./admin/auth-and-access.md), [Data and backup](./admin/data-and-backup.md).
3. **Integrating with it** — [Configuration](./reference/configuration.md), [Providers](./reference/providers.md), [API](./reference/api.md).
4. **Changing the code** — [How these docs are built and checked](./development/docs.md), then the [chat runtime architecture](./architecture/README.md).
5. **Asking why something is the way it is** — the [internal records](#internal-records) at the end of this page.

## User guide

For people who use Cloudpit day to day. Each page follows the same shape: what the feature is, how to use it, common questions, and related pages.

| Page | Covers |
| --- | --- |
| [Getting started](./user/getting-started.md) | Install, first launch, and the onboarding wizard |
| [Workspace and sessions](./user/workspace-and-sessions.md) | Projects, sessions, and switching between workspaces |
| [Chat and composer](./user/chat-and-composer.md) | Sending messages, the composer, attachments, and reply suggestions |
| [Providers and models](./user/providers-and-models.md) | Choosing a coding agent, models, and model endpoints |
| [Resident sessions](./user/resident-sessions.md) | Keeping a session running between turns |
| [Voice](./user/voice.md) | Voice input, recognition settings, and the realtime session |
| [Workspace tabs](./user/workspace-tabs.md) | Cockpit, Quay, Architecture, and the other workspace surfaces |
| [Cockpit](./user/cockpit.md) | The attention and status view for running work |
| [Quay](./user/quay.md) | The task board, its states, and how work is driven |
| [Architecture](./user/architecture.md) | Reading the architecture view |
| [Settings and diagnostics](./user/settings-and-diagnostics.md) | Settings tabs, logs, and health checks |
| [Mobile and desktop](./user/mobile-and-desktop.md) | Layout differences between phone and desktop |
| [Screenshot gallery](./user/screenshots.md) | Every product screenshot used in these guides |

## Admin and operations

For self-hosters. These pages cover a deployment from an empty environment to a working instance; they are not a second copy of the `operations/` notes.

| Page | Covers |
| --- | --- |
| [Deployment](./admin/deployment.md) | Requirements, install, systemd, and reverse proxy |
| [Auth and access](./admin/auth-and-access.md) | Accounts, passwords, sessions, and remote access |
| [Data and backup](./admin/data-and-backup.md) | Where state lives, what to back up, and migration boundaries |
| [Diagnostics](./admin/diagnostics.md) | Logs, health endpoints, and what to collect before reporting |
| [Upgrading](./admin/upgrading.md) | Upgrade steps, release notes, and rollback |

The [operations notes](./operations/) directory contains usable operational notes (for example [the isolated acceptance environment](./operations/isolated-acceptance-environment.md)) alongside one-off experiment records; the stable, maintained administration pages live in `admin/` above. The [nginx subpath template](./nginx-subpath-template.conf) is the reverse-proxy configuration those notes refer to.

## Reference

Stable facts read from the code and configuration surface.

| Page | Covers |
| --- | --- |
| [Configuration](./reference/configuration.md) | Environment variables, settings files, and defaults |
| [Providers](./reference/providers.md) | The supported coding agents and their capability matrix |
| [API](./reference/api.md) | REST and WebSocket entry points |

## Development

- [How these docs are built and checked](./development/docs.md) — screenshot regeneration, link and fact checks, translation sync, and the release checklist.
- [Chat runtime architecture](./architecture/README.md) — **stable technical documentation** for the transport, streaming, handoff, message store, scrolling, tool view, and session-ownership subsystems. Subsystems with their own documents: [Cockpit attention](./architecture/cockpit-attention/README.md) and the [fact contract](./architecture/knowledge-application/FACT-CONTRACT.md).
- [Adding a coding agent](./coding-agent-integration-guide.md) — the extension path for a new provider runtime.
- [Contributing](../CONTRIBUTING.md) — development setup and conventions.

## Internal records

> **These directories are dated internal records, not product documentation.** They capture what was decided, planned, measured or verified on a particular date. Read them as history and evidence: a record describes the tree at the time it was written, and may name files or symbols that have since moved. Do not link them as if they were current user or admin guides.
>
> The one exception in this area is [`architecture/`](./architecture/README.md), which is stable technical documentation rather than a dated record.

| Directory | What it holds |
| --- | --- |
| [`proposals/`](./proposals/) | Dated internal records — designs, decisions, and specifications written before implementation |
| [`plans/`](./plans/) | Dated internal records — implementation plans for a specific proposal |
| [`evidence/`](./evidence/) | Dated internal records — verification evidence (JSON readings, screenshots, acceptance notes) captured from a specific tree |
| [`experiments/`](./experiments/) | Dated internal records — measured experiments, with their own [protocol and index](./experiments/README.md) |
| [`analysis/`](./analysis/) | Dated internal records — one-off analyses of the codebase |
| [`prototypes/`](./prototypes/) | Dated internal records — design prototypes (SVG) that informed a UI decision |

Internal records are never moved or renamed to tidy the tree: task acceptance criteria and evidence JSON reference these paths, so the paths are part of the record.

The record categories are a closed set. New evidence is keyed by the task that cites it
(`docs/evidence/<task-id>/` or `<task-id>.json`, see [evidence/README.md](./evidence/README.md));
new evidence names that cannot follow the rule are frozen in
[`evidence/legacy-paths.txt`](./evidence/legacy-paths.txt) rather than renamed. Adding a new
top-level category here is a deliberate decision recorded in `scripts/tree-hygiene-check.mjs`.
Run `npm run check:tree` before sending a change; it fails on tracked machine-local paths,
untracked files at the repository root, and evidence or docs categories outside these rules.

## Translations

The `README.<lang>.md` files in this directory are translations of the repository's root README, not of this index; each carries a banner naming its source. The user, admin and reference guides are English-only for now.

## Contributing to the docs

Plain Markdown, relative links, no build step. Add a page to the group it belongs to above, keep internal records out of the product groups, and run the docs check described in [How these docs are built and checked](./development/docs.md) before sending a change.

<!--
Landing paths are fixed here so this file stays the single entry point: the user, admin, reference and development pages are authored by the docs-user-guide, docs-admin-reference and docs-check-ci tasks, and `user/screenshots.md` by the screenshot task. Until those land the links above point at pages that do not exist yet; the index is written for the finished tree.
-->
