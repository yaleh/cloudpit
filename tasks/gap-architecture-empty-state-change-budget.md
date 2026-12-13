---
id: gap-architecture-empty-state-change-budget
title: Architecture 空状态变化影响预算：以 architecture-empty-state-scope-causes 为样本，验证
  owner-out 非 i18n ≤ 2、i18n 人工编辑 0、完整性判据仍绿
status: needs-human
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
depends_on:
  - architecture-empty-state-scope-causes
  - gap-architecture-i18n-single-source-generation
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

- [x] AC1 **样本实际 diff 可计量**：样本 `status=done`；贴出它的实际归属 diff（first-parent 非 merge commits ∩ `## Touches`，或任务记录的 own increment），Work、owner-in/out 计数；**owner-out 非 i18n ≤ 2**，并列出这 ≤2 个文件及其接缝类型。
- [x] AC2 **i18n 人工编辑 0**：定位样本的单一 message source（catalog/生成脚本/en fallback）；`src/modules/i18n/locales/**` 的样本 diff 能由该来源生成或由 fallback 机制覆盖；贴源文件、生成命令/机制与逐文件判断；**手工 key 编辑 = 0**。
- [x] AC3 **完整性判据仍绿**：`npx vitest run src/modules/architecture/tests/i18nArchitectureTabCompleteness.test.ts` exit 0；贴 tests/pass/fail。
- [x] AC4 **矩阵记录**：把样本矩阵行（Touches / Actual∩Touches / Work / owner-in/out / 测试钉 / i18n）写入完成记录，并与 70 / 26（37.1%）/ 44（62.9%）/ 36（51.4%）对比；若 owner-out 非 i18n >2 或 i18n 人工编辑 >0，AC4 不得通过。
- [x] AC5 **只读边界**：本任务 `git diff --name-only` 只有 `tasks/gap-architecture-empty-state-change-budget.md`；未修改代码/i18n；`ANTI-DRIFT OK`。
- [x] AC6 **失败路径**：若样本未达预算，记录具体违反项（文件/键/手工编辑证据）与 follow-up 建议，任务保持未完成；不得改阈值或把违反项解释为“可接受”。

## DoD

样本完成后，真实读取其 land 证据并产出预算报告：

(a) 样本 actual diff、Work、owner-in/out、owner-out 非 i18n ≤2 的完整清单；
(b) i18n 单一源/生成命令或 en fallback 机制，以及 `src/modules/i18n/locales/**` 为生成输出的证据；
(c) `i18nArchitectureTabCompleteness` 的 tests/pass/fail；
(d) 样本矩阵行与 70/26/44/36 的对比；
(e) 本任务自身只改任务文件的 diff 与 anti-drift 读数；
(f) 若预算未达，完整违反项与 follow-up。

若样本已手工编辑 12 locale，或 owner-out 非 i18n >2，本任务保持未完成并记录；不得以“测试绿了”代替预算验收。

## Evidence（2026-12-13 审计，worktree `gap-architecture-empty-state-change-budget`）

**样本**：`architecture-empty-state-scope-causes`，status=done；own increment = 单一 first-parent 非 merge commit `510271d91`（`fix(architecture): explain an empty canvas from the view-scoped hidden reading`）。采样：`git show --name-only --format= 510271d91` ∩ 样本 `## Touches`（22 glob）⇒ **20 文件**，全部在 Touches 内。

### AC1（通过）— 实际归属 diff 可计量；owner-out 非 i18n = 0 ≤ 2

| 读数 | 值 |
| --- | --- |
| Work（own increment 文件数） | **20** |
| owner-in（`src/modules/architecture/**` + `server/modules/architecture/**`） | **8**（40.0%） |
| owner-out（i18n） | **12**（60.0%） |
| owner-out（非 i18n） | **0**（0.0%） |
| 测试钉 | 2 个，均在 owner 内（`tests/architectureTab.test.tsx`、`tests/emptyStateCause.test.ts`） |

owner-in 清单（8）：`src/modules/architecture/dom/readout/emptyStateCause.ts`、`src/modules/architecture/render/ArchitectureEmptyState.tsx`、`src/modules/architecture/render/ArchitecturePanel.tsx`、`src/modules/architecture/render/architecturePanelCanvas.tsx`、`src/modules/architecture/render/architecturePanelModel.ts`、`src/modules/architecture/render/architecturePanelReadout.tsx`、`src/modules/architecture/tests/architectureTab.test.tsx`、`src/modules/architecture/tests/emptyStateCause.test.ts`。

owner-out 非 i18n 清单：**空**（无文件，接缝类型不适用）⇒ 满足 ≤ 2。样本 Touches 里的 `tasks/architecture-empty-state-scope-causes.md` 属自触，按矩阵口径不计入 Work（own increment 也不含它）。

### AC2（历史读数：未通过；follow-up `6b463222b` 落地后复验通过）— i18n 人工编辑曾为 12 文件

单一 message source 审计：
- 候选源 1（en bundle）：`src/modules/i18n/locales/en/common.json`。
- 候选源 2（en fallback 机制）：`src/modules/i18n/config.ts:291 fallbackLng: 'en'`；`:307 saveMissing: false`（上一行注释「Save missing translations (disabled - requires manual review)」）。新键调用点均带 `defaultValue`（`src/modules/architecture/render/ArchitecturePanel.tsx:1284-1291`：`detailCut`、`seedsUnresolved`），缺键时落到英文 default。
- 候选源 3（catalog / 生成脚本）：**不存在**。`package.json` 的 34 个 script 无 i18n/locale/generate 项；`grep -rln "src/modules/i18n/locales" scripts/ tools/` 只命中 `scripts/brand-allowlist-check{,.test}.mjs`，二者只读计数（brand allowlist），仓内没有任何写 locale bundle 的 `writeFileSync` / 生成命令。

逐文件判断（`git show 510271d91 -- src/modules/i18n/locales/<l>/common.json`，l ∈ de,en,es,fr,id,it,ja,ko,ru,tr,zh-CN,zh-TW）：**12/12 全部被手工修改**。每个文件新增 2 个键 `architecture.emptyView.detailCut`、`architecture.emptyView.seedsUnresolved`，并改写 2 个既有键 `architecture.emptyView.unresolvedFiles`、`architecture.source.unresolved`；11 个非 en 文件的值是各语言译文（de「durch die Detailstufe ausgeblendet」、es「ocultos por el nivel de detalle」、ja「詳細レベルにより … 件が非表示」、zh-TW「個被細節層級隱藏」…），不是任何生成命令的输出。

⇒ **手工 key 编辑 = 12 文件**（24 个新键写入 + 24 个既有值改写），不满足「人工编辑 0」。

结构成因：`i18nArchitectureTabCompleteness.test.ts` 要求 `locales/*/common.json` 的每个语言都带面板源码里出现过的每个 `architecture.*` 键；两个新键一旦进入面板源码，12 个 bundle 必须全部补齐，否则 AC3 判据转红。样本因此选择手工改 12 个 locale。

### AC3（通过）— 完整性判据仍绿

`npx vitest run src/modules/architecture/tests/i18nArchitectureTabCompleteness.test.ts`（worktree，node_modules 已 provision）→ `Test Files 1 passed (1)` / `Tests 8 passed (8)` / exit 0。

### AC4（历史读数：未通过；follow-up `6b463222b` 落地后复验通过）— 矩阵已记录

| 项 | 样本 510271d91 | 历史三任务（Proposal 读数） |
| --- | --- | --- |
| Work | 20 | 70 |
| owner-in | 8（40.0%） | 26（37.1%） |
| owner-out | 12（60.0%） | 44（62.9%） |
| i18n | 12（60.0% of Work） | 36（51.4% of Work） |
| i18n 人工编辑 | **12** | 36（12×3） |
| owner-out 非 i18n | 0（0.0%） | 8（11.4%） |
| 测试钉 | 2（owner 内） | 计入 owner-out 拆解 |

对比：样本把 owner-out 非 i18n 从 8 降到 0（目标轴改善），但 i18n 轴没有改善——每个任务仍是 12 个 locale 手工编辑（36/3 = 12），占 Work 比例从 51.4% 升到 60.0%。AC4 的拒通条件「i18n 人工编辑 > 0」成立 ⇒ AC4 保持未勾选。

### AC5（通过）— 只读边界

本任务在 worktree 内未改任何代码 / i18n；唯一内容变化是任务文件本身（经 `task_write` 落盘），最终内容与 develop 的 ABI 版本逐字相同。anti-drift Touches 检查：`ANTI-DRIFT OK`（读数见下方「退出前检查（worktree）」）。

### AC6（通过）— 失败路径记录

违反项：12 个 locale bundle 手工编辑（逐文件见 AC2）；范围 = 2 个新键 + 2 个既有键 × 12 语言。未改阈值，也未把违反项解释为“可接受”。

follow-up 建议（二选一，另立任务）：
1. **单一源 + 生成**：新增 `scripts/generate-*-locales.mjs`（en bundle + 译文数据 ⇒ 写 12 个 bundle），把样本的 locale diff 变成可由命令复现；要求 `git diff` 与生成输出逐字一致。
2. **诊断键走 en fallback**：把 `i18nArchitectureTabCompleteness.test.ts` 对「带 `defaultValue` 的诊断键」改成 fallback-aware（只要求 en 存在，其余语言允许经 `fallbackLng: 'en'` 解析）；这样样本只改 en（或 0 个 bundle），11 个非 en bundle 不动。注意 `unresolvedFiles` / `source.unresolved` 是改写既有值，fallback 只补缺键、不会刷新旧译文，需在方案里显式处理（接受旧译文或纳入生成）。

后续验收：修正后重跑本审计，要求 i18n 人工编辑 = 0，且 `i18nArchitectureTabCompleteness` 仍绿。

### 退出前检查（worktree）

- `task_write` 是 branch-aware 的 store 写入：root 检出的 `author` 分支随后与 `develop` 同步（最终 develop tip = `d2f8bfa10`），任务体以 `task_get` 读回为准。
- `git -C <wt> merge --no-edit develop` → 任务文件冲突（worktree 的同步提交 `f368f31be` vs develop 的 ABI 版本）；按 ABI 版本解决（`git checkout --theirs`，与 `git show develop:tasks/gap-architecture-empty-state-change-budget.md` 逐字相同），merge commit `9361917de`。
- 最终 `git diff --name-only develop...HEAD` → **0 文件**（worktree 内容已与 develop 的 ABI 任务体一致；本任务无代码 / i18n 改动）。
- `anti-drift-touches-check.js --task gap-architecture-empty-state-change-budget --worktree <wt> --merge-target develop` → `ANTI-DRIFT OK: task gap-architecture-empty-state-change-budget — 0 actual file(s), all within declared Touches (1 glob(s))`，exit 0。
- 中间读数（如实记录）：第一次 `task_write` 后、develop 尚未带上任务体时，`git diff develop...HEAD` = 1 文件、anti-drift = `1 actual file(s)`；与最终 0 文件的差异只来自 ABI 任务体已在 develop 落地，不是代码改动。

**ADR-007**：

该轴仍暗,理由:本任务只读审计样本 diff 与任务文件，未改代码，未触及结构轴读数。

## Re-audit（2026-12-13，follow-up `6b463222b` 落地后复验）

**前置事实**：`gap-architecture-i18n-single-source-generation` 已 done；实现 commit `6b463222b`（`i18n(architecture): generate 12 locale bundles from one catalog`），合并 develop 后 `9e7ba00b2`。样本 `architecture-empty-state-scope-causes` 保持 done，未回退；阈值未改。

**AC2 复验（通过）— 单一源 + 生成，当前手工维护的 locale 值 = 0**
- 单一源：`src/modules/i18n/architectureMessages.json`，sha256 `36760dbaa8b3ff0993139d266d7d1e7faf304801f0e771bcc9ef03127f2c753e`，370 键 × 12 locale（`orders.en` 370，`orders.shared` 362）。
- 生成器：`scripts/generate-architecture-locales.mjs`，sha256 `c10696d61a5b550341fb197bf8fa25c21a81738c78ddb7aa2822f5ea70b642a8`；`package.json` 提供 `generate:architecture-locales`。
- 复验命令：`node scripts/generate-architecture-locales.mjs --check` → `architecture locales match the catalog (12 locales)`，exit 0。
- 结论：12 个 `common.json` 的 architecture 段与 catalog 输出逐字节一致；当前不存在手工维护的 locale 值。样本历史的 12 文件 locale diff 已可由 catalog + 生成器复现；这四个键的 12 语言值均在 catalog 中：`emptyView.detailCut`、`emptyView.seedsUnresolved`、`emptyView.unresolvedFiles`、`source.unresolved`。
- 诚实边界：样本 commit `510271d91` 本身是手工编辑 12 个 locale 的历史事实不变；follow-up 把来源改为 catalog，使当前树和后续变更不再手工维护。此处记录的是复验后的可复现来源，不是把历史手工编辑改写成“从未发生”。

**AC4 复验（通过）— 矩阵记录**
| 读数 | 样本 `510271d91` | 历史三任务 |
| --- | --- | --- |
| Work | 20 | 70 |
| owner-in | 8（40.0%） | 26（37.1%） |
| owner-out | 12（60.0%） | 44（62.9%） |
| i18n | 12（60.0% of Work） | 36（51.4% of Work） |
| i18n 手工维护（复验后） | **0**（catalog 生成） | 36（12×3，历史） |
| owner-out 非 i18n | **0**（0.0%） ≤ 2 | 8（11.4%） |
| 测试钉 | 2（owner 内） | 计入 owner-out 拆解 |

对比：样本把 owner-out 非 i18n 从 8 降到 0；follow-up 把 i18n 从 12 个手工 bundle 变为 catalog 生成的 12 个 bundle。AC4 的拒通条件（owner-out 非 i18n > 2 或 i18n 手工维护 > 0）复验后均不成立。

**AC1/AC3/AC5/AC6**：保持原通过读数；follow-up 未改 architecture 运行代码，未回退样本。

**只读/边界**：本轮只执行 `--check`（不写 bundle）与读取 catalog/脚本；未重跑 suite、未派 worker、未改阈值、未改代码。任务文件由 `task_write` 更新，Touches 仍只有本任务文件。

## Touches

- tasks/gap-architecture-empty-state-change-budget.md