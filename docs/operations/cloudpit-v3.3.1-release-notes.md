# Cloudpit v3.3.1 — release notes

v3.3.1 is a patch release on top of [v3.3.0](./cloudpit-v3.3.0-release-notes.md). It changes no
runtime code, no API and no database schema; it repairs the release/doc pipeline that v3.3.0
exposed.

> **Correction (v3.3.2).** The v3.3.1 tag shipped without the `package.json` `version` script and
> used a non-existent `before:npm:publish` hook, so the synchronizer still did not run and Docs
> Check remained red on `main`. v3.3.2 carries the working mechanism; this page is kept as
> released.

## Fixes

- **The `/health` version pin is back in sync.** v3.3.0 shipped `docs/admin/diagnostics.md` pinned
  to 3.2.0, so Docs Check was red on `main`. The synchronizer now runs from `package.json`'s
  `version` lifecycle script — `npm version` (inside release-it) always executes it, unlike
  `after:version:bump`, which never fires because `@release-it/conventional-changelog` disables
  the core version plugin. This release's `chore(release)` commit carries the 3.3.1 example.
- **Publishing is gated on the docs check.** release-it's `before:npm:release` hook runs
  `npm run docs:check`, so a stale version pin — or any other docs failure — aborts before npm,
  GitHub or the tag move.
- **v3.3.0's release notes are corrected.** The "no data migration" sentence was wrong: 3.3.0
  migrates browser-session grants and the shared-instance schemas forward on start.
- **User-scope install instructions are corrected.** `sudo npm install -g` applies only to a
  system prefix; a user-owned nvm/`~/.npm-global` prefix installs without sudo. The npm 11
  install-script policy and `--allow-scripts` are documented.

## Upgrade

- npm: `npm install -g @yalehwang/cloudpit@3.3.1`, or `npx @yalehwang/cloudpit@3.3.1`.
- Desktop: install the v3.3.1 Windows package. It has the same `ai.cloudpit.desktop` identity as
  3.3.0, so it upgrades the existing installation.
- Data: no migration. 3.3.1 is identical to 3.3.0 at the schema and runtime level.
- Only Windows desktop builds are published; there is no macOS or Linux package.

## Distribution

- npm: `@yalehwang/cloudpit@3.3.1`, dist-tag `latest`.
- GitHub Release `v3.3.1` / **Cloudpit v3.3.1**, with the Windows installer
  (`cloudpit-desktop-3.3.1-win-x64.exe`), its checksum (`SHASUMS256-windows.txt`) and the
  local-server runtime (`cloudpit-local-server-v3.3.1-win-x64.tar.gz` + `.sha256`).
- Verification: `GITHUB_TOKEN="$(gh auth token)" node
  scripts/cloudpit-distribution-check.mjs --release --version 3.3.1 --json` must exit 0 with
  `violations: []`; the checker's default version is now 3.3.1.
- Verification evidence: the post-release reading is retained at
  `docs/evidence/cloudpit-v3.3.1-distribution-check.txt` (command, capture time, exit code and
  the exact `--json` output); the file is committed after the release run.
