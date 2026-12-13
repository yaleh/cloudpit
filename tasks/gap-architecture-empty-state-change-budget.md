---
id: gap-architecture-empty-state-change-budget
title: Architecture 空状态变化影响预算：以 architecture-empty-state-scope-causes 为样本，验证
  owner-out 非 i18n ≤ 2、i18n 人工编辑 0、完整性判据仍绿
status: ready
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
depends_on:
  - architecture-empty-state-scope-causes
---
## Proposal

<!-- dedup-ref --> 2026-12-13 只读检查：`task_get gap-architecture-empty-state-change-budget` → no such task；`task_list prefix=gap-architecture-empty-state` → 0；磁盘无同名文件。样本任务 `architecture-empty-state-scope-causes` 已存在且 status=todo，本任务 `depends_on` 它；**不是重复实现**：样本负责行为/分类器/i18n 文案，本任务只做**变更影响预算的验收与记录**，防止样本以“改 12 个 locale + 散落文件”的方式完成。

**矩阵证据（只读，2026-12-13）**：最近三个 done architecture view/filter 任务 Work 70 个，owner-in 26（37.1%），owner-out 44（62.9%）；其中 **36 个是 i18n**（12 locale × 3 任务），占 Work 的 **36/70 = 51.4%**；非 i18n owner-out 只有 8 个（playwright/e2e、App/WorkspaceMain、shared api）。本任务要求样本把“逻辑变化”限制在 architecture 模块内，把 i18n 变成**单一源 + 生成**或**诊断文案 en fallback**，而不是手工改 12 个 locale。

**目标（样本完成后验收）**：
- 样本的实际归属 diff 中，owner-out **非 i18n** 文件 ≤ 2；
- i18n **人工编辑 0**：locale 变更必须来自单一 message catalog/生成命令，或诊断键走 en fallback（只改 en + fallback 机制）；
- `i18nArchitectureTabCompleteness` 仍绿；
- 记录样本的矩阵行，并与 70 / 26（37.1%）/ 44（62.9%）/ 36（51.4%）对比。

**非目标**：不在本任务修改样本代码；不重跑全量 suite；不放宽阈值。若样本以手工 12-locale 编辑完成，本任务不得勾选，必须记录违反项并提出样本修正或后续任务。

## Plan

1. 等样本 `architecture-empty-state-scope-causes` 完成；读取其 `## Touches` 与任务记录的 actual diff。
2. 用矩阵口径计算样本的 Actual∩Touches、Work、owner-in/out（owner = `src/modules/architecture/**` + `server/modules/architecture/**`），把 owner-out 分成 i18n / test pin / 其它；**其它 ≤ 2**。
3. i18n 来源审计：定位样本的 message source（catalog/生成脚本/en fallback）；对 `src/modules/i18n/locales/**` 的 diff 逐文件判断是生成输出还是手工 key 编辑；要求人工编辑 0，并贴出源文件 + 生成命令（或 fallback 机制）。
4. 跑 `npx vitest run src/modules/architecture/tests/i18nArchitectureTabCompleteness.test.ts` exit 0。
5. 把样本矩阵行、owner-out 清单、i18n 来源、完整性读数写入完成记录；若预算未达，记录违反项与 follow-up，不勾选。
6. 本任务自身只改任务文件（自触）；不修改代码。

## AC

- [ ] AC1 **样本实际 diff 可计量**：样本 `status=done`；贴出它的实际归属 diff（first-parent 非 merge commits ∩ `## Touches`，或任务记录的 own increment），Work、owner-in/out 计数；**owner-out 非 i18n ≤ 2**，并列出这 ≤2 个文件及其接缝类型。
- [ ] AC2 **i18n 人工编辑 0**：定位样本的单一 message source（catalog/生成脚本/en fallback）；`src/modules/i18n/locales/**` 的样本 diff 能由该来源生成或由 fallback 机制覆盖；贴源文件、生成命令/机制与逐文件判断；**手工 key 编辑 = 0**。
- [ ] AC3 **完整性判据仍绿**：`npx vitest run src/modules/architecture/tests/i18nArchitectureTabCompleteness.test.ts` exit 0；贴 tests/pass/fail。
- [ ] AC4 **矩阵记录**：把样本矩阵行（Touches / Actual∩Touches / Work / owner-in/out / 测试钉 / i18n）写入完成记录，并与 70 / 26（37.1%）/ 44（62.9%）/ 36（51.4%）对比；若 owner-out 非 i18n >2 或 i18n 人工编辑 >0，AC4 不得通过。
- [ ] AC5 **只读边界**：本任务 `git diff --name-only` 只有 `tasks/gap-architecture-empty-state-change-budget.md`；未修改代码/i18n；`ANTI-DRIFT OK`。
- [ ] AC6 **失败路径**：若样本未达预算，记录具体违反项（文件/键/手工编辑证据）与 follow-up 建议，任务保持未完成；不得改阈值或把违反项解释为“可接受”。

## DoD

样本完成后，真实读取其 land 证据并产出预算报告：

(a) 样本 actual diff、Work、owner-in/out、owner-out 非 i18n ≤2 的完整清单；
(b) i18n 单一源/生成命令或 en fallback 机制，以及 `src/modules/i18n/locales/**` 为生成输出的证据；
(c) `i18nArchitectureTabCompleteness` 的 tests/pass/fail；
(d) 样本矩阵行与 70/26/44/36 的对比；
(e) 本任务自身只改任务文件的 diff 与 anti-drift 读数；
(f) 若预算未达，完整违反项与 follow-up。

若样本已手工编辑 12 locale，或 owner-out 非 i18n >2，本任务保持未完成并记录；不得以“测试绿了”代替预算验收。

## Touches

- tasks/gap-architecture-empty-state-change-budget.md
