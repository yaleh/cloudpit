# Cloudpit v3.3.2 — release notes

v3.3.2 completes the release-pipeline repair that v3.3.1 attempted. It changes no runtime code,
no API and no database schema.

## Fixes

- **The `/health` pin sync now actually runs.** v3.3.1 shipped without the
  `"version": "node scripts/docs/sync-version.mjs"` entry in `package.json`, so `npm version`
  never rewrote `docs/admin/diagnostics.md`. The script is present in this tag, and the release
  commit carries the 3.3.2 example.
- **The pre-publish gate uses a real release-it lifecycle.** v3.3.1 declared
  `before:npm:publish`, which is not a release-it hook; release-it's npm plugin exposes
  `release`. The gate is now `before:npm:release`, which runs `npm run docs:check` immediately
  before npm publishes.
- **v3.3.1's release notes carry a correction note** recording the incomplete fix.

## Upgrade

- npm: `npm install -g @yalehwang/cloudpit@3.3.2`, or `npx @yalehwang/cloudpit@3.3.2`.
- Desktop: install the v3.3.2 Windows package. It has the same `ai.cloudpit.desktop` identity as
  3.3.x, so it upgrades the existing installation.
- Data: no migration. 3.3.2 is identical to 3.3.1 at the schema and runtime level.
- Only Windows desktop builds are published; there is no macOS or Linux package.

## Distribution

- npm: `@yalehwang/cloudpit@3.3.2`, dist-tag `latest`.
- GitHub Release `v3.3.2` / **Cloudpit v3.3.2**, with the Windows installer
  (`cloudpit-desktop-3.3.2-win-x64.exe`), its checksum (`SHASUMS256-windows.txt`) and the
  local-server runtime (`cloudpit-local-server-v3.3.2-win-x64.tar.gz` + `.sha256`).
- Verification: `GITHUB_TOKEN="$(gh auth token)" node
  scripts/cloudpit-distribution-check.mjs --release --version 3.3.2 --json` must exit 0 with
  `violations: []`; the checker's default version is now 3.3.2.
- Verification evidence: the post-release reading is retained at
  `docs/evidence/cloudpit-v3.3.2-distribution-check.txt` (command, capture time, exit code and
  the exact `--json` output); the file is committed after the release run.
