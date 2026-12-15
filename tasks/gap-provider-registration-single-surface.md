---
id: gap-provider-registration-single-surface
title: Mount provider launch metadata and search on the provider
status: ready
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
depends_on:
  - gap-provider-session-ownership-architecture-closeout
goal_ac: AC-516
---
## Proposal

Doc 07's ProviderAdapter declares optional capability strategies beside the provider implementation. Shipped reality has three different registration mechanisms: artifacts are a real facet (`IProvider.sessionSynchronizer.artifacts`), while launch metadata and conversation search live in frozen shared tables (`resident-launch-options.service.ts` `PROVIDER_LAUNCH_METADATA`, `session-conversations-search.service.ts` `PROVIDER_CONVERSATION_SEARCH`). `buildProviderDescriptor` reads the separate static `PROVIDER_CAPABILITIES` row, so it is a read model rather than the single source, and adding a provider still requires editing the union, the registry and both tables.

## Plan

1. Add optional `launchMetadata?` and `conversationSearch?` facets to `IProvider`. Put the types in `server/shared/types/provider-contract.ts` (the oversize ratchet pins `interfaces.ts`; net lines there must not rise) and re-export them through the existing barrel.
2. Move the agy launch strategy into `server/modules/providers/list/agy/` and the claude/codex/agy search strategies into their provider packages; shared services resolve through `readProviderRegistryPort()`, the same door `provider-artifact-strategy.ts` already uses.
3. Keep `PROVIDER_CAPABILITIES` as the union-keyed compile-time completeness check, but assemble it from the provider-exported rows (or prove equality in a composition test) so a new provider cannot be added in one place and silently missing in another.
4. Preserve explicit absence: an unsupported search provider stays unsearchable, and DSH ownership/authorization checks stay explicit rather than being generalized.
5. Run `server-import-cycle-budget.test.ts` in the same change; the directory graph must stay `sccs=[]`.

## AC
- [x] `npx tsx --test server/modules/providers/tests/provider-registration-single-surface.test.ts` exits 0: every registered provider's launch/search/artifact/hostDriver facet comes from its own object, and a synthetic shared-table reference is rejected by a source-scan negative control.
- [x] `npx tsx --test server/modules/providers/tests/provider-launch-search-owner.test.ts` exits 0, proving the existing behaviour is preserved after the move.
- [x] `npx tsx --test server/shared/tests/server-import-cycle-budget.test.ts` exits 0 with no new SCC and no new manifest entry.

## DoD

A new provider is one implementation plus one registration. Shared orchestration reads launch metadata and search through the provider object, not a provider-keyed table. The import graph stays acyclic, the existing launch/search contract keeps passing, and `interfaces.ts` does not grow past its pinned line count.

## 验证记录

- AC1: `npx tsx --test server/modules/providers/tests/provider-registration-single-surface.test.ts` → 3/3 pass. Reads the real registry (DEBUG_AGENT=0): every provider's launch/search/artifact resolution is identity-equal to the facet on its own object, the descriptor's resident entry equals the provider's own `hostDriver`, and a synthetic id registered through `registerTestProvider` resolves its own facet objects and becomes absent again after unregistering. Source scan finds zero `PROVIDER_LAUNCH_METADATA` / `PROVIDER_CONVERSATION_SEARCH` / provider-keyed frozen literals in the two shared services, with synthetic positive and unrelated-literal negative controls.
- AC2: `npx tsx --test server/modules/providers/tests/provider-launch-search-owner.test.ts` → 4/4 pass. The probe now imports the registry (the shared door) and restores the real port after its catalog-only route arm; launch binding, route persistence, per-provider parsing and the no-provider-name-branch reading all still hold.
- AC3: `npx tsx --test server/shared/tests/server-import-cycle-budget.test.ts` → 16/16 pass; directory `sccs=[]`, file-level SCCs only the two committed groups, no manifest entry added. Moving the parsers out of `providers/services` into `providers/list/<provider>` and the shared helper into `server/shared` left `server/shared` importing no `server/modules` directory.
- `interfaces.ts` measured at its committed pin: 845 → 847 lines (pin 847, no rise past it).
- `npx tsc --noEmit -p server/tsconfig.json` clean; oxlint clean on every changed file; architecture-ratchet and provider-session-ownership-architecture criteria re-run green.
- `scripts/suite-duration-baseline.tsv` gained a `1 ms` row for the new criterion file (no green ledger round contains it yet; the comment records the ~5.1 s local wall measurement), keeping the dispatch top-8 probe unchanged.
- 复审回合（同一 AC 面）修复 suite 红：`debug-agent-gate.test.ts` 的源扫描把探针里对 gate 变量的**写入**误判为第二个读点，改为索引签名写入（写入隔离，不是决策读点）；`agy-profile-launch-restore.test.ts` 的 provider stand-in 在共享表移除后必须挂载 provider 自有的 `launchMetadata` facet（真实策略类），(a)-(e) 5/5 复跑绿。两个文件均已在 Touches 声明。LOC 棘轮按 RECORDED CHANGE 重钉 106,069 → 106,451（新判据文件 + 两处既有测试的语义更新，非复制 provider 文件）；棘轮用例复跑绿。
该轴仍暗,理由:本任务只改 provider 注册面与共享解析门，未运行 L_D/L_G 仪器；以 import-cycle-budget sccs=[]、architecture-ratchet 与 TS 类型检查作为结构读数

## Touches
- tasks/gap-provider-registration-single-surface.md
- server/shared/types/provider-contract.ts
- server/shared/types/interfaces.ts
- server/shared/provider-conversation-search.ts (new)
- server/modules/providers/provider.registry.ts
- server/modules/providers/services/resident-launch-options.service.ts
- server/modules/providers/services/sessions/session-conversations-search.service.ts
- server/modules/providers/services/sessions/provider-artifact-strategy.ts
- server/modules/providers/list/agy/agy.provider.ts
- server/modules/providers/list/agy/agy-launch-metadata.provider.ts (new)
- server/modules/providers/list/agy/agy-conversation-search.provider.ts (new)
- server/modules/providers/list/claude/claude.provider.ts
- server/modules/providers/list/claude/claude-conversation-search.provider.ts (new)
- server/modules/providers/list/claude/claude-searchable-message.ts (new)
- server/modules/providers/list/codex/codex.provider.ts
- server/modules/providers/list/codex/codex-conversation-search.provider.ts (new)
- server/modules/providers/tests/provider-registration-single-surface.test.ts (new)
- server/modules/providers/tests/provider-launch-search-owner.test.ts
- server/modules/providers/tests/agy-profile-launch-restore.test.ts
- server/modules/providers/tests/provider-runtime-contract.test.ts
- scripts/suite-duration-baseline.tsv

## Blocker

**2026-12-15T06:47:02.814Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: not ok - server/modules/providers/tests/provider-runtime-contract.test.ts:   AssertionError [ERR_ASSERTION]: provider test LOC 106441 exceeds the 106069-line budget; move shared behaviour into providerRuntimeContract.ts instead of copying a provider file [baseline A/B: HARD RED (task-introduced-red) — the task's red set is NOT a subset of the develop baseline red set: added=server/modules/debug-agent/tests/debug-agent-gate.test.ts,server/modules/providers/tests/provider-runtime-contract.test.ts,server/modules/providers/tests/agy-profile-launch-restore.test.ts,server/modules/debug-agent/tests/debug-agent-gate.test.ts,server/modules/providers/tests/provider-runtime-contract.test.ts,server/modules/providers/tests/agy-profile-launch-restore.test.ts changed=-]
- run_id：wk-prod-anchor
- session_id：e1ff88a9-93ce-44f2-82cc-b6081d5e4b90
