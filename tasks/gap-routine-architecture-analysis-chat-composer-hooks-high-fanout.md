---
id: gap-routine-architecture-analysis-chat-composer-hooks-high-fanout
title: "architecture-analysis: modules/chat-composer/hooks is 17 flat hook files
  / 4,562 lines with fanOut 114 against fanIn 12 and no subdirectories, bundling
  draft, attachment, command-m"
status: ready
labels:
  - gap
  - routine-filed
  - architecture-analysis
parent: null
children: []
extra: {}
---
## Finding
modules/chat-composer/hooks is 17 flat hook files / 4,562 lines with fanOut 114 against fanIn 12 and no subdirectories, bundling draft, attachment, command-menu, slash-command, suggestion and send concerns in one directory.

载体记录（逐字来源）：`.quay/routine-findings.jsonl` · routine `architecture-analysis` · probe `architecture-analysis` · runId `architecture-analysis-1796558004515` · ts `2026-12-06T11:53:24.515Z`。

该 finding 由例程的机械通道产出，本任务由**同一条通道**依赖 `plugin/scripts/routine-file-gate.ts` 的三道闸
（quality / dedup / rate）机械立案 —— ⛔ 不是由人转抄，也不是由探针自行执行。

- 观测符号：`useChatComposerState`、`useDraftState`、`useAttachmentState`、`useInputHistory`、`useSlashCommands`
- 涉及文件：
- `src/modules/chat-composer/hooks/useChatComposerState.ts:184`
- `src/modules/chat-composer/hooks/useDraftState.ts:46`
- `src/modules/chat-composer/hooks/useAttachmentState.ts:19`
- `src/modules/chat-composer/hooks/useInputHistory.ts:49`
- `src/modules/chat-composer/hooks/useSlashCommands.ts:128`
- kind：`god-package`
- verdict：`confirmed`

## Requested action
Group the hooks into draft/, attachments/, menus/ and send/ leaf packages behind index.ts barrels; AC: hooks root fileCount <= 8, each leaf <= 6 files, composer tests green, and fanOut recorded as residual rather than claimed reduced.

## Effect Prediction
- metric: concept_recurs_after_merge
- expected: false
- statement: 修复后 `<none>` 不再以同一 subject 复发（同 concept_key 的后续记录数应为 0）
- recorded_at: 2026-12-06T11:53:24.515Z

## Disposition
复核结论：**修掉**。按 Requested action 把 `src/modules/chat-composer/hooks` 的 17 个平铺 hook 分进四个
单向叶子包，每个叶子带 `index.ts` barrel：

- `hooks/draft/`：`useDraftState`、`useDraftRewrite`、`useComposerDraftRewrite`、`useTextareaInteractionState`
  （draft 文本状态、重写快照及其 composer 绑定、textarea 自动高度/草稿恢复）
- `hooks/attachments/`：`useAttachmentState`、`useFileMentions`
- `hooks/menus/`：`useCommandMenuState`、`useSlashCommands`、`useComposerMenuAnchor`
- `hooks/send/`：`useSendDeliveryState`、`useSendOnEnter`

barrel 只 re-export 本叶子文件，任何叶子都不 import hooks 根或别的叶子；根只 import 叶子 barrel
（`root -> leaf` 单向），因此没有新增目录 SCC。suggestion 族（`useInputHistory`、`useInputSuggestions`、
`useReplySuggestions`、`useSuggestionChips`）、聚合器 `useChatComposerState` 与 `useComposerCompactTier`
留在根，根 fileCount = 6（<= 8）；叶子 fileCount 为 draft 5、menus 4、attachments 3、send 3（各 <= 6）。

Before/after 读数（同一个 instrument：`~/.claude/plugins/npm-cache/node_modules/@yalehwang/archguard/dist/cli/index.js
analyze -s src --lang typescript --work-dir /tmp/ag-hooks-{before,after} --no-cache -c 32`；before 树是 fork 点
`75801c043` 的临时 detached worktree。`query --arch-dir ... --scope src --package-stats --package-stats-min-files 1`；
fan 读数用同一 dist 的 `computePackageFanMetricsFromRelations` 读 arch.json 的 relations —— before 复现 finding 的
fanIn 12 / fanOut 114 逐字吻合）：

- hooks 根 fileCount: 17 -> 6（entities 22 -> 8）
- 叶子 files: draft 5、menus 4、attachments 3、send 3
- fanOut/fanIn（根）: 114/12 -> 66/2；**残余**：拆目录只是把包内关系变成跨包关系。整个 hooks 子树跨包关系
  条数 before = 126（114 out + 12 in），after = 126（root 66+2, draft 28, menus 20, attachments 7, send 3）——
  拆分把其中 58 条从根移到叶子，**不声称 relation 维度下降**，只如实记录残余。
- LOC 4,562 为拆分前根包读数；本次只做文件搬迁 + barrel，无内容改写

验证：
- `npx tsc --noEmit -p tsconfig.json` exit 0
- `npm run lint` exit 0，0 error（仅存量 warning）。⚠️ develop 合并后 `src/modules/**` 的
  `no-restricted-imports`（pattern `^\.{1,2}/`，要求 `@/` 源根别名）把四个叶子 barrel 的相对 re-export
  与 `useComposerDraftRewrite.ts:4-5` / `useCommandMenuState.ts:6` 的兄弟 import 判红（上一轮 exited-not-landed
  的 lint 红就是这条）；现已全部改写为 `@/modules/chat-composer/hooks/<leaf>/<file>` 源根别名 —— 指向同一模块，
  模块图不变、无新 SCC。
- `npx vitest run src/modules/chat-composer src/modules/chat src/modules/file-tree/tests/projectFileIndex.test.tsx`：
  171 test files / 1520 passed / 1 skipped（exit 0）
- `npx tsx --tsconfig server/tsconfig.json --test server/shared/tests/frontend-import-cycle-budget.test.ts
  server/shared/tests/architecture-ratchet.test.ts`：21 pass（目录 SCC 仍为空，module SCC 仍为空，file/entity
  SCC 仍为既有 3 + 0 组，无新组/新成员；architecture-ratchet 无新读数、无基线改动）

## ADR-007 dark axis
- L_G archguard: cycles=0 (scope=src, post-split worktree; `query --arch-dir /tmp/ag-hooks-after --scope src --cycles` -> "No dependency cycles detected")

## AC
- [x] `.quay/routine-findings.jsonl` 中 finding `chat-composer-hooks-high-fanout`（routine `architecture-analysis`，runId `architecture-analysis-1796558004515`）所描述的问题被复核并处置
- [x] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [x] 上面的判据实跑通过
- [x] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## Touches
- `src/modules/chat-composer/hooks/useChatComposerState.ts`
- `src/modules/chat-composer/hooks/draft/index.ts`
- `src/modules/chat-composer/hooks/draft/useDraftState.ts`
- `src/modules/chat-composer/hooks/draft/useDraftRewrite.ts`
- `src/modules/chat-composer/hooks/draft/useComposerDraftRewrite.ts`
- `src/modules/chat-composer/hooks/draft/useTextareaInteractionState.ts`
- `src/modules/chat-composer/hooks/attachments/index.ts`
- `src/modules/chat-composer/hooks/attachments/useAttachmentState.ts`
- `src/modules/chat-composer/hooks/attachments/useFileMentions.tsx`
- `src/modules/chat-composer/hooks/menus/index.ts`
- `src/modules/chat-composer/hooks/menus/useCommandMenuState.ts`
- `src/modules/chat-composer/hooks/menus/useSlashCommands.ts`
- `src/modules/chat-composer/hooks/menus/useComposerMenuAnchor.ts`
- `src/modules/chat-composer/hooks/send/index.ts`
- `src/modules/chat-composer/hooks/send/useSendDeliveryState.ts`
- `src/modules/chat-composer/hooks/send/useSendOnEnter.ts`
- `src/modules/chat-composer/index.ts`
- `src/modules/chat-composer/composer/ChatComposer.tsx`
- `src/modules/chat-composer/composer/ComposerMobileMoreMenu.tsx`
- `src/modules/chat-composer/composer/DraftRewriteCandidate.tsx`
- `src/modules/chat-composer/composer/ScheduleMessagePopover.tsx`
- `src/modules/chat-composer/composer/menus/ComposerModelMenu.tsx`
- `src/modules/chat-composer/composer/menus/ComposerPermissionMenu.tsx`
- `src/modules/chat-composer/tests/chatComposerResponsive.test.tsx`
- `src/modules/chat-composer/tests/composerDraftRewriteView.test.tsx`
- `src/modules/file-tree/tests/projectFileIndex.test.tsx`
- `tasks/gap-routine-architecture-analysis-chat-composer-hooks-high-fanout.md`

## Blocker

**2026-12-06T12:23:44.369Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: __PERFILE__ duration_ms=14972 lint passed=false end_ms=1796559594641 [baseline A/B: HARD RED (task-introduced-red) — the task's red set is NOT a subset of the develop baseline red set: added=lint,lint changed=-]
- run_id：wk-prod-anchor
- session_id：a709566b-b4c5-45f0-8057-5a1c214df5ee
