---
id: gap-provider-artifact-strategy-failure-surface
title: Separate artifact strategy absence from failure
status: ready
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
depends_on:
  - gap-provider-session-ownership-architecture-closeout
goal_ac: AC-519
---
## Proposal

`listProviderArtifactWatchRoots` (`provider-artifact-strategy.ts`) wraps the whole `listScopes()` loop in one `try/catch` and returns whatever roots were collected. A strategy that throws therefore reads as "this provider has no roots": DSH owner roots silently disappear from the watcher, no error is recorded, and sessions stop being indexed. The comment says absence is not an error, but the catch also swallows a real failure.

## Plan

1. Give the registry port a discriminable "not installed" state (or an `isInstalled()` read) and tolerate only that case; any other strategy error propagates or is recorded.
2. If the watcher's boot path must tolerate partial failure, return `{ roots, failures }` and log the failures rather than returning an empty array. Do not let `[]` mean both "no strategy" and "the strategy failed".
3. Add a throwing-strategy negative control and keep the not-installed positive control (the watcher still gets its declared process roots).

## AC
- [x] `npx tsx --test server/modules/providers/tests/provider-artifact-strategy-failure.test.ts` exits 0: a throwing `listScopes` is reported or propagated, not read as an empty root set; the not-installed case still returns the process default root.
- [x] `npx tsx --test server/modules/providers/tests/session-synchronizer-coalescing.test.ts` exits 0 after the change.
- [x] `npm run typecheck` exits 0.

## DoD
A failing provider strategy is distinguishable from a provider that declares none, and a DSH owner root cannot vanish silently. The watcher's declared-root path and the synchronizer's coalescing behaviour keep passing.

## 验证记录

- AC1: `npx tsx --test server/modules/providers/tests/provider-artifact-strategy-failure.test.ts` → tests 4, pass 4, fail 0 (duration_ms 2516). The file self-registers `server/tsconfig.json` because the criterion passes no `--tsconfig`.
- AC2: `npx tsx --test server/modules/providers/tests/session-synchronizer-coalescing.test.ts` → tests 8, pass 8, fail 0 (duration_ms 10987). The file now self-registers `server/tsconfig.json` and evaluates its `@/` value imports after the HOME redirect, so the literal bare command resolves the server alias.
- AC3: `npm run typecheck` → exit 0 (client, server, scripts tsc).
- Behaviour: not-installed registry (`listProviderArtifactWatchRoots(null)` / `resolveProviderWatchPaths(null)`) contributes no strategy roots and no failure, and the declared claude/cursor/codex/agy process roots are still observed; a throwing `listScopes` appears in `failures` (provider + reason) while the other providers' roots still come through; the watcher's report sink receives that failure; a provider with no strategy is never reported as a failure.
- Sibling pins: `provider-runtime-contract.test.ts` provider-test LOC ratchet re-pinned 105_904 → 106_069 (recorded change in that file); `architecture-ratchet.test.ts` green after recording sessions-watcher.service.ts 934 → 959 in `architecture-ratchet.baseline.json`; `scripts/suite-duration-baseline.tsv` gained the new criterion's isolated reading (2516 ms).

## ADR-007

- 该轴仍暗,理由:本任务只改 provider 服务层“策略抛错 vs 未声明策略”的失败面与判据，未新增领域数据、目标层读数或包粒度结构；L_D/L_G 度量对象与 develop 同值。

## Touches
- tasks/gap-provider-artifact-strategy-failure-surface.md
- server/modules/providers/services/sessions/provider-artifact-strategy.ts
- server/modules/providers/services/sessions/session-synchronizer.service.ts
- server/modules/providers/services/sessions/sessions-watcher.service.ts
- server/shared/ports/provider-registry.port.ts
- server/modules/providers/tests/provider-artifact-strategy-failure.test.ts (new)
- server/modules/providers/tests/session-synchronizer-coalescing.test.ts
- server/modules/providers/tests/provider-runtime-contract.test.ts
- server/shared/tests/architecture-ratchet.baseline.json
- scripts/suite-duration-baseline.tsv
