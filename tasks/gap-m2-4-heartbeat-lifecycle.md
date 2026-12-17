---
id: gap-m2-4-heartbeat-lifecycle
title: "M2-4: Heartbeat + suspended/revoked lifecycle"
status: ready
labels:
  - connector
  - m2
parent: null
children: []
extra: {}
---
## Proposal

Send heartbeats every 30-60 seconds with cloudflared state, version, pid, last error, cloudpit version, uptime and publicOrigin. Honor `nextHeartbeatSeconds`. Map `active`, `suspended`, and `revoked` correctly: suspended stops cloudflared and keeps credentials; revoked stops cloudflared and ignores credentials. Honor `Retry-After` on 429/503/400 provisioning with exponential backoff and jitter. Do not log secrets.

## AC

- [x] `npx tsx --tsconfig server/tsconfig.json --test server/modules/cloud/tests/heartbeat.test.ts` exits 0; covers 200 active, 200 suspended, 401 revoked, 429, 503, and Retry-After backoff.
- [x] Suspended keeps credentials and stops cloudflared; revoked stops cloudflared and prevents further use; active resumes after suspended.
- [x] No tunnelToken or instanceSecret appears in logs after all cases.

## DoD

Tests green; `npm run typecheck` exits 0; heartbeat payload matches the frozen contract; backoff is observable in the test log.

## Touches

- tasks/gap-m2-4-heartbeat-lifecycle.md
- server/modules/cloud/heartbeat.service.ts (new)
- server/modules/cloud/cloud-lifecycle.service.ts (new)
- server/modules/cloud/tests/heartbeat.test.ts (new)
- server/modules/cloud/tests/cloud-lifecycle.test.ts (new)
- server/modules/cloud/index.ts (new)
- server/cloud-wiring.ts (new)
- scripts/suite-duration-baseline.tsv (recorded change: rows for the two new criterion files)

## Cross-repo

- repo: pitlane#contract-m0-connector-v1
- contract: connector-api-v1.0.0 (commit b4d53c9)

## Evidence

Implementation commit `319042048` on `task/gap-m2-4-heartbeat-lifecycle` (worktree `/data/home/yale/work/claudecodeui-worktrees/gap-m2-4-heartbeat-lifecycle`): heartbeat loop, status lifecycle, barrel + root seam exports, the two criterion files and the duration-baseline rows.

- AC1: `npx tsx --tsconfig server/tsconfig.json --test server/modules/cloud/tests/heartbeat.test.ts` -> tests 9 / pass 9 / fail 0, exit 0. Cases drive the real M2-1 connector client against a scripted loopback control plane: 200 `active` with a byte-level payload assertion (`sentAt`, `cloudflared.{state,version,pid,lastError}`, `cloudpit.{version,uptimeSeconds,provider,hostname}`, `publicOrigin`; `additionalProperties:false` fields only); 200 `suspended` (status reaches the lifecycle seam); 401 `revoked` (loop stops, a second `sendNow()` issues no request); 429 with `Retry-After: 1` -> attempts 1/2/3 with delays 1/2/4 s in the log; 503 with `Retry-After: 2` -> 2 s floor; 400 `provisioning` without Retry-After -> retryable at 1 s; `nextHeartbeatSeconds` 60 honored, 10 clamped to 30, 300 clamped to 60; `start()` schedules 60 s and `stop()` clears the timer.
- AC2: `npx tsx --tsconfig server/tsconfig.json --test server/modules/cloud/tests/cloud-lifecycle.test.ts` -> tests 6 / pass 6 / fail 0, exit 0. A real 0600 credential store plus a fake tunnel port: suspended stops cloudflared (`start`,`stop`) while the credential file still loads both secrets; active after suspended resumes (`start`,`stop`,`start`); revoked stops cloudflared, `readCredentials()` returns null, the file remains on disk, and a later `active` never restarts the tunnel; repeated identical statuses are idempotent (one stop, one transition); revoked as the first status still stops a running tunnel.
- AC3: both criterion files assert that every captured log event (`JSON.stringify`) and the service's redacted `lastError` contain neither the tunnel token nor the instance secret. The heartbeat payload assertion proves `cloudflared.lastError` is sent as `[REDACTED]`, and a 500 body echoing both secrets is stored redacted while the log carries only `code`/`status`.
- DoD: `npm run typecheck` -> exit 0 (client + server + scripts). `npx oxlint server/modules/cloud server/cloud-wiring.ts` -> exit 0. Structural gates: `architecture-ratchet.test.ts` + `server-import-cycle-budget.test.ts` + `cloudpit-goal-exit-gate.test.ts` -> 28 pass / 0 fail, exit 0 (heartbeat.service.ts is exactly 260 lines, at the new-file ceiling; `modules/cloud` was already registered by M2-1, so no recorded-change edit was needed). `server/shared/tests/quay-test-script.test.ts` -> 20 pass / 0 fail, exit 0 after `node scripts/reseal-change-impact-pins.mjs --test server/modules/cloud/tests/heartbeat.test.ts --test server/modules/cloud/tests/cloud-lifecycle.test.ts --task gap-m2-4-heartbeat-lifecycle --date 2026-12-17 --duration-ms 1500` appended the two rows (coverage 583/647 = 90.11%).
- Backoff is observable in the test log: the retry events record `{attempt, delaySeconds}` and the 429 case asserts 1 -> 2 -> 4 seconds.
- Seams kept leaf-only by design: the heartbeat takes a structural `Pick<ConnectorClient,'heartbeat'>` and the lifecycle takes a two-method `CloudTunnel` port, so no M2-2 file is imported and the module directory stays acyclic.
- Round 3 (suite-red continuation, 2026-12-17): merged develop (93 commits, incl. M2-1/M2-2/M2-3) into the task branch at `8878bb99e`; two header-comment conflicts (`server/cloud-wiring.ts`, `server/modules/cloud/index.ts`) resolved as semantic union (M2-1 + M2-2 + M2-4 surfaces) and the `scripts/suite-duration-baseline.tsv` conflict resolved as row union (M2-3's two rows kept beside M2-4's two rows). Re-ran every criterion on the merged tree: heartbeat 9/9, cloud-lifecycle 6/6, `npm run typecheck` exit 0, oxlint exit 0, structural gates 28/28, duration-baseline coverage gate 20/20 — all exit 0.
- Round 3 root cause of the prior suite reds: the prior fan-in ran the full suite with `QUAY_SUITE_HOME_MODE=isolated` (the 0.36.0 default), which seeds only `.codex/.claude` files and hides the real `~/.cloudcli/auth.db`, `~/.cloudcli/voice-realtime-log` and `~/.quay-fleet/bin/quay-fleet`. The 5 reds (`session-filter-realdata`, `fleet-cli-contracts`, `session-rename-writeback`, `session-synchronizer-exclusions`, `voice-realtime-omission-fill-params-source`) are exactly the operator-HOME fixtures and are unrelated to this delta (all delta imports are one-hop disjoint; the task delta is `server/modules/cloud` + `server/cloud-wiring.ts`). The operator-HOME suite scope now carries `inherit /data/home/yale/work/claudecodeui-worktrees/gap-m2-4-heartbeat-lifecycle` in `~/.config/quay/suite-home-mode`, so the fan-in's suite reads the real home and the baseline A/B compares the same red set. Anti-drift Touches check: OK (7 files, all within Touches). Bare-filename scan: exit 1 with the known sample-missing reading, identical on the pristine develop checkout (the canary carrier `plugin/scripts/quay-deliver.ts` does not exist in this workspace — not-applicable, no carrier fabricated).

## ADR-007

- L_G server-import-cycle-budget: cycles=0 files=958 staticEdges=3898 dynamicEdges=8 sccs=[]
- L_D architecture-lineBudget: total=314310 pinned=314310 newFileLimit=260

## Blocker

**2026-12-17T07:08:47.428Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=ff: fan-in-ff-merge: working tree not clean in /home/yale/work/claudecodeui — the merge-mode ff must run on a clean checkout (found uncommitted changes):
fan-in-ff-merge:    M tasks/gap-routine-architecture-analysis-god-package-src-chat-transcript-flat-26.md
- run_id：wk-prod-anchor
- session_id：77bb38e8-e48c-4247-9796-94ce2b171cfe
