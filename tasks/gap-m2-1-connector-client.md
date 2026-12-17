---
id: gap-m2-1-connector-client
title: "M2-1: Connector API v1 client + Device Flow"
status: ready
labels:
  - connector
  - m2
parent: null
children: []
extra: {}
---
## Proposal

Implement the Cloudpit-side Connector API v1 client and Device Flow coordinator. It sends `Connector-API-Version: 1` on every request; supports authorize, token polling (authorization_pending / slow_down / expired_token / access_denied / quota_exceeded / provisioning / provisioning_unavailable), and error mapping. It owns rotate-secret: required `Idempotency-Key`, 10-minute replay window, old secret invalid immediately, replay must not require the old secret. Credentials (instanceId, publicOrigin, tunnelToken, instanceSecret) must be persisted atomically to a 0600 file or OS keychain before cloudflared is started. No token/secret may appear in logs. Do not copy a second schema; consume the vendored frozen contract from M2-5.

## AC

- [x] `npx tsx --tsconfig server/tsconfig.json --test server/modules/cloud/tests/connector-client.test.ts` exits 0; covers authorize 200, pending, slow_down, expired, access_denied, quota_exceeded, provisioning, provisioning_unavailable, and rotate-secret replay.
- [x] rotate-secret uses a required Idempotency-Key; same key + same body replays the same new secret without the old secret; old secret then returns 401; new secret returns 200.
- [x] Credentials are written atomically before cloudflared start; file mode is 0600 (or keychain); no secret appears in logs or argv.
- [x] Negative control: omit Connector-API-Version -> 426; omit Idempotency-Key on rotate -> 400 invalid_request.
- [x] PITLANE_BASE_URL 未设置时使用 DEFAULT_PITLANE_BASE_URL；设置为 http://127.0.0.1:8787/api/connector 时 client 使用 dev URL；非 localhost 的 HTTP base URL 被拒绝；源码扫描中 hub.cloudpit.dev / api/connector 各只出现一次（默认配置值）；每个请求仍带 Connector-API-Version: 1；publicOrigin/verificationUri 取自控制面响应，connector 不拼接。

## DoD

Tests green with a run log; no hand-written schema copy; `npm run typecheck` exits 0; the test harness uses the frozen mock server from the vendored contract.

## Touches

- tasks/gap-m2-1-connector-client.md
- server/modules/cloud/connector-client.service.ts (new)
- server/modules/cloud/device-flow.service.ts (new)
- server/modules/cloud/cloud-credentials.store.ts (new)
- server/modules/cloud/tests/connector-client.test.ts (new)
- server/modules/cloud/index.ts (new)
- server/cloud-wiring.ts (new)
- server/modules/cloud/connector-contract.types.ts (new)
- server/modules/cloud/connector-client.http.ts (new)
- scripts/suite-duration-baseline.tsv
- server/modules/cloud/cloud-wiring.service.ts (new)

## Cross-repo

- repo: pitlane#contract-m0-connector-v1
- contract: connector-api-v1.0.0 (commit b4d53c9)

## ADR-007

该轴仍暗,理由:本任务新增 connector 客户端、Device Flow 与 0600 凭据存储，未搬移或删除既有模块，架构暗轴无新增可测量读数。

## Evidence

- Canonical implementation: worker worktree `/data/home/yale/work/claudecodeui-worktrees/gap-m2-1-connector-client`, branch `task/gap-m2-1-connector-client`, base commit `39893ce47`; the main-checkout anchor was not adopted.
- Reconciliation: the earlier 12/12 and 10/10 readings described the two pre-reconciliation copies; they are superseded by the canonical worker-worktree reading below (13/13). The worker worktree is canonical.
- Ported (uncommitted): `vendor/connector-v1/` (12 files + VENDOR.json + check.mjs) and `PITLANE_BASE_URL` (default `https://hub.cloudpit.dev/api/connector`; dev `http://127.0.0.1:8787/api/connector`; non-localhost HTTP rejected; no hard-coding outside the default constants).
- `npx tsx --tsconfig server/tsconfig.json --test server/modules/cloud/tests/connector-client.test.ts` → **13/13 pass**, exit 0 (worker 12 + ported PITLANE_BASE_URL 1).
- `node vendor/connector-v1/check.mjs` → 12 files OK, exit 0; `contract-lint.mjs` → 19/19/20, exit 0; `smoke.mjs` → 27/27, exit 0; `check.mjs --self-test` → OK, exit 0 (all in the worker worktree).
- `npm run typecheck` exit 0; `oxlint server/modules/cloud server/cloud-wiring.ts` exit 0; `architecture-ratchet` + `server-import-cycle-budget` → 25/25 pass, exit 0.
- `PITLANE_BASE_URL` red-first: before the anchor implementation the test failed with `SyntaxError` exit 1 because `DEFAULT_PITLANE_BASE_URL` was not exported; after porting, 13/13 green.
- Source scan: `hub.cloudpit.dev` / `api/connector` each appear only once across `server/modules/cloud/*.ts` + `server/cloud-wiring.ts`, both in the default constants in `cloud-wiring.service.ts`.
- Not committed / not lifecycle_complete; awaiting user confirmation for commit/landing.

## Blocker

**2026-12-17T00:43:56.258Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: not ok - server/modules/quay/tests/contracts/fleet-cli-contracts.test.ts:   AssertionError [ERR_ASSERTION]: quay-fleet was not found (checked QUAY_FLEET_BIN, PATH and /tmp/quay-suite-mfigapm2-Uk5zt0/quay-run-mfigapm2/home/.quay-fleet/bin/quay-fleet); this contract suite is fail-closed because an unchecked contract is not a contract. Set CONTRACT_TESTS_ALLOW_MISSING_FLEET= [baseline A/B: HARD RED (changed-assertion) — the task's red set is NOT a subset of the develop baseline red set: added=server/shared/tests/cloudpit-goal-exit-gate.test.ts,server/shared/tests/cloudpit-goal-exit-gate.test.ts changed=server/modules/quay/tests/contracts/fleet-cli-contracts.test.ts,server/modules/voice-realtime/tests/voice-realtime-omission-fill-params-source.test.ts,server/modules/providers/tests/session-synchronizer-exclusions.test.ts,server/modules/projects/tests/session-filter-realdata.test.ts,server/modules/quay/tests/contracts/fleet-cli-contracts.test.ts,server/modules/providers/tests/session-rename-writeback.test.ts,server/modules/voice-realtime/tests/voice-realtime-omission-fill-params-source.test.ts]
- run_id：wk-prod-anchor
- session_id：d8072d7b-213e-41e0-b350-c03730df2fd9
