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
- [ ] `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/dsh-permission-bridge.test.ts` exits 0 and verifies allow-once and reject-once option IDs reach the existing approval broker verbatim.
- [ ] An approved request causes the fake ACP tool to execute; rejection produces an error result that preserves assistant text and is distinguishable from cancellation in provider events.
- [ ] With unattended mode, no approval writer, and forced timeout, each test observes a rejection within 5 seconds and successfully completes a subsequent prompt on the same ACP process.
- [ ] Tests assert initialized client capabilities are empty and no terminal or filesystem delegation is advertised; `allow_always` and permanent whitelist are absent and explicitly not-evaluated.
- [ ] The test checks captured logs/events for fixture secret sentinels and finds none; `npm run typecheck` exits 0.

## DoD
Permission decisions are exercised end to end through the existing approval broker and ACP host using deterministic fake requests. Evidence distinguishes allow, reject, cancel, and timeout; demonstrates process reuse following fail-closed rejection; records no secret-bearing audit data; and leaves permanent authorization semantics explicitly unavailable.

## Touches
- `tasks/dsh-provider-m2b-permission-bridge.md`
- `server/shared/types/provider-message.ts`
- `server/shared/types/interfaces.ts`
- `server/modules/providers/list/dsh/provider.ts`
- `server/modules/providers/list/dsh/acp/permission-bridge.ts (new)`
- `server/modules/providers/list/dsh/acp/host.ts`
- `server/modules/providers/list/dsh/acp/normalizer.ts (new)`
- `server/modules/providers/list/dsh/acp/approval-bridge.ts (new)`
- `server/modules/providers/list/agy/acp/agy-acp-permissions.ts`
- `server/modules/providers/list/agy/host/agy-host-driver.provider.ts`
- `server/modules/providers/shared/base/approval-requests.service.ts`
- `server/modules/providers/tests/dsh-permission-bridge.test.ts (new)`