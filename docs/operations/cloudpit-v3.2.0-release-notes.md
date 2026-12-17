# Cloudpit v3.2.0 — release notes

v3.2.0 is a minor release on top of [v3.1.0](./cloudpit-v3.1.0-release-notes.md).
It carries **no breaking changes and no data migration**: the identity contract
(`CLOUDPIT_*`, `~/.cloudpit`, `cloudpit://`, `cloudpit` MCP server name) is
unchanged, and an existing 3.1.0 install upgrades in place.

## Highlights

### Quay

- **Long-range Loop pulse windows** render with pixel-density-aware bars instead of
  stretching a fixed number of buckets, so a multi-day window keeps its shape at any
  width.
- **Task history planning wrapper** and **thin goal reads** with an identity-fresh goal
  cache: goal progress is derived from linked AC counts, and task-history inference is
  batched, bounded and diagnosed instead of silently truncating.
- The quay module/hook boundary no longer forms a directory cycle; the pulse, task-history
  and fleet read paths load as separate leaves.

### Providers and sessions

- Claude history rows are stamped with their **live block identity**, and live frame
  application is idempotent — a reloaded transcript joins rows by identity instead of
  duplicating tool rows.
- Provider **capabilities** are composed from one typed descriptor; session execution
  transitions go through a single coordinator; launch metadata and conversation search are
  mounted on the provider surface.
- Session address handling is unified across Resident, sidebar and the Codex bridge, and
  **archive/delete** run through one disposal coordinator.
- A new **cleanup center** adds the temporary-project group, bulk session maintenance and
  sync exclusions.

### CodeBuddy, AGY and DSH

- **CodeBuddy**: user-level `models.json` management from Settings, per-session approval
  digests, ACP image prompt blocks, a commands facet, and plugin skill roots plus
  project/local MCP scopes.
- **AGY**: named service profiles with write-only secrets, resident-only lifecycle, ACP
  slash commands and permission bridging, route-scoped model fallback, and the official
  provider mark.
- **DSH**: per-user profiles, credentials and ACP hosts, a LiteLLM endpoint verified before
  saving, and the transcript-history read surface.

### Inference and settings

- **Settings → Inference** is rewritten as three v2 cards: one provider, two fixed profiles
  and a write-only token, backed by a read/write API.
- THSR task-history reports and reply suggestions route through the same inference profiles;
  the task-history report feature block is editable from Settings and has a manual
  generation trigger.
- Device-scoped **theme, send key and voice shortcuts** are configurable per device.

### Chat and transcript

- Older-history controls are unified into one **OlderHistoryBar**: actions stay available
  while a page is loading, a manual press is queued exactly once, and the raw persisted row
  count is shown beside the folded count.
- Transcript anchoring is **native-first** — the app owns only explicit operations, so a
  normal scroll is not fought by the viewport.
- Collapsed work segments show a **recent tool preview and running state** in their header.
- The composer model menu exposes assistant → route → model facets, and the model catalog
  re-read is bounded and names its source.

### i18n and architecture

- Provider-scoped locale bundles are generated from one catalog, and the catalog check runs
  in CI, so a hand edit cannot silently drift the 12 locales apart.
- A read-only **dead-export / dead-module scan** is available as a contraction instrument.
- The architecture page counts property-access hook calls in the state ratchet, and the
  minimap/layout split keeps the heavy renderer out of the first chunk.

## Upgrade

- npm: `npm install -g @yalehwang/cloudpit@3.2.0`, or
  `npx @yalehwang/cloudpit@3.2.0`.
- Desktop: install the v3.2.0 Windows package. It has the same `ai.cloudpit.desktop`
  identity as 3.0.x/3.1.0, so it upgrades the existing installation; no identity migration
  runs again.
- Local runtime: the desktop app downloads `cloudpit-local-server-v3.2.0-*` on demand.
- Data: no migration and no cleanup. `~/.cloudpit`, the settings file and the attachment
  roots are read exactly as 3.1.0 left them.
- Only Windows desktop builds are published; there is no macOS or Linux package.

## Distribution

- npm: `@yalehwang/cloudpit@3.2.0`, dist-tag `latest`.
- GitHub Release `v3.2.0` / **Cloudpit v3.2.0**, with the Windows installer
  (`cloudpit-desktop-3.2.0-win-x64.exe`), its checksum (`SHASUMS256-windows.txt`) and the
  local-server runtime (`cloudpit-local-server-v3.2.0-win-x64.tar.gz` + `.sha256`).
- Verification: `GITHUB_TOKEN="$(gh auth token)" node
  scripts/cloudpit-distribution-check.mjs --release --version 3.2.0 --json` must exit 0
  with `violations: []`; the checker's default version is now 3.2.0, and historical
  releases remain readable via an explicit `--version`.
- Verification evidence: the post-release reading is retained at
  `docs/evidence/cloudpit-v3.2.0-distribution-check.txt` (command, capture time, exit code
  and the exact `--json` output); the file is committed after the release run.
