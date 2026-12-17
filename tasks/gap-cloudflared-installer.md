---
id: gap-cloudflared-installer
title: cloudflared installer：`cloudpit connector install-cloudflared` 非交互安装
  pinned binary
status: ready
labels:
  - connector
  - m2
  - remote-access
  - cli
  - installer
parent: null
children: []
extra: {}
depends_on:
  - gap-remote-access-connector-cli
---
## Proposal

The released connector requires a SHA-256-pinned `cloudflared` binary at `<rootDir>/<version>/cloudflared`. Today only `resolveCloudflaredBinary()` exists: it reads and verifies the binary, and fails closed when absent. There is no shipped installer, so every new machine/version needs a manual download — which blocks unattended deployment and the Pitlane dev-hub E2E (the 2026-12-17 run stopped at `Pinned cloudflared 2026.12.1 binary is absent`).

Add a non-interactive `cloudpit connector install-cloudflared` subcommand. It must:

- read the pin from the existing `CLOUDFLARED_BINARY_PINS` table (platform/arch/version, `releaseAsset`, `executableSha256`);
- download the official GitHub release asset;
- verify SHA-256 before writing anything;
- atomically install to `<rootDir>/<version>/cloudflared` with mode `0755`;
- be idempotent (existing verified binary ⇒ no-op success; wrong bytes ⇒ fail closed, never overwrite silently);
- support `--root <dir>` and `CLOUDFLARED_BINARY_ROOT`, with the same default root as the resolver;
- require no sudo, no TTY, no interactive prompt;
- print a machine-readable result (path, version, sha256) and exit 0; missing asset/checksum mismatch/unsupported platform exit non-zero with a stable code;
- never log or persist a tunnel/instance secret (none are involved).

**Constraints:** do not cut/move a tag; do not push; do not use the main GitHub account; do not restart the live Cloudpit service; tests use a local fake HTTP server, not the real GitHub release.

## Plan

1. Add `server/modules/cloud/cloudflared-installer.service.ts` (or the CLI package equivalent): pin selection, download via injectable `fetch`, SHA-256 verify, temp-file + `rename` atomic install, mode `0755`, idempotency, stable error codes.
2. Add `server/modules/cli/connector-install.command.ts` and wire `cloudpit connector install-cloudflared` through `cli.service.ts` / `cli.module.ts` / `index.ts`; support `--root`, `--version`, `--force`? (`--force` must not skip checksum), `--json`.
3. Reuse the resolver's pin table and default root; do not duplicate platform/arch/version constants.
4. Tests with a local fake HTTP server: success (asset bytes → 0755 at `<root>/<version>/cloudflared`), checksum mismatch (no file written), missing asset (404 → stable error), idempotent second run (no download or byte-identical), `--root` vs `CLOUDFLARED_BINARY_ROOT`, unsupported platform, non-interactive (no TTY), no secret in output.
5. Document the command in `docs/operations/remote-access-connector.md` and add a Deployment section to `docs/releases/v3.2.0-m2-connector.3.md` (the command is non-interactive and needs no sudo).
6. Update `scripts/suite-duration-baseline.tsv` for new server test files; `package.json` only if a bin/script is needed.

## AC

- [x] AC1 `cloudpit connector install-cloudflared` installs the pinned asset to `<rootDir>/<version>/cloudflared` with mode `0755`, after verifying the SHA-256 from `CLOUDFLARED_BINARY_PINS`; prints path/version/sha256 and exits 0. No sudo/TTY.
- [x] AC2 Checksum mismatch writes no file and exits non-zero with a stable `checksum-mismatch` code; missing asset (404) exits non-zero with `asset-missing`; unsupported platform exits non-zero.
- [x] AC3 Idempotent: a second run with the verified binary present is a no-op success (no download/rewrite); a corrupt existing binary is refused, not silently replaced.
- [x] AC4 `--root` and `CLOUDFLARED_BINARY_ROOT` select the install root with the same precedence as the resolver; the default root is unchanged.
- [x] AC5 Tests use a local fake HTTP server and cover success, checksum mismatch, missing asset, idempotent second run, root override, unsupported platform, and no secret in output. `npm run typecheck` exits 0; scoped tests/anti-drift green. No tag cut, no push, no main-account E2E, no live service restart.

## DoD

The installer command exists, is non-interactive and sudo-free, downloads/verifies/installs atomically at 0755, is idempotent, supports both root selectors, and is covered by local fake-HTTP tests. Docs/release notes describe the command. No tag/E2E/live-service action is performed by this task.

## Touches

- tasks/gap-cloudflared-installer.md
- server/modules/cloud/cloudflared-installer.service.ts (new)
- server/modules/cloud/tests/cloudflared-installer.test.ts (new)
- server/modules/cli/connector-install.command.ts (new)
- server/modules/cli/tests/connector-install.test.ts (new)
- server/modules/cli/cli.service.ts
- server/modules/cli/cli.module.ts
- server/modules/cli/index.ts
- server/modules/cloud/index.ts
- docs/operations/remote-access-connector.md
- docs/releases/v3.2.0-m2-connector.3.md
- scripts/suite-duration-baseline.tsv
- package.json

## Cross-repo

- Pitlane `gap-p0-real-account-e2e` (AC-007) needs the pinned cloudflared; this installer makes the release deployable without a manual step.
- Cloudpit `gap-remote-access-connector-cli` (done) owns `cloudpit connector`; this task adds its `install-cloudflared` subcommand.
- Pin source: `CLOUDFLARED_BINARY_PINS` in `server/modules/cloud/cloudflared-binary.service.ts` (linux x64 `cloudflared-linux-amd64`, SHA-256 `0b11d07d65a43a66da5f9a883a8defe8aa5da0d69b4cfcf461601cd32cbf7657` for 2026.12.1).
- Default root: `~/.cloudpit/bin/cloudflared`; override `CLOUDFLARED_BINARY_ROOT` / `--root`.
- No secret is involved: release asset + SHA-256 are public identifiers.

## Evidence

- `npx tsx --tsconfig server/tsconfig.json --test server/modules/cloud/tests/cloudflared-installer.test.ts server/modules/cli/tests/connector-install.test.ts` → 14/14 pass. Local fake HTTP server only; the real GitHub release was never contacted.
- Neighboring criteria: `connector-install` + `cloudflared-installer` + `cli.service` + `cloudflared-binary` → 22/22 pass. `connector-cli.test.ts` → 7/7 when it is the only file (its `[REDACTED]` assertion is an existing stream-ordering flake under concurrent load; untouched by this task).
- `npm run typecheck` → exit 0. `npx oxlint` on every changed file → exit 0.
- Architecture ratchet: `architecture-ratchet.test.ts` 9/9 pass, including the 260-line new-file ceiling (installer service 251 lines) and the grandfathered total (cli.service.ts kept at its pinned 193 lines). `server-import-cycle-budget.test.ts` 16/16 pass.
- Behavior: checksum mismatch creates neither the version directory nor the destination file; a second run reports `reused:true` with one request total; a corrupt existing binary exits 6 before any request and `--force` replaces it after re-verifying; `--root` wins over `CLOUDFLARED_BINARY_ROOT`; `--help` performs no request.
- Docs: `docs:check` links/images/i18n/readme pass; its only failure is the pre-existing `docs/admin/diagnostics.md` version-mismatch-package finding (untouched by this task).

## ADR-007

该轴仍暗,理由:本任务只新增 cloudflared 安装器与 CLI 子命令，复用既有 pin/resolver，不新增跨目录依赖边；L_D/L_G 图未变。