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
2. Move the lifecycle-mode resolution out of `sessions.service.ts` into a sibling module (for example `server/modules/providers/services/sessions/session-lifecycle-mode.ts`) and have the service delegate. `sessions.service.ts` is grandfathered in the architecture ratchet at 1612 lines and that baseline may only fall: this change must not add lines to it (the first attempt exited-not-landed at 1612→1619 for exactly this reason).
3. Migrate the lifecycle callers to `resolveLifecycleModes` / `resolveDefaultLifecycleMode`, which already read the union table and the runtime registry, so a runtime-declared provider is honoured instead of crashing.
4. Add a debug-provider negative control to the lifecycle-mode test: the mode change must answer 409 with a readable code, never a TypeError, and must not write the row.
5. Keep the registered-provider positive control: a union provider still reads its own row.

## AC
- [x] `npx tsx --test server/modules/providers/tests/provider-capability-lookup-soundness.test.ts` exits 0: an unregistered/runtime provider id reads as absent (or a coded refusal), a debug-provider mode change answers `LIFECYCLE_MODE_NOT_SUPPORTED`, and a registered provider still reads its row.
- [x] `npx tsx --test server/modules/session-hosts/tests/lifecycle-mode.test.ts` exits 0, proving the real resident/per-run contract is unchanged.
- [x] `npx tsx --test server/shared/tests/architecture-ratchet.test.ts` exits 0 with `sessions.service.ts` at or below its pinned 1612 lines.
- [x] `npm run typecheck` exits 0 with no remaining unsound dereference.

## DoD
No caller can dereference a capability row the store does not have. A runtime-registered provider is either honoured through the resolver or refused with the documented code, and the type reflects that. The registered-provider path, the lifecycle-mode contract and the architecture ratchet keep passing, with `sessions.service.ts` no larger than its pinned reading.

## Touches
- tasks/gap-provider-capability-lookup-soundness.md
- server/modules/providers/services/provider-capabilities.service.ts
- server/modules/providers/services/sessions/sessions.service.ts
- server/modules/providers/services/sessions/session-lifecycle-mode.ts (new)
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

- 未落地原因：`sessions.service.ts` 1612→1619 触发 oversize 棘轮（基线内只许降）。修法已写入 Plan 第 2 步：把生命周期解析搬进 `session-lifecycle-mode.ts`，服务只委托。
- run_id：wk-prod-anchor
- session_id：4783c0d3-d794-4511-becf-8c4f999e00b5

## Evidence

Round 2026-12-15 (worktree `gap-provider-capability-lookup-soundness`, branch `task/gap-provider-capability-lookup-soundness`):

- AC1 — `npx tsx --test server/modules/providers/tests/provider-capability-lookup-soundness.test.ts` → tests 4, pass 4, fail 0. An unregistered id reads absent (`undefined`), the debug-provider mode change answers `LIFECYCLE_MODE_NOT_SUPPORTED` (409) and writes no row, a registered union provider still reads its row, and a runtime-declared provider is honoured through the resolver.
- AC2 — `npx tsx --test server/modules/session-hosts/tests/lifecycle-mode.test.ts` → tests 9, pass 9, fail 0 (the file self-registers `server/tsconfig.json`, so the literal bare command runs).
- AC3 — `npx tsx --test server/shared/tests/architecture-ratchet.test.ts` → tests 9, pass 9, fail 0; `sessions.service.ts` measures 1569 lines, BELOW the 1612 pin (the lifecycle-mode resolution moved to `session-lifecycle-mode.ts`, the service delegates). `provider-session-ownership-architecture.test.ts` → tests 6, pass 6; `server-import-cycle-budget.test.ts` → 31 pass.
- AC4 — `npm run typecheck` exits 0 (`tsc --noEmit` over root, server and scripts).
- Consumers re-run green: `provider-runtime-contract.test.ts` (LOC ratchet re-pinned 106,129 → 106,294 for the merged union corpus), `mcp-session-lifecycle`, `cockpit-session-start-model-selection`, `cockpit-session-executors`, `provider-runtime.service`, `codex-resident-capabilities`, `mcp-session-create-library-model` — 62 pass, 0 fail.
- Anti-drift Touches: 8 changed files, all within the declared Touches.
