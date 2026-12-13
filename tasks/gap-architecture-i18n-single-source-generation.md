---
id: gap-architecture-i18n-single-source-generation
title: Architecture i18n 单一源 + 生成：12 locale 由 catalog/生成脚本产出，保留 unresolvedFiles
  / source.unresolved 旧译文，供 budget 审计 AC2/AC4 复验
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

<!-- dedup-ref --> 2026-12-13 只读检查：`task_get gap-architecture-i18n-single-source-generation` → no such task；磁盘无同名文件。上游事实：`architecture-empty-state-scope-causes`（done，实现 `510271d91`）的 20 个文件里有 **12 个 locale `common.json` 手工编辑**；`gap-architecture-empty-state-change-budget`（needs-human）的 AC2/AC4 因此未通过。本任务按选项 1 的**单一源 + 生成**路线修这个缺口：把 architecture 文案收进一个 source catalog，由生成脚本写 12 个 locale bundle，使后续 locale diff 可由命令复现。

**为什么选生成而不是 fallback-aware**：fallback 只补缺失键，不会刷新已有键的旧译文；样本改写了两个既有键 `architecture.emptyView.unresolvedFiles` 和 `architecture.source.unresolved`。若走 fallback，旧译文会继续显示（或需要一次手工刷新），无法得到“i18n 人工编辑 0”的可复现证据。生成路线可以把这两个键的当前各语言值原样收进 catalog，再由脚本输出，旧译文既保留又可复现。fallback-aware 作为备选另立任务时需要显式处理这两个旧键（接受旧译文或纳入生成），本条不采用。

**目标**：
- 新增单一源（catalog）覆盖当前 architecture 面板用到的全部 `architecture.*` 键与 12 语言值；
- 新增确定性生成脚本，写 12 个 `common.json`；重复运行不产生 diff；
- `unresolvedFiles` / `source.unresolved` 的旧译文逐字节保留；
- 生成后 `i18nArchitectureTabCompleteness` 仍绿；
- 产出**自包含** evidence，供 budget 任务在**本任务落地后**自行复验。

**跨任务边界（修复上次 needs-human 的循环）**：本任务**不**在 AC/DoD 中重跑 `gap-architecture-empty-state-change-budget` 的审计，也不依赖该任务；budget 的 AC2/AC4 由 budget 任务在 follow-up 落地后自行复验。本任务只交付 catalog + generator + 生成 bundle + 本轮 evidence，避免“follow-up 等 budget、budget 等 follow-up”的循环。

**非目标**：不改 architecture 运行行为；不勾选 budget 的 AC2/AC4；不改阈值；不回退已 done 的样本；不新增 fallback 策略（若要 fallback，另立任务并显式处理旧译文）。

## Plan

1. 盘点当前 12 个 `src/modules/i18n/locales/<l>/common.json` 的 `architecture.*` 键与值；记录 `emptyView.unresolvedFiles`、`source.unresolved` 以及样本新增的 `emptyView.detailCut`、`emptyView.seedsUnresolved` 的当前各语言值。
2. 新增单一源 `src/modules/i18n/architectureMessages.ts`（或等价 catalog/JSON）：以键为索引，保存 12 语言值；旧译文原样迁入，不重译、不丢值。
3. 新增 `scripts/generate-architecture-locales.mjs`：从 catalog 生成 12 个 `common.json` 的 architecture 段；保持现有键序/缩进/换行，输出确定性；幂等（第二次运行无 diff）。
4. 如需要，在 `package.json` 增加 `generate:architecture-locales` 脚本；不要引入运行时依赖。
5. 在 `i18nArchitectureTabCompleteness.test.ts` 旁增加/扩展断言：生成结果与 committed bundles 逐字一致；或者保留原测试，另加一个生成器一致性用例。测试不得读取手工维护的副本作为“真相”。
6. 产出自包含 evidence：catalog 覆盖、旧译文 before/after、生成脚本两次空 diff、完整性判据、改一个 key 的生成链路。**不重跑 budget 审计**；budget 任务在 follow-up 落地后自行复验。
7. 不改 `src/modules/architecture/**` 的运行代码；样本任务保持 done，不回退。

## AC

- [ ] AC1 **catalog 覆盖完整**：单一源覆盖 architecture 面板源码引用的全部 `architecture.*` 键；12 语言值齐全；贴 key 数与每语言缺失数（应为 0）。
- [ ] AC2 **旧译文保留**：`architecture.emptyView.unresolvedFiles` 与 `architecture.source.unresolved` 的 12 语言值与生成前逐字节一致（或仅在 catalog 中显式变更并在完成记录说明）；贴 before/after 逐语言值对比，证明 fallback 不会刷新/丢失旧译文的问题已被显式处理。
- [ ] AC3 **生成确定性/幂等**：运行生成脚本两次；第二次 `git diff` 为空；生成后的 12 个 `common.json` 与脚本输出逐字一致；贴命令与 diff 读数。
- [ ] AC4 **完整性判据仍绿**：`npx vitest run src/modules/architecture/tests/i18nArchitectureTabCompleteness.test.ts` exit 0；若新增生成器一致性用例，同命令 exit 0。
- [ ] AC5 **改一个 key 的生成链路**：在 catalog 中临时新增/修改一个 architecture 键（或测试 fixture），只改 catalog 后运行生成脚本，12 bundle 自动更新；确认没有手工编辑 bundle；还原测试 key 后再次生成无 diff。贴改前/改后读数。
- [ ] AC6 **不碰运行代码**：`git diff --name-only` 不含 `src/modules/architecture/**` 运行代码（测试/i18n 除外）；样本 `architecture-empty-state-scope-causes` 不回退；`ANTI-DRIFT OK`；owner-out 非 i18n ≤2（生成脚本 + catalog，若 catalog 不在 architecture owner 内）。
- [ ] AC7 **自包含产物验收**：本任务只交付 catalog + generator + 12 个生成 bundle 与 AC1–AC6 的 evidence；**不重跑 budget 审计、不依赖 budget 任务、不勾选 budget 的 AC2/AC4**。在完成记录中明确写“budget 复验由 budget 任务在本任务落地后单独执行”，并将本任务的 catalog/generator/bundle SHA 或 diff 摘要列出，供其引用。

## DoD

真实落地：catalog 与生成脚本被实际运行，12 个 locale bundle 由脚本产出且旧译文保留；贴出：

(a) catalog 文件与 key/语言覆盖读数；
(b) `unresolvedFiles` / `source.unresolved` 的 before/after 逐语言值；
(c) 生成脚本命令、第二次运行空 diff、12 bundle 与输出逐字一致的证据；
(d) `i18nArchitectureTabCompleteness` 的 tests/pass/fail；
(e) 改一个 key 的生成链路读数（AC5）；
(f) 不回退样本、不改阈值、不碰 architecture 运行代码的 diff/anti-drift 证据；
(g) 自包含产物摘要（catalog/generator/12 bundle 的路径与 diff 摘要）。**不在本任务重跑 budget 审计**；budget 任务在本任务落地后自行复验 AC2/AC4。

若生成器无法逐字复现当前 bundle（格式/键序差异），修生成器，不得手工改 bundle；若旧译文无法保留，任务保持未完成并记录具体键与语言。

## Touches

- src/modules/i18n/architectureMessages.ts (new; or equivalent catalog path)
- scripts/generate-architecture-locales.mjs (new)
- package.json (only if an npm script is added)
- src/modules/i18n/locales/en/common.json
- src/modules/i18n/locales/de/common.json
- src/modules/i18n/locales/es/common.json
- src/modules/i18n/locales/fr/common.json
- src/modules/i18n/locales/id/common.json
- src/modules/i18n/locales/it/common.json
- src/modules/i18n/locales/ja/common.json
- src/modules/i18n/locales/ko/common.json
- src/modules/i18n/locales/ru/common.json
- src/modules/i18n/locales/tr/common.json
- src/modules/i18n/locales/zh-CN/common.json
- src/modules/i18n/locales/zh-TW/common.json
- src/modules/architecture/tests/i18nArchitectureTabCompleteness.test.ts (only if a generator-consistency case is added; otherwise no change)
- tasks/gap-architecture-i18n-single-source-generation.md
