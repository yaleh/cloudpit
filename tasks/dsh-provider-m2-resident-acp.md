---
id: dsh-provider-m2-resident-acp
title: DSH provider M2：resident ACP 单进程多会话 host driver（resume、cancel、reconfigure、无残留）
status: ready
labels:
  - feature
parent: null
children: []
extra:
  schema: execution
depends_on:
  - dsh-provider-m1-read-facets
goal_ac: AC-495
---
## Proposal
Implement the provider's resident ACP host with one exact-pinned `@deepseek-ai/dsh@0.2.2-rc.5` `dsh --profile acp` process per user and `multiplexedHost=true`. ACP is the only agreed transport; resident priority, per-user DSH_HOME, and the `compression:none` launch patch are fixed decisions. Do not expose ACP surfaces not established by the M0 contract.

## Plan
Build the process host and ACP driver around isolated session state. Cover two-turn operation, same-cwd resume, fail-closed mismatched cwd, concurrent prompt busy handling, model and reasoning_effort set_config_option, id-less cancel notification, and bounded process-group shutdown. Keep the adapter's capability surface limited to verified ACP methods and exercise launch and cleanup through the fake plus real-path process fixtures.

## AC
- [x] `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/dsh-resident-acp.test.ts` exits 0 and proves one `dsh --profile acp` process with `multiplexedHost=true` serves two isolated sessions and two turns per session.
- [x] The same test verifies same-cwd resume succeeds, mismatched cwd fails closed, a concurrent prompt receives the defined busy result, and model/reasoning_effort use ACP `set_config_option`.
- [x] A cancel request emits the ACP cancel notification without an id; shutdown signals the process group and exits within the configured bound, with no child pid remaining after the test.
- [x] Launch arguments and environment assert exact package pin, ACP profile, per-user DSH_HOME, and `compression:none`; unsupported ACP calls are rejected without forwarding.
- [x] `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/dsh-resident-acp.test.ts` and `npm run typecheck` both exit 0.

## DoD
The host is exercised through provider session operations, not just helper calls. Tests establish the one-process/many-session invariant, cwd isolation, turn/resume behavior, cancellation wire shape, bounded process-group cleanup, and fail-closed handling for unsupported methods. Real external ACP behavior remains not-evaluated beyond any explicit evidence captured by the tests.

## Evidence
Verified on the task branch after merging develop `3fb5cac2d` into the worktree:

- `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/dsh-resident-acp.test.ts` → 4/4 pass: one pid with `multiplexedHost=true` serving two sessions × two turns; same-cwd resume and fail-closed mismatched cwd; busy refusal never written to the wire; id-less `session/cancel` with the process accepting the next turn; `session/set_config_option` for model and reasoning_effort; unsupported `session/load` refused client-side; bounded group shutdown with a spawned same-group descendant gone.
- `npm run typecheck` → exit 0 (client, server, scripts).
- Sibling reds fixed rather than left: `dsh-contract.test.ts`, `dsh-read-facets.test.ts` (M1 caps row updated to the M2 resident driver), the debug-agent host-driver criterion's multiplexedHost negative control (dsh is now the one declared true row), `cloudpit-goal-exit-gate` and `server-import-cycle-budget` structural pins registering the new `dsh/acp` directory. All 47 dsh + structural cases and 70 capability/session-adjacent cases pass together after the develop merge.
- The fake `dsh` is the committed M0 fake plus test-only observation knobs (`FAKE_DSH_FRAME_LOG`, `FAKE_DSH_DESCENDANT_PID_FILE`); no real DSH credential was used. Real prompt/permission behaviour stays not-evaluated for M3's real-app task.

## ADR-007
该轴仍暗,理由:M2 新增 dsh/acp 生产子包并把 capability 行改为 resident，但本任务未运行 archguard，L_D/L_G 结构读数未采集。

## Touches
- `tasks/dsh-provider-m2-resident-acp.md`
- `server/shared/types/provider-message.ts`
- `server/shared/types/interfaces.ts`
- `server/modules/providers/list/dsh/provider.ts`
- `server/modules/providers/services/provider-capabilities.service.ts`
- `server/modules/providers/list/dsh/acp/driver.ts (new)`
- `server/modules/providers/list/dsh/acp/host.ts (new)`
- `server/modules/providers/list/dsh/acp/session-state.ts (new)`
- `server/modules/providers/tests/dsh-resident-acp.test.ts (new)`
- `server/modules/providers/tests/dsh-read-facets.test.ts`
- `server/modules/providers/tests/fixtures/fake-dsh.mjs`
- `server/modules/debug-agent/tests/debug-agent-host-driver.test.ts`
- `server/shared/tests/cloudpit-goal-exit-gate.test.ts`
- `server/shared/tests/cloudpit-goal-exit-gate.baseline.json`
- `server/shared/tests/server-import-cycle-budget.test.ts`
- `server/shared/tests/server-import-cycle-budget.baseline.json`