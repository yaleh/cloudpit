# Cloudpit v3.3.0 — release notes

v3.3.0 is a minor release on top of [v3.2.0](./cloudpit-v3.2.0-release-notes.md).
It carries **no breaking changes**. The identity contract (`CLOUDPIT_*`, `~/.cloudpit`,
`cloudpit://`, `cloudpit` MCP server name) is unchanged, and an existing 3.2.0 install
upgrades in place — but the **database schema migrates forward on start** (browser-session
grants and the shared-instance schemas). Rolling the code back does not roll the schema back,
so take a backup before downgrading.

## Highlights

### Shared instance (multi-user)

- **Opt-in shared-instance mode** with local accounts, sessions, tokens and
  revocation; single-user stays the default and is covered by a regression arm.
- **GitHub OAuth login and account binding**, a role-aware Settings visibility
  matrix, Owner/Writer/Reader capability matrix, and a visible account sign-out
  control from Settings → Account.
- One **default-deny REST authorization gate** mounted over the whole API, plus a
  frozen permission contract, route-definition registry and a census of client
  endpoints with structured denials.
- The **WebSocket gate** authenticates the session cookie, allows read-only
  subscription, denies write frames and revokes live sessions — wired into the
  production composition.
- Concurrent multi-user writes are verified end to end, the write commit point is
  hardened, and a device approval can remember the MCP browser for up to seven
  days.

### Discussions and remote access

- **Discussion lanes** get identity and a reversible lifecycle, backend sidebar
  containment, and application integration: real routes, the workspace host and
  the assistant-tail entry.
- **Remote Access** ships a vendored connector v1 contract, a Settings UI, the
  connector HTTP surface and start entry, a configurable Pitlane hub URL, and a
  pinned `cloudflared` installer.

### Transcript browsing

- Transcript **source availability** is surfaced in the browsing store, so a
  provider transcript that cannot be read is a named state instead of a blank
  pane.
- Older-history controls are a pane-level status, the loaded top edge auto-loads
  the next page, and reload/restore keeps the reader anchored.
- Running Bash rows expand independently of their output, and each turn's
  timestamp is drawn once, at the turn tail.

### Voice validation

- A frozen real-voice corpus and preregistration, with portable revision and
  context-probe harnesses.
- **Qwen3-ASR two-arm**, **MOSS-Transcribe-Diarize** and **LFM3 Omni/Audio**
  harnesses, plus one model-scoring and per-sample report path.

### Quay, providers and platform

- Quay: long-range Loop pulse windows, task-history planning, thin goal reads and
  a single sanitized task-history goal-gate presentation.
- **AGY** admits the measured 1.6.0 storage layout in the history-edit gate;
  **CodeBuddy** manages user-level `models.json`; **DSH** scopes profiles,
  credentials and ACP hosts per user.
- Command receipts: durable accepted-send facts, unknown-outcome handling across
  restarts, and a session-send dispatch-evidence surface.
- The engineering-case index ingests incrementally, rebuilds with parity, and
  reports source loss; a retrieval benchmark is included.
- Provider-scoped locale bundles are generated from one catalog, and the docs
  check runs in CI.
- **Diagnostics** folds the server's home directory to `~` in the feature-health
  card and the redacted bundle, so the page never prints an absolute home path.

## Upgrade

- npm: `npm install -g @yalehwang/cloudpit@3.3.0`, or
  `npx @yalehwang/cloudpit@3.3.0`.
- Desktop: install the v3.3.0 Windows package. It has the same
  `ai.cloudpit.desktop` identity as 3.2.0, so it upgrades the existing
  installation; no identity migration runs again.
- Local runtime: the desktop app downloads `cloudpit-local-server-v3.3.0-*` on
  demand.
- Data: migrations run forward on start (browser-session grants and the shared
  instance schemas). Rolling the code back does **not** roll the schema back, so
  take a backup before downgrading.
- Only Windows desktop builds are published; there is no macOS or Linux package.

## Distribution

- npm: `@yalehwang/cloudpit@3.3.0`, dist-tag `latest`.
- GitHub Release `v3.3.0` / **Cloudpit v3.3.0**, with the Windows installer
  (`cloudpit-desktop-3.3.0-win-x64.exe`), its checksum (`SHASUMS256-windows.txt`)
  and the local-server runtime
  (`cloudpit-local-server-v3.3.0-win-x64.tar.gz` + `.sha256`).
- Verification: `GITHUB_TOKEN="$(gh auth token)" node
  scripts/cloudpit-distribution-check.mjs --release --version 3.3.0 --json` must
  exit 0 with `violations: []`; the checker's default version is now 3.3.0, and
  historical releases remain readable via an explicit `--version`.
- Verification evidence: the post-release reading is retained at
  `docs/evidence/cloudpit-v3.3.0-distribution-check.txt` (command, capture time,
  exit code and the exact `--json` output); the file is committed after the
  release run.
