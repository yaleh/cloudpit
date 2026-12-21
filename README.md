<div align="center">
  <h1>Cloudpit</h1>
  <p><b>A self-hosted web interface for seven AI coding agents.</b><br>
  Run it on the machine where your agents work, then use your projects, sessions and agent
  configuration from a desktop browser or a phone.</p>
  <p>
    <a href="https://github.com/yaleh/cloudpit/releases">Releases</a> ·
    <a href="https://github.com/yaleh/cloudpit/issues">Issues</a> ·
    <a href="docs/README.md">Documentation</a> ·
    <a href="CONTRIBUTING.md">Contributing</a>
  </p>
  <p><sub><b>English</b> · <a href="./docs/README.ru.md">Русский</a> · <a href="./docs/README.de.md">Deutsch</a> · <a href="./docs/README.ko.md">한국어</a> · <a href="./docs/README.zh-CN.md">简体中文</a> · <a href="./docs/README.zh-TW.md">繁體中文</a> · <a href="./docs/README.ja.md">日本語</a> · <a href="./docs/README.tr.md">Türkçe</a></sub></p>
</div>

## Hero screenshot

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/chat-dark.png">
    <img src="docs/screenshots/chat-hero.png" alt="A live CodeBuddy conversation with frequent-input chips and the composer" width="1200">
  </picture>
</p>

<p align="center">
  <img src="docs/screenshots/mobile-chat.png" alt="An isolated demo conversation on a phone" width="260">
</p>

The screenshot set mixes repeatable demo captures with read-only captures from the running app.
Live images use real project and session names; no credential or token is included. Each image's
origin, build and capture state are listed in the
[screenshot gallery](docs/user/screenshots.md).

## Why Cloudpit

Cloudpit puts one web UI over the coding agents you already use. It discovers the projects and
conversations already on the machine, keeps the agents' own settings and credentials, and adds the
parts a terminal does not give you:

- **Seven agents, one workspace.** Claude Code, Codex, Cursor, OpenCode, CodeBuddy, DeepSeek and
  Antigravity share the same session list, model picker and transcript.
- **Resident sessions.** Keep an agent process alive between turns instead of paying startup on
  every message, with a status bar, idle ceiling and input that reaches the process.
- **Views beyond chat.** Files and source control, browser sessions, task boards, an architecture
  graph and diagnostics are tabs in the same session.
- **Use it from anywhere.** The layout adapts to a phone, and the server can sit behind your own
  reverse proxy and TLS.
- **Self-hosted by design.** Project files, agent credentials and transcripts stay where the agents
  already keep them; Cloudpit indexes them rather than owning them.

## Quick start

Requires **Node.js 22 or newer**, plus at least one coding-agent CLI installed and logged in.

```bash
npx @yalehwang/cloudpit
```

Or install it globally and keep it around:

```bash
npm install -g @yalehwang/cloudpit
cloudpit
```

Open `http://localhost:3001`. The first launch creates the single account, then runs a short
onboarding wizard for your git identity and optional agent logins. Existing projects and sessions
are discovered automatically — there is nothing to import.

Two optional packaging paths ship from this repository: the experimental Docker sandbox runner
(`npx @yalehwang/cloudpit sandbox ~/my-project`, see [docker/](docker/)) and the Windows desktop
tray app from [GitHub Releases](https://github.com/yaleh/cloudpit/releases).

For a persistent install, follow [Deployment](docs/admin/deployment.md),
[Configuration](docs/reference/configuration.md) and
[Data and backup](docs/admin/data-and-backup.md).

## Supported agents

Cloudpit ships seven provider runtimes. A session belongs to the agent that started it, and each
agent's CLI keeps its own credentials, configuration and transcript directory.

| Agent | Runtime id | Lifecycle | Notes |
| --- | --- | --- | --- |
| Claude | `claude` | per-run or resident | Claude Code CLI; the default agent |
| Codex | `codex` | per-run or resident | OpenAI Codex CLI |
| Cursor | `cursor` | per-run only | Cursor CLI |
| OpenCode | `opencode` | per-run only | OpenCode CLI |
| CodeBuddy | `codebuddy` | resident only | read-only surface plus a resident ACP host |
| DeepSeek | `dsh` | resident only | one shared DSH host |
| Antigravity | `agy` | resident only | Antigravity CLI catalog |

Reasoning levels, permission modes, model catalogs and the per-agent login flow differ; the
[Providers and models guide](docs/user/providers-and-models.md) has the full capability matrix and
the [Providers reference](docs/reference/providers.md) keeps the stable copy.

## Feature tour

| Area | What you get | Guide |
| --- | --- | --- |
| Chat and composer | Streaming transcripts, per-session input outline, browser-local frequent inputs, draft polish and permission-aware sending | [Chat and composer](docs/user/chat-and-composer.md) |
| Resident sessions | A persistent agent process between turns, with live/idle/exited status, a process dock and a configurable idle ceiling | [Resident sessions](docs/user/resident-sessions.md) |
| Voice | Dictation through a configurable recogniser, including the realtime capture path | [Voice](docs/user/voice.md) |
| Files and source control | Project tree, code editor, git status, branches, history and worktrees | [Workspace tabs](docs/user/workspace-tabs.md) |
| Browser | Agent-driven browser sessions with a live view and controls | [Workspace tabs](docs/user/workspace-tabs.md) |
| Tasks | The optional TaskMaster integration | [Workspace tabs](docs/user/workspace-tabs.md) |
| Plugins | Third-party tabs, backend services and integrations | [Settings and diagnostics](docs/user/settings-and-diagnostics.md) |
| Inference | One shared endpoint and two fixed profiles for the LLM-backed features that are not coding sessions | [Providers and models](docs/user/providers-and-models.md) |
| Cockpit | The fleet-level attention view for running work | [Cockpit](docs/user/cockpit.md) |
| Quay | Task evidence, driver state, overlapping worker runs and test history on a time-scaled timeline | [Quay](docs/user/quay.md) |
| Architecture | A file and entity graph for the session | [Architecture](docs/user/architecture.md) |
| Diagnostics | Feature health, logs and recent failures | [Settings and diagnostics](docs/user/settings-and-diagnostics.md) |

## Workspace surfaces

Inside a session the tab strip shows these views:

| Surface | What it shows | Appears when |
| --- | --- | --- |
| Chat | The conversation; always first | Always |
| Quay | The project's task board | The project has `.quay/config.yml` |
| Architecture | The file and entity graph | The project has an ArchGuard analysis index |
| Files | The project tree and code editor | Always |
| Source Control | Git status, branches, history and worktrees | Always |
| Browser | Browser sessions opened by agents | Browser is enabled in settings |
| Tasks | TaskMaster tasks | TaskMaster is enabled in settings |
| Shell | A terminal in the project directory | Always; disabled for resident sessions |
| Plugin tabs | Each enabled plugin's own view | The plugin is installed and enabled |

Settings has 17 sections: Agents, Inference, Voice, Cockpit, Appearance, This device, Notifications,
Account, Git, API & Tokens, Remote Access, Users & Roles, Browser, Tasks, Plugins, About and Diagnostics.
**Users & Roles** is a shared-instance, Owner-only surface: a single-user install (the default,
`SHARED_INSTANCE` unset or `0`) does not show it, so that dialog has 16 sections.
[Settings and diagnostics](docs/user/settings-and-diagnostics.md) covers each one.

## Configuration & data

The server reads `SERVER_PORT` (default `3001`), `HOST` (default `0.0.0.0`; set `127.0.0.1` to
stay local), `DATABASE_PATH`, `CLOUDPIT_HOME` and the provider-specific home directories. The
[Configuration reference](docs/reference/configuration.md) lists the full set, their defaults and
the precedence rules.

Durable state lives under `~/.cloudpit`, or `$CLOUDPIT_HOME` when set. `auth.db` holds the account,
the project and session index, settings, OAuth tokens and observation state, beside attachments and
voice data. Server policy is a separate file at `~/.config/cloudpit/server.settings.json`.

Project files and agent transcripts are **not** owned by Cloudpit: they stay in the agents' own
directories, and the session index only points at them. See
[Data and backup](docs/admin/data-and-backup.md) for the full layout, what to back up, and how a
restore works.

## Security

Cloudpit is a **self-hosted shared workspace**. Per the migration recorded in ADR-008, a multi-user
instance with Reader/Writer/Owner roles is the target default; single-user is a one-release escape
hatch. The workspace itself is shared — there is no per-user project or session visibility — while
personal state (tokens, credentials, drafts, preferences, notifications) is scoped to the signed-in
account. Until the default-flip task lands, the running code still treats an unset
`SHARED_INSTANCE` as single-user.

| `SHARED_INSTANCE` | Mode |
| --- | --- |
| unset, empty, anything else | **multi-user (default after the migration)** |
| `1` or `true` | multi-user |
| `0` or `false` | single-user escape hatch, kept for at least one release |

- **Bind and authenticate.** `HOST=0.0.0.0` is the default so a phone on your network can connect.
  Set `HOST=127.0.0.1` when you do not need that, and put a reverse proxy with TLS in front before
  exposing the port. See [Auth and access](docs/admin/auth-and-access.md) and
  [Deployment](docs/admin/deployment.md).
- **Agent credentials stay with the agents.** Logins are written to each provider's own credential
  store; Cloudpit does not proxy the account. Cloudpit's own API keys and personal access tokens
  live in **Settings → API & Tokens**.
- **Resident sessions share the server's trust boundary.** A resident agent process runs as the
  server's operating-system user. Enable resident mode only for projects and machines you trust.
- **Keep the data root private.** `auth.db` contains the account, API keys and OAuth tokens; back it
  up and restrict it like any other credential store.
- **Multi-user is the target default.** Provision the first Owner out of band; startup fails closed
  unless the database is readable and at least one active Owner exists. A refused boot prints the
  exact `node scripts/shared-instance/provision-accounts.mjs … --account owner:<username>` command
  and binds no port. Set an explicit
  `SHARED_INSTANCE_SESSION_SECRET` — multi-user sessions do not fall back to the legacy JWT key.
  Reader browses, Writer performs the existing project operations, Owner manages accounts and
  revocation. Every entry point is refused server-side unless classified, and users are
  disabled/revoked on their next request — not hidden in the UI. The legacy JWT register/login
  routes are the escape hatch's auth surface, never a second multi-user authorization path. Read the
  [security model](docs/security/shared-instance.md) and the
  [operations runbook](docs/operations/shared-instance.md) before exposing it.

See [Data and backup](docs/admin/data-and-backup.md) for the state layout and
[Deployment](docs/admin/deployment.md) for a hardened install.

## Development

```bash
npm install
npm run dev        # server on :3001 plus the Vite dev server
npm run build      # client bundle and server build
npm test           # server and script test suites
npm run typecheck  # root, server and scripts TypeScript projects
```

The server and scripts are TypeScript (or strict-checked JavaScript under `scripts/`) with a
React/Vite client. Development work is tracked as task, goal and decision records under `tasks/`,
`goals/` and `adr/`. Start with [CONTRIBUTING.md](CONTRIBUTING.md), then the
[documentation index](docs/README.md) and the
[chat runtime architecture](docs/architecture/README.md).

Documentation checks are plain Node scripts, for example
`node scripts/docs-check.mjs --scope readme` and
`node scripts/docs-check.mjs --scope screenshots`.

## Releasing

Releases are cut from `develop` by two manually triggered workflows in `.github/workflows/`:

1. **Release** — bumps the version with release-it, updates [CHANGELOG.md](CHANGELOG.md), tags
   `vX.Y.Z`, creates the GitHub Release and publishes `@yalehwang/cloudpit` to npm.
2. **Desktop Release** — builds the Windows tray app and the local-server runtime for that tag and
   attaches them to the release.

The release history lives in [CHANGELOG.md](CHANGELOG.md) and on
[GitHub Releases](https://github.com/yaleh/cloudpit/releases).

## FAQ

<details>
<summary>Do I need an AI subscription as well?</summary>

Yes. Cloudpit is the interface, not the model. You bring your own agent account or API access for
Claude, Codex, Cursor, OpenCode, CodeBuddy, DeepSeek or Antigravity.

</details>

<details>
<summary>Can I use it on my phone?</summary>

Yes. Run the server on your machine and open `http://<your-ip>:3001` from the phone. The layout
switches to a compact header, a bottom view picker and a phone-sized composer.

</details>

<details>
<summary>Does Cloudpit keep its own copy of my conversations?</summary>

It keeps an index, not a second transcript. Projects and sessions are discovered from the agents'
own directories; deleting Cloudpit's database does not delete those transcripts.

</details>

<details>
<summary>Will changes I make in the UI affect my agent setup?</summary>

Yes. MCP servers, permissions and provider settings you change in the UI are written to the same
configuration the agents read natively, and the reverse is also true.

</details>

<details>
<summary>Where do I report a bug?</summary>

Open an issue at [github.com/yaleh/cloudpit/issues](https://github.com/yaleh/cloudpit/issues). Include
the release version, the provider involved and the relevant lines from the server log.

</details>

## Relationship to upstream

> Cloudpit is a fork of [siteboon/claudecodeui](https://github.com/siteboon/claudecodeui) — CloudCLI UI (https://github.com/siteboon/claudecodeui) — published
> to npm as [`@yalehwang/cloudpit`](https://www.npmjs.com/package/@yalehwang/cloudpit). The fork
> diverged from upstream at `v1.37.3` and has since grown its own providers, session runtime and
> workspace surfaces. Upstream work after the split is not merged automatically, and the
> `@cloudcli-ai` npm scope and the Docker images built from it are upstream's, not this repository's.
> Fork-specific history lives in [CHANGELOG.md](CHANGELOG.md) and on
> [GitHub Releases](https://github.com/yaleh/cloudpit/releases).

---

GNU Affero General Public License v3.0 or later (AGPL-3.0-or-later) — see [LICENSE](LICENSE) for
the full text, including the additional terms under Section 7.
