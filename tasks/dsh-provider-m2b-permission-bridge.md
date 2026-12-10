---
id: dsh-provider-m2b-permission-bridge
title: DSH provider M2b：ACP 权限请求接 Cloudpit 审批与无人值守 fail-closed
status: ready
labels:
  - feature
parent: null
children: []
extra:
  schema: execution
depends_on:
  - dsh-provider-m2-resident-acp
goal_ac: AC-496
---
## Proposal
Bridge only ACP permission requests with explicit allow-once and reject-once option IDs into the existing Cloudpit approval service. Preserve the option IDs verbatim. Initialize client capabilities as empty and delegate neither terminal nor filesystem access. `allow_always` and permanent whitelist semantics remain not-evaluated and unavailable.

## Plan
Route requests through the existing approval broker, normalize the ACP result without losing assistant text, and distinguish explicit rejection from cancellation. Add bounded unattended behavior: no approval writer, unattended operation, or timeout must reject within five seconds while leaving the resident process usable. Audit emitted events and test logs for secret leakage.

## AC
- [x] `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/dsh-permission-bridge.test.ts` exits 0 and verifies allow-once and reject-once option IDs reach the existing approval broker verbatim.
- [x] An approved request causes the fake ACP tool to execute; rejection produces an error result that preserves assistant text and is distinguishable from cancellation in provider events.
- [x] With unattended mode, no approval writer, and forced timeout, each test observes a rejection within 5 seconds and successfully completes a subsequent prompt on the same ACP process.
- [x] Tests assert initialized client capabilities are empty and no terminal or filesystem delegation is advertised; `allow_always` and permanent whitelist are absent and explicitly not-evaluated.
- [x] The test checks captured logs/events for fixture secret sentinels and finds none; `npm run typecheck` exits 0.

## DoD
Permission decisions are exercised end to end through the existing approval broker and ACP host using deterministic fake requests. Evidence distinguishes allow, reject, cancel, and timeout; demonstrates process reuse following fail-closed rejection; records no secret-bearing audit data; and leaves permanent authorization semantics explicitly unavailable.

## Touches
- `tasks/dsh-provider-m2b-permission-bridge.md`
- `server/shared/types/provider-message.ts`
- `server/shared/types/interfaces.ts`
- `server/modules/providers/list/dsh/provider.ts`
- `server/modules/providers/list/dsh/acp/driver.ts`
- `server/modules/providers/list/dsh/acp/permission-bridge.ts (new)`
- `server/modules/providers/list/dsh/acp/host.ts`
- `server/modules/providers/list/dsh/acp/normalizer.ts (new)`
- `server/modules/providers/list/dsh/acp/approval-bridge.ts (new)`
- `server/modules/providers/list/agy/acp/agy-acp-permissions.ts`
- `server/modules/providers/list/agy/host/agy-host-driver.provider.ts`
- `server/modules/providers/shared/base/approval-requests.service.ts`
- `server/modules/providers/tests/dsh-permission-bridge.test.ts (new)`

## Evidence
- AC1: `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/dsh-permission-bridge.test.ts` → 8/8 pass (2026-12-10). The shared registry's pending record (`input.permissionOptions`) and the fake's inbound ACP reply both carry `allow-once`/`reject-once` verbatim.
- AC2: approved fake tool → `tool_result` `isError=false`, content `fixture tool ok`; rejected run → `tool_result` `isError=true`, content `rejected`, plus `stream_delta` `fake dsh reply: reject me`. Provider events: `permission_resolved` outcome `reject`/decidedBy `client` vs outcome `cancel`/decidedBy `cancelled` (cancelled reply is ACP `{outcome:"cancelled"}`, no option selected).
- AC3: unattended (0 connected clients), writerless `submit`, and 300 ms forced-timeout arms each settle as a rejection within 5 s (measured 0 ms / ~50 ms / ~360 ms) and the next prompt completes on the same host pid with exactly one `initialize` frame in the fake's inbound log.
- AC4: initialize `clientCapabilities` deep-equals `{}`; declaration states terminal/filesystem `not-advertised`; an offered `allow_always` is never selected and a permanent-only request answers `{outcome:"cancelled"}`; `DSH_PERMANENT_PERMISSION_SEMANTICS = not-evaluated`.
- AC5: fixture sentinel `sk-dsh-fixture-sentinel-…` absent from client frames, notifications, resolution records, ACP replies and captured console output; the card shows `[redacted]` for `apiKey`/`env`/`authorization` while the non-secret `path` survives. `npm run typecheck` exits 0.
- Regression run on this branch: dsh-contract, dsh-read-facets, dsh-resident-acp, provider-runtime.service, provider-shell-facet, server-import-cycle-budget (14/14), architecture-ratchet (6/6), cloudpit-goal-exit-gate (3/3) — all pass.
- 该轴仍暗,理由:本任务只在既有 dsh/acp 目录内新增叶子模块并改既有 host/driver/provider，未新增包、目录或模块间依赖边；import-cycle 与 architecture-ratchet 判据本分支已实跑全绿，但 L_D/L_G 生成质量轴无独立读数。
