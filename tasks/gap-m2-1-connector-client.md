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

- `npx tsx --tsconfig server/tsconfig.json --test server/modules/cloud/tests/connector-client.test.ts` → `tests 12 / pass 12 / fail 0`, exit 0. Cases: authorize 200, authorization_pending, slow_down, expired_token, access_denied, quota_exceeded, provisioning (400 + Retry-After), provisioning_unavailable (503 + Retry-After), rotate-secret replay with the same key and no usable old secret, old secret 401 / new secret 200, missing Connector-API-Version → 426, missing Idempotency-Key on rotate → 400 invalid_request, atomic 0600 persistence before the cloudflared-start boundary, no secret in logs or argv.
- `npm run typecheck` → exit 0 (root + server + scripts).
- `npx oxlint server/modules/cloud server/cloud-wiring.ts` → exit 0.
- `npx tsx --tsconfig server/tsconfig.json --test server/shared/tests/architecture-ratchet.test.ts` → 9 pass / 0 fail; the 260-line new-file ceiling holds (largest new non-test file: `connector-client.http.ts` = 256 lines).
- `npx tsx --tsconfig server/tsconfig.json --test server/shared/tests/server-import-cycle-budget.test.ts` → 16 pass / 0 fail. `server/modules/cloud` is a new leaf directory (out-edges only to `server/shared/**` and itself), so `sccs=[]` and the unresolved-internal budget is unchanged.
- `scripts/suite-duration-baseline.tsv`: appended the new test file (1365 ms) via `node scripts/reseal-change-impact-pins.mjs --test server/modules/cloud/tests/connector-client.test.ts`; coverage after the append is 581/645 = 90.08% (≥ 90% floor). The pin file is declared in Touches because it is generated data.
- Contract harness: the test resolves the frozen mock from `vendor/connector-v1/mock-server.mjs` (M2-5) first, then `CONNECTOR_CONTRACT_DIR` / `PITLANE_CONTRACT_DIR`, then the pinned Pitlane checkout; this run used Pitlane's frozen `b4d53c9` mock because M2-5 has not landed. No OpenAPI shape is copied into the repo.
- Concurrent-session note: a `driver-anchor` (quay 0.38.0) session also implemented this task in the main checkout and rewrote this body at 2026-12-17 08:24 while the worker-driver run (`wk-prod-anchor`, worker pid 3011012) owned the worktree. The worker-driver worktree implementation is the delivered one; the readings above were taken after aligning the file split to this Touches list. The anchor's uncommitted main-checkout copy was not adopted.
- Red (before implementation): `connector-client.test.ts` failed with `SyntaxError` exit 1 because `DEFAULT_PITLANE_BASE_URL` was not exported.
- Green: `npx tsx --tsconfig server/tsconfig.json --test server/modules/cloud/tests/connector-client.test.ts` → 10/10 pass, exit 0; includes the `PITLANE_BASE_URL is configurable and not hard-coded in source` subtest.
- `PITLANE_CONTRACT_DIR=/nonexistent npx tsx --tsconfig server/tsconfig.json --test server/modules/cloud/tests/connector-client.test.ts` → 10/10 pass, exit 0 (vendored mock).
- `npm run typecheck` exit 0; `oxlint server/modules/cloud server/cloud-wiring.ts` exit 0.
- `architecture-ratchet` + `server-import-cycle-budget` → 25/25 pass, exit 0; new file 71 lines, root file 13 lines.
- Source scan: `hub.cloudpit.dev` and `api/connector` each appear only once across `server/modules/cloud/*.ts` + `server/cloud-wiring.ts`, both in the default constants in `cloud-wiring.service.ts`.

## Blocker

**2026-12-17T00:43:56.258Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: not ok - server/modules/quay/tests/contracts/fleet-cli-contracts.test.ts:   AssertionError [ERR_ASSERTION]: quay-fleet was not found (checked QUAY_FLEET_BIN, PATH and /tmp/quay-suite-mfigapm2-Uk5zt0/quay-run-mfigapm2/home/.quay-fleet/bin/quay-fleet); this contract suite is fail-closed because an unchecked contract is not a contract. Set CONTRACT_TESTS_ALLOW_MISSING_FLEET= [baseline A/B: HARD RED (changed-assertion) — the task's red set is NOT a subset of the develop baseline red set: added=server/shared/tests/cloudpit-goal-exit-gate.test.ts,server/shared/tests/cloudpit-goal-exit-gate.test.ts changed=server/modules/quay/tests/contracts/fleet-cli-contracts.test.ts,server/modules/voice-realtime/tests/voice-realtime-omission-fill-params-source.test.ts,server/modules/providers/tests/session-synchronizer-exclusions.test.ts,server/modules/projects/tests/session-filter-realdata.test.ts,server/modules/quay/tests/contracts/fleet-cli-contracts.test.ts,server/modules/providers/tests/session-rename-writeback.test.ts,server/modules/voice-realtime/tests/voice-realtime-omission-fill-params-source.test.ts]
- run_id：wk-prod-anchor
- session_id：d8072d7b-213e-41e0-b350-c03730df2fd9
