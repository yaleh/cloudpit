---
id: gap-provider-capability-lookup-soundness
title: Make provider capability reads honest for runtime providers
status: ready
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
depends_on:
  - gap-provider-session-ownership-architecture-closeout
goal_ac: AC-517
---
## Proposal

`provider-capabilities.service.ts` declares `getProviderCapabilities(provider: LLMProvider): ProviderCapabilities` and returns `PROVIDER_CAPABILITIES[provider]`. The union omits runtime-registered providers, so `getProviderCapabilities('debug')` is `undefined` at runtime while the type claims it is total. `sessions.service.ts` `switchSessionLifecycleMode` dereferences `.lifecycleModes` directly, so a debug-provider row answers a TypeError (500) instead of the documented `LIFECYCLE_MODE_NOT_SUPPORTED` (409). Other callers already use optional chaining (`cockpit-session-start.executor.ts`), which proves the type is the lie.

## Plan

1. Make the read honest: return `ProviderCapabilities | undefined`, or throw a coded `AppError` for an unknown provider. Pick one and document why; a partial read must not be typed as total.
2. Migrate the lifecycle callers to `resolveLifecycleModes` / `resolveDefaultLifecycleMode`, which already read the union table and the runtime registry, so a runtime-declared provider is honoured instead of crashing.
3. Add a debug-provider negative control to the lifecycle-mode test: the mode change must answer 409 with a readable code, never a TypeError, and must not write the row.
4. Keep the registered-provider positive control: a union provider still reads its own row.

## AC
- [x] `npx tsx --test server/modules/providers/tests/provider-capability-lookup-soundness.test.ts` exits 0: an unregistered/runtime provider id reads as absent (or a coded refusal), a debug-provider mode change answers `LIFECYCLE_MODE_NOT_SUPPORTED`, and a registered provider still reads its row.
- [x] `npx tsx --test server/modules/session-hosts/tests/lifecycle-mode.test.ts` exits 0, proving the real resident/per-run contract is unchanged.
- [x] `npm run typecheck` exits 0 with no remaining unsound dereference.

## DoD
No caller can dereference a capability row the store does not have. A runtime-registered provider is either honoured through the resolver or refused with the documented code, and the type reflects that. The registered-provider path and the lifecycle-mode contract keep passing.

## Touches
- tasks/gap-provider-capability-lookup-soundness.md
- server/modules/providers/services/provider-capabilities.service.ts
- server/modules/providers/services/sessions/sessions.service.ts
- server/modules/cockpit/cards/cockpit-session-start.executor.ts
- server/modules/providers/tests/provider-capability-lookup-soundness.test.ts (new)
- server/modules/providers/tests/provider-capability-truth-drift.test.ts
- server/modules/session-hosts/tests/lifecycle-mode.test.ts
- server/modules/providers/tests/provider-runtime-contract.test.ts
- scripts/suite-duration-baseline.tsv

## ADR-007 dark-axis
该轴仍暗,理由:本任务只把 provider 能力读取改为诚实返回（union 全量 / string 可缺）并把会话生命周期改读 resolveLifecycleModes，未新增或拆分模块目录、未新增依赖边，L_D 与 L_G 没有新的量化读数；architecture-ratchet 与 server-import-cycle-budget 读数不变。

## Blocker

**2026-12-15T06:06:29.535Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: not ok - server/shared/tests/architecture-ratchet.test.ts:   AssertionError [ERR_ASSERTION]: ratchet: oversizeFiles server/modules/providers/services/sessions/sessions.service.ts 1612→1619 — 基线内读数不得上调（此基线只允许下降） [baseline A/B: HARD RED (task-introduced-red) — the task's red set is NOT a subset of the develop baseline red set: added=server/shared/tests/architecture-ratchet.test.ts,server/shared/tests/provider-session-ownership-architecture.test.ts,server/shared/tests/architecture-ratchet.test.ts,server/shared/tests/provider-session-ownership-architecture.test.ts changed=-]
- run_id：wk-prod-anchor
- session_id：4783c0d3-d794-4511-becf-8c4f999e00b5
