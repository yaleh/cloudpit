---
id: gap-remote-access-connector-cli
title: Cloudpit connector CLI：DEVICE_AUTHORIZATION + cloudflared/heartbeat start entry
status: ready
labels:
  - connector
  - m2
  - remote-access
  - cli
  - release
parent: null
children: []
extra: {}
depends_on:
  - gap-remote-access-server-surface
---
## Proposal

Pitlane's P0 real-account E2E (`gap-p0-real-account-e2e`, AC-007) starts the released connector as a **foreground command** and expects it to:

1. print exactly one line `DEVICE_AUTHORIZATION: {"userCode":…,"verificationUri":…,"verificationUriComplete":…,"intervalSeconds":…,"expiresInSeconds":…}`;
2. persist the approved credentials atomically at `0600` (instanceId, publicOrigin, tunnelToken, instanceSecret);
3. start cloudflared itself with the tunnel token in the environment (never argv) and forward its output so `Registered tunnel connection` is observable;
4. run the heartbeat/status lifecycle (active starts, suspended stops, revoked stops and refuses the credentials);
5. exit cleanly on SIGTERM/SIGINT and redact every secret from logs.

Cloudpit currently has the library (`createCloudWiring` / device flow, cloudflared manager, heartbeat, lifecycle) and the HTTP routes (`/api/remote-access/*`), but **no standalone connector command**. Add a thin `cloudpit connector` CLI that composes those existing services. The CLI must not introduce a second contract/schema: it consumes the vendored `connector-api-v1.0.0` types and the existing cloud module.

**Contract to pin (Pitlane already uses this shape):**
- `cloudpit connector --config <path> --hub <origin>`
- release shim for the harness: `~/.local/share/cloudpit/connector/connector.mjs --config <path> --hub <origin>`
- config JSON: `{ "instanceName"?: string, "machineId"?: string, "credentialsPath"?: string, "cloudflaredBinaryPath"?: string }`; flags override the file.
- `cloudpit connector --version` prints a JSON release identity (tag, sha, source, dirty, clientVersion, contract) and exits 0; no secret.

**Explicit non-goals / constraints:**
- Do NOT cut or move a release tag; do NOT push.
- Do NOT use the primary/main GitHub account for any live E2E.
- Do NOT restart or rebuild the live `cloudpit-server.service`; scoped tests in the task worktree only.
- Do NOT invent a second OpenAPI/schema copy; reuse `server/modules/cloud/` and `vendor/connector-v1/`.
- No tunnelToken/instanceSecret in argv, logs, task body, or release notes.

## Plan

1. Add `server/modules/cli/connector.config.ts` (flag + config-file parsing, defaults, validation) and `server/modules/cli/connector.command.ts` (foreground orchestration).
2. Wire `connector` into `server/modules/cli/cli.service.ts` (command dispatch, help, exit codes) and `cli.module.ts` (composition).
3. Use `createCloudWiring` / `runDeviceFlow` with `onAuthorization` printing the single `DEVICE_AUTHORIZATION:` line; `onStatus` logs pending/slow_down/provisioning/retrying without secrets.
4. After credentials are saved: `resolveCloudflaredBinary` (SHA-256 verified) + `createCloudflaredManager` with token in env; forward cloudflared stdout/stderr; `createHeartbeatService` + `createCloudLifecycle` for active/suspended/revoked; SIGTERM/SIGINT stops cloudflared/heartbeat idempotently.
5. Add the release shim (`scripts/connector.mjs` or an installer that writes `~/.local/share/cloudpit/connector/connector.mjs`) and document the exact command in `docs/operations/remote-access-connector.md`.
6. Tests: CLI arg/config parsing, `DEVICE_AUTHORIZATION:` line shape, 0600 atomic credentials, cloudflared fake-binary start/stop/registration line, heartbeat active/suspended/revoked, secret redaction, SIGTERM, release-identity output. Use the existing fake binary and mock control plane patterns.
7. Update `scripts/suite-duration-baseline.tsv` for new server test files; add `package.json` bin/script if needed; write the release-notes draft `docs/releases/v3.2.0-m2-connector.3.md` (tag command included as a **not executed** block).

## AC

- [x] AC1 CLI contract: `cloudpit connector --config <path> --hub <origin>` parses flags/config, prints exactly one `DEVICE_AUTHORIZATION: {…}` line with the five fields, and exits non-zero with a legible error when the hub/config is missing. Unit tests cover flags, config file, and the authorization line.
- [x] AC2 Credentials: after approval the connector writes the credential file atomically at `0600` with the four fields; no token/secret appears in stdout, stderr, argv, or the config file; a group/world-readable file is refused. Tests cover the positive and insecure-permission negative arm.
- [x] AC3 cloudflared: the connector resolves the pinned binary (SHA-256 verified), starts it with the tunnel token in the environment (not argv), forwards output so `Registered tunnel connection` is observable, and SIGTERM/SIGINT stops the child group and exits 0. Fake-binary tests cover start, registration line, token-not-in-argv, and clean stop.
- [x] AC4 Lifecycle: heartbeat `active` starts cloudflared, `suspended` stops it while credentials remain loadable, `revoked` stops it and refuses further credential use; tests cover all three arms.
- [x] AC5 Release surface: `cloudpit connector --version` prints the release identity JSON (tag/SHA/source/dirty/clientVersion/contract), the release shim path and command are documented in `docs/operations/remote-access-connector.md`, and `docs/releases/v3.2.0-m2-connector.3.md` contains the release-notes draft + tag command marked not executed.
- [x] AC6 Preflight: `npm run typecheck` exits 0; scoped CLI/cloud tests pass; anti-drift Touches OK. (The full suite is the fan-in gate; the live E2E and tag are the release gate's external AC.)

## DoD

The `cloudpit connector` command and release shim exist, with tests for the authorization line, 0600 credentials, cloudflared registration/stop, and the three lifecycle arms; docs + release-notes draft are present; typecheck/scoped tests/anti-drift are green. No tag is cut, no main account is used, no live service is restarted, and no secret appears in any artifact.

## 验证记录

- AC1: `server/modules/cli/tests/connector-cli.test.ts` AC1 cases — flags/config parse + override, missing `--config`/`--hub` exit non-zero with legible errors; AC1/AC2 flow prints exactly one `DEVICE_AUTHORIZATION:` line with the five keys `userCode, verificationUri, verificationUriComplete, intervalSeconds, expiresInSeconds`.
- AC2: same flow — credentials file mode `0600`, directory contains only `credentials.json` (atomic), stored fields instanceId/publicOrigin/tunnelToken/instanceSecret match; tunnelToken/instanceSecret absent from stdout, stderr, argv and config file; insecure 0644 file refused legibly with no flow started and no chmod.
- AC3: fake-cloudflared cases — SIGTERM and SIGINT both exit 0, forward `Registered tunnel connection`, child receives `TUNNEL_TOKEN` in env (SHA-256 hash matches) and never in argv, raw echoed token redacted to `[REDACTED]`, child stops and is reaped; default resolver rejects missing binary and wrong checksum (`CloudflaredBinaryError`) for both CLOUDFLARED_BINARY_ROOT and config.cloudflaredBinaryPath.
- AC4: lifecycle case — heartbeat `active` starts tunnel; `suspended` stops it while `lifecycle.readCredentials()` still returns credentials and file stays; `active` resumes; `revoked` stops it, `retainsCredentials()===false`, `readCredentials()===null`, file remains, command exits 0.
- AC5: `computeConnectorReleaseIdentity` shape `{tag, sha, source, dirty, clientVersion, contract:'connector-api-v1.0.0'}`; subprocess `tsx .../server/modules/cli/cli.ts connector --version` prints one JSON line with those six keys and exits 0; docs/operations/remote-access-connector.md documents `cloudpit connector --config <path> --hub <origin>` and `~/.local/share/cloudpit/connector/connector.mjs`; docs/releases/v3.2.0-m2-connector.3.md carries the draft + NOT EXECUTED tag command; scripts/connector.mjs forwards args and SIGTERM to the built CLI (0 exit). No tag cut, no push.
- AC6: `npm run typecheck` exit 0; `npx tsx --tsconfig server/tsconfig.json --test server/modules/cli/tests/*.test.ts server/modules/cloud/tests/*.test.ts` → 32/32 + 60/60 pass (connector-cli 7/7); `architecture-ratchet.test.ts` + `architecture-ratchet-pin-freshness.test.ts` + `server-import-cycle-budget.test.ts` green after registering `modules/cloud` (AC-394 leaf, nodeCount 135→136) and lowering the lineBudget pin 314302→314222 / cli.service 273→193; anti-drift Touches OK (17 files, all declared); worker-driver `--verify-run` = `not-evaluated` (`no-scoped-command-declared`); registry-bare-filename-scan exit 1 is the known-sample `plugin/scripts/quay-deliver.ts` canary on this non-quay tree (not a task bare pin), recorded not-applicable.
- ADR-007: `该轴仍暗,理由:本任务只新增一个 CLI 命令与发布 shim，复用既有 cloud 模块；新增的 cli→cloud 单向边已按 AC-394 leaf 登记，目录环仍为 0。`

## Touches

- tasks/gap-remote-access-connector-cli.md
- server/modules/cli/connector.config.ts (new)
- server/modules/cli/connector.command.ts (new)
- server/modules/cli/connector.session.ts (new)
- server/modules/cli/connector.tunnel.ts (new)
- server/modules/cli/cli-help.ts (new)
- server/modules/cli/cli.service.ts
- server/modules/cli/cli.module.ts
- server/modules/cli/index.ts
- server/modules/cli/tests/connector-cli.test.ts (new)
- server/modules/cloud/tests/remote-access.routes.test.ts
- server/shared/tests/server-import-cycle-budget.test.ts
- server/shared/tests/server-import-cycle-budget.baseline.json
- server/shared/tests/architecture-ratchet.baseline.json
- scripts/connector.mjs (new release shim) or scripts/install-connector-shim.sh (new)
- docs/operations/remote-access-connector.md
- docs/releases/v3.2.0-m2-connector.3.md (new)
- scripts/suite-duration-baseline.tsv
- package.json

## Cross-repo

- Pitlane: `gap-p0-real-account-e2e` (AC-007) — the harness's `connectorCmd` template is `node …/connector.mjs --config {configPath} --hub {hubOrigin}`; this CLI is the released artifact that makes it pass.
- Cloudpit implementation: `gap-remote-access-server-surface` (done, code `697b2af87`); the CLI composes the same `server/modules/cloud/` services.
- Contract: `connector-api-v1.0.0` @ `b4d53c9` (vendored under `vendor/connector-v1/`).
- dev hub base: `https://dev.cloudpit.dev/api/connector`; prod default: `https://hub.cloudpit.dev/api/connector`.
- Credentials: default `<data dir>/cloud-connector/credentials.json` (0600), override `CLOUD_CONNECTOR_CREDENTIALS_PATH`.
- Release pin: the human will cut the tag after this lands; the CLI must report the release identity but must not cut it.

## ADR-007

该轴仍暗,理由:本任务只新增一个 CLI 命令与发布 shim，复用既有 cloud 模块；新增的 cli→cloud 单向边已按 AC-394 leaf 登记，目录环仍为 0。
