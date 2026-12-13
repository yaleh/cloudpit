---
id: gap-architecture-ratchet-instrument-repair
title: P0 架构棘轮仪器修复：provider 分支认识新 provider、可变状态只计写、260 行新文件上限与总
  burn-down、god-package 防搬迁
status: ready
labels:
  - gap
  - P0
  - architecture
parent: null
children: []
extra:
  schema: execution
depends_on: []
---
## Proposal
<!-- dedup-ref --> 2026-12-13 只读核对：`gap-archguard-duplication-and-file-size-ratchet`该任务已 superseded；其 duplicateGroups 维度已折叠进本条（Plan 7 / AC7），不再单独依赖。（同一对 ratchet 文件）；`gap-architecture-ratchet-census`（done）建立了五个维度，本条修复它们的仪器；`gap-service-line-ratchet-module-standard`（done）只把 260 行规则写进标准，本条把它变成可执行判据；`gap-service-line-ratchet-module-standard` 与 `gap-architecture-ratchet-census` 都不是重复。无 open 任务认领本机制。

四个已实测的投影塌缩：
1. `server/shared/tests/architecture-ratchet.test.ts:179-180` 的 provider 正则只认 `claude|codex|cursor|opencode`，`:72` 只豁免 `providers/list/`；当前非测试代码在 `providers/list/` 之外有 **85** 处 provider 相等分支，其中 **67** 处是 agy/codebuddy/dsh，判据完全看不见（只报 46）。
2. `:159` 把所有 `const X = new Map|Set|WeakMap` 计为 moduleMutableState；112 条里 29 条是容器构造，大量是 `ALLOWED_ENV_KEYS` 这类只读查找表。这个数不是「112 个状态机」。
3. `:68` 的 `OVERSIZE_LIMIT = 800` 与标准「约 260 行」差 3 倍；当前 560 个非测试文件 >260 行，占 313,453 行（约 71%），而 >800 行只有 74 个。`PlantUmlGraph.tsx` 拆到 794 行就刚好通过。
4. god-package 的 fileCount/entityCount 可以靠 `git mv` 满足；`claude` 的 `size-retrigg` 已经复发一次，`PlantUmlGraph` 1,820→794 后 viewport 仍有 27 文件、fanOut 338。

范围：只修测量逻辑与基线，不重构产品代码；不改变既有 legacy 800 行围栏；duplicateGroups 维度由本条同批承接（见 Plan 7 / AC7）；不做全仓 re-key。

2026-12-13 优先级调整：原依赖的 `gap-archguard-duplication-and-file-size-ratchet` 已折叠进本条；`duplicateGroups` 维度与仪器修复同批落地，不再等待一个未开工的 P2。折叠后的重复维度仍只降不升，且不改变默认 6/50 的检测实现。

## Plan
本轮第一阶段，与组合根收口并行。以新增 provider、只读集合、真实写入和超限文件迁移四类正反例核对仪器，再发布可复测基线。
1. provider 分支：从 `LLMProvider` / `PROVIDER_DESCRIPTORS` 派生 id 集；把 `providers/list/**` 与 provider 自有目录的豁免规则写成一条明确规则；当前 85 条作为一次性 RECORDED CHANGE 写入基线，之后只降不升。
2. 可变状态：只计声明之外的 `.set/.add/.delete/.clear` 与重新赋值；`new Set([...])`/`new Map([...])` 只读常量表不计；重算基线并记录 112→N。
3. 文件规模：新增文件 260 行硬上限（或 300，需在任务里写明）；legacy 800 行条目保留；增加确定性的总 burn-down 字段（每轮落地 pinned 总行数必须下降一个 human 指定的额度），只降不升。
4. god-package：给 top 10 包加 fanOut/fanIn 读数与基线；增加「只搬迁」假形态：fileCount 下降但 fanOut/行数不降 → 红。
5. shape smell：不新增棘轮；把同概念平行 union（`ArchitectureEntityKind` / `ArchitectureReadoutKindBucket` / `SemanticEntityKind`）列为只读 triage 项。
6. 为每条新读数加 false-form fixture：新 provider 分支、只读 Set vs `.set()`、261 行新文件、只搬迁拆分。
7. duplicateGroups：从 committed deterministic snapshot 读取 server/src/shared 的 duplicate group 计数（当前默认 6/50 口径为 server=0、src=0、shared=0）；baseline 记录该读数；measured > baseline 红，measured < baseline 绿并提示可下调；快照缺失 = `not-evaluated` + reason，不得静默当 0。

## AC
- [ ] AC1 **provider 分支能看见新 provider**：fixture 中 `agy/codebuddy/dsh` 相等分支使判据红；真实树以 85 条一次性基线转绿；贴 baseline 与读数。
- [ ] AC2 **可变状态语义修正**：只读 `new Set([...])` fixture 不计；`.set()` fixture 计；基线重算并贴 112→N。
- [ ] AC3 **260 行新文件上限 + burn-down**：261 行新文件 fixture 红；既有 pinned 条目不变；burn-down 字段由确定性测试强制执行。
- [ ] AC4 **god-package 防搬迁**：只降 fileCount、不降 fanOut/行数的 fixture 红；top 10 fanOut/fanIn 基线已记录。
- [ ] AC5 **既有门全绿**：`architecture-ratchet.test.ts`、`server-import-cycle-budget.test.ts`、`frontend-import-cycle-budget.test.ts` 全绿；既有五维阈值未改；duplicateGroups 的变化只按 AC7 记账；贴 tests/pass/fail。
- [ ] AC6 **anti-drift**：`git diff --name-only` 只含本任务 Touches；`anti-drift-touches-check.js --task gap-architecture-ratchet-instrument-repair --merge-target develop` → `ANTI-DRIFT OK`；未改 800 行 legacy 围栏。
- [ ] AC7 **duplicateGroups 接入且 fail-closed**：baseline 增加 `duplicateGroups`（server=0、src=0、shared=0，附来源与日期）；measured > baseline 红、measured < baseline 绿；缺失快照 = `not-evaluated` 而非 0；贴 baseline JSON、正臂/负臂/false-form 读数。

## DoD
贴出：(a) 四个新读数与旧读数的 before/after；(b) 每个 false-form fixture 的红/绿读数；(c) baseline diff 的 RECORDED CHANGE 说明；(d) 既有 ratchet/cycle 的 tests/pass/fail；(e) anti-drift 与未改阈值的证据。

## Touches
- server/shared/tests/architecture-ratchet.test.ts
- server/shared/tests/architecture-ratchet.baseline.json
- server/shared/tests/fixtures/architecture-ratchet-instrument-repair.json (new)
- server/shared/tests/architecture-ratchet-instrument-repair.test.ts (new)
- server/shared/tests/server-import-cycle-budget.test.ts
- server/shared/tests/frontend-import-cycle-budget.test.ts
- tasks/gap-architecture-ratchet-instrument-repair.md
- server/shared/tests/fixtures/architecture-ratchet-duplicates.json (new)