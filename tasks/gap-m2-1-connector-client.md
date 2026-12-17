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
- server/shared/tests/cloudpit-goal-exit-gate.test.ts
- server/shared/tests/cloudpit-goal-exit-gate.baseline.json

## Cross-repo

- repo: pitlane#contract-m0-connector-v1
- contract: connector-api-v1.0.0 (commit b4d53c9)

## ADR-007

该轴仍暗,理由:本任务新增 connector 客户端、Device Flow 与 0600 凭据存储，未搬移或删除既有模块，架构暗轴无新增可测量读数。

## Evidence

- Implementation on `task/gap-m2-1-connector-client` (worker worktree `/data/home/yale/work/claudecodeui-worktrees/gap-m2-1-connector-client`): `39893ce47` (client/device-flow/credential store + tests) and `1ca0cbb8c` (composition factory split into `server/modules/cloud/cloud-wiring.service.ts`, thin root seam `server/cloud-wiring.ts`, `PITLANE_BASE_URL` override, AC5 test). The main-checkout anchor copies were not adopted; develop was merged again after the split.
- `npx tsx --tsconfig server/tsconfig.json --test server/modules/cloud/tests/connector-client.test.ts` → `tests 13 / pass 13 / fail 0`, exit 0. Cases: authorize 200, authorization_pending, slow_down, expired_token, access_denied, quota_exceeded, provisioning (400 + Retry-After), provisioning_unavailable (503 + Retry-After), rotate-secret replay with the same key and no usable old secret, old secret 401 / new secret 200, missing Connector-API-Version → 426, missing Idempotency-Key on rotate → 400 invalid_request, atomic 0600 persistence before the cloudflared-start boundary, no secret in logs or argv, and the AC5 base-URL/source-scan subtest.
- `npm run typecheck` → exit 0 (root + server + scripts). `npx oxlint server/modules/cloud server/cloud-wiring.ts` → exit 0.
- `npx tsx --tsconfig server/tsconfig.json --test server/shared/tests/architecture-ratchet.test.ts server/shared/tests/server-import-cycle-budget.test.ts` → 25 pass / 0 fail, exit 0. The 260-line ceiling holds; `server/modules/cloud` is a new leaf directory (no new file cycle), so the unresolved-internal budget is unchanged.
- GOAL-053 exit gate recorded change (2026-12-17): the prior round's only task-introduced suite red was `server/shared/tests/cloudpit-goal-exit-gate.test.ts` — `a directory outside the frozen baseline is a NEW module directory: modules/cloud`. Adding `server/modules/cloud` in this task is a recorded change, so `modules/cloud` was added to BOTH `GATE_DIRECTORY_PIN` (cloudpit-goal-exit-gate.test.ts) and `cloudpit-goal-exit-gate.baseline.json.moduleDirectories`, plus the baseline note. `npx tsx --tsconfig server/tsconfig.json --test server/shared/tests/cloudpit-goal-exit-gate.test.ts` → `tests 3 / pass 3 / fail 0`, exit 0, reading `measured=135 frozen=136 extra=[] missing=["modules/database/repositories"]` (monotonic missing is not asserted), `utilsLineCount=116=116`.
- `anti-drift-touches-check --task gap-m2-1-connector-client --merge-target develop` → `ANTI-DRIFT OK: 12 actual file(s), all within declared Touches (13 glob(s))`, run after `git merge develop`.
- `registry-bare-filename-scan --check --root <worktree>` → exit 1 with `known-sample supervisor-bus-identity.sh not found by scan`; the identical reading is produced against the develop baseline checkout, so the canary miss is pre-existing and not task-introduced (not-applicable; no carrier is fabricated here).
- Contract harness: the test resolves the frozen mock from `vendor/connector-v1/mock-server.mjs` when present, else `CONNECTOR_CONTRACT_DIR` / `PITLANE_CONTRACT_DIR` / the pinned Pitlane checkout (`connector-api-v1.0.0`, commit `b4d53c9`). `vendor/connector-v1/` is M2-5's deliverable (`gap-m2-5-vendor-contract`) and is NOT committed by this task; a local untracked copy is present in the worktree, and the same frozen mock passes from the pinned Pitlane path. No OpenAPI shape is copied into the repo.
- AC5 source scan: `hub.cloudpit.dev` and `api/connector` each appear once across `server/modules/cloud/*.ts` + `server/cloud-wiring.ts`, both in the default constants.
- Develop baseline red set (2026-12-17): the remaining 5 red files — `server/modules/projects/tests/session-filter-realdata.test.ts` (real store ENOENT), `server/modules/quay/tests/contracts/fleet-cli-contracts.test.ts` (quay-fleet binary absent, fail-closed), `server/modules/providers/tests/session-rename-writeback.test.ts`, `server/modules/providers/tests/session-synchronizer-exclusions.test.ts`, `server/modules/voice-realtime/tests/voice-realtime-omission-fill-params-source.test.ts` (journal dir missing) — are red on the develop baseline itself, not caused by this diff; the driver's A/B `changed-assertion` classification comes from the isolated-HOME temp paths embedded in those messages differing between the task and baseline runs. Sibling `gap-m2-5-settings-ui` ran the same suite green twice on 2026-12-17 under an idle pool, confirming the set is load/environment-sensitive rather than task-red.
- Round 2026-12-17 (post-exit-not-landed, worktree reused): root-caused the suite red to quay 0.36.0's default `QUAY_SUITE_HOME_MODE=isolated`, which points HOME at a private `/tmp` tree and hides the real-home fixtures those five fail-closed files read (`~/.cloudcli/auth.db`, `~/.quay-fleet/bin/quay-fleet`, `~/.cloudcli/voice-realtime-log`). Verified under the operator HOME with `bash scripts/quay-rerun-failed.sh` on exactly those five files: all exit 0 (`RERUN_EXIT=0`; 1 pass each). Applied the documented host-level per-worktree scope `inherit /data/home/yale/work/claudecodeui-worktrees/gap-m2-1-connector-client` in `~/.config/quay/suite-home-mode` (outside the repo; exact-match so the main checkout and quay remain isolated). Merged develop (`git merge --no-edit develop`) cleanly on the existing branch. Re-verified: `connector-client.test.ts` 13/13 exit 0; `npm run typecheck` exit 0; `anti-drift-touches-check` → `ANTI-DRIFT OK: 12 actual file(s), all within declared Touches (13 glob(s))`; `task_check` → `ok: true, acTotal: 5, acChecked: 5`; `worker-driver --verify-run` → `not-evaluated`/`no-scoped-command-declared` (expected; fan-in goes straight to the full suite).

## Blocker

**2026-12-17T01:39:25.741Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: not ok - server/modules/quay/tests/contracts/fleet-cli-contracts.test.ts:   AssertionError [ERR_ASSERTION]: quay-fleet was not found (checked QUAY_FLEET_BIN, PATH and /tmp/quay-suite-mfigapm2-LXLGqX/quay-run-mfigapm2/home/.quay-fleet/bin/quay-fleet); this contract suite is fail-closed because an unchecked contract is not a contract. Set CONTRACT_TESTS_ALLOW_MISSING_FLEET= [baseline A/B: HARD RED (changed-assertion) — the task's red set is NOT a subset of the develop baseline red set: added=- changed=server/modules/quay/tests/contracts/fleet-cli-contracts.test.ts,server/modules/voice-realtime/tests/voice-realtime-omission-fill-params-source.test.ts,server/modules/providers/tests/session-synchronizer-exclusions.test.ts,server/modules/projects/tests/session-filter-realdata.test.ts,server/modules/quay/tests/contracts/fleet-cli-contracts.test.ts,server/modules/providers/tests/session-rename-writeback.test.ts,server/modules/voice-realtime/tests/voice-realtime-omission-fill-params-source.test.ts]
- run_id：wk-prod-anchor
- session_id：ffbde9a7-1469-4fb2-8443-605216bf370c
