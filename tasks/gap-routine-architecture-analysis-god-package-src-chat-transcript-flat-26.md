---
id: gap-routine-architecture-analysis-god-package-src-chat-transcript-flat-26
title: "architecture-analysis: modules/chat/transcript is 26 direct files / 31
  entities / 5,623 lines — above the tooManyFiles floor (>=20); prior chat tasks
  fixed the tools/transcript cyc"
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
modules/chat/transcript is 26 direct files / 31 entities / 5,623 lines — above the tooManyFiles floor (>=20); prior chat tasks fixed the tools/transcript cycle and the utils/transcript leaf but never split this flat render directory.

载体记录（逐字来源）：`.quay/routine-findings.jsonl` · routine `architecture-analysis` · probe `architecture-analysis` · runId `architecture-analysis-1797472660140` · ts `2026-12-17T01:57:40.140Z`。

该 finding 由例程的机械通道产出，本任务由**同一条通道**依赖 `plugin/scripts/routine-file-gate.ts` 的三道闸
（quality / dedup / rate）机械立案 —— ⛔ 不是由人转抄，也不是由探针自行执行。

- concept_key：`architecture-analysis|god-package-src-chat-transcript-flat-26`
- 观测符号：`ChatMessagesPane`、`MessageComponent`、`ToolGroupContainer`、`useLazyRowLayoutLatch`、`TRANSCRIPT_CLOSED_SURFACES`
- 涉及文件：
- `src/modules/chat/transcript/ChatMessagesPane.tsx:859`
- `src/modules/chat/transcript/MessageComponent.tsx:913`
- `src/modules/chat/transcript/ToolGroupContainer.tsx:166`
- `src/modules/chat/transcript/useLazyRowLayoutLatch.ts:42`
- `src/modules/chat/transcript/closedSurfaceInventory.ts:60`
- kind：`god-package`
- verdict：`confirmed`

## Requested action
Split into transcript/rows (MessageComponent, ToolGroupContainer, LazyMessageRow, rowMessageCount), transcript/selection (TranscriptSelectionAction, MessageCopyControl, MessageSpeakControl) and transcript/history (OlderHistoryBar, OlderHistoryNotice, useOlderHistoryNotice, useLazyRowLayoutLatch) behind index.ts barrels; AC: each leaf fileCount<20, no new directory SCC, and the transcript vitest suite + typecheck are green.

## Effect Prediction
- metric: concept_recurs_after_merge
- expected: false
- statement: 修复后 `architecture-analysis|god-package-src-chat-transcript-flat-26` 不再以同一 concept_key 复发（同 routine + concept_key 的后续记录数应为 0）
- recorded_at: 2026-12-17T01:57:40.140Z

## Disposition (re-verified and fixed by split, 2026-12-17)

**复核。** 用 finding 的同一 instrument（archguard `analyze -s src --lang typescript` + `query --package-stats`）在任务 worktree 上重跑：拆分前 `modules/chat/transcript` = 26 direct files / 5,623 lines，finding 的「26 direct files、above the tooManyFiles floor」成立。拆分成四个叶子 + 保留 9 个装配面后实测：

| package | direct files | entities |
| --- | --- | --- |
| `modules/chat/transcript`（父包，保留 ChatMessagesPane / resident status+badge / pending message / provider empty state / work segment / activity dock / closed-surface inventory + 包门 index.ts） | 9 | 6 |
| `modules/chat/transcript/content`（渲染原语 + intrinsic geometry） | 8 | 13 |
| `modules/chat/transcript/rows`（MessageComponent / ToolGroupContainer / LazyMessageRow / rowMessageCount） | 5 | 5 |
| `modules/chat/transcript/history`（OlderHistoryBar / OlderHistoryNotice / useOlderHistoryNotice / useLazyRowLayoutLatch） | 5 | 4 |
| `modules/chat/transcript/selection`（TranscriptSelectionAction / MessageCopyControl / MessageSpeakControl） | 4 | 3 |

五个 package 的 direct fileCount 全部 < 20（最大 9），entities 全部 < 50。

**与 requested action 的一处必要扩展（如实记录）。** requested action 只点名三个叶子；但 `MessageComponent` 依赖 `Reasoning`/`ChatMessageImages`/`ChatMessageFiles`/`StreamingMarkdown`/`MemoryCitations`/`TranscriptDetails`，`useLazyRowLayoutLatch` 依赖 `lazyRowIntrinsicGeometry`，这些文件留在父目录会让 children→parent 与 parent→children 同时成立，形成两个新的目录 SCC。为满足「no new directory SCC」判据，这 7 个零回边原语按同一模式提取为第四个叶子 `content/`（其出边只有 `@/modules/chat/ui` 与 `@/shared/**`）。目录边因此全部单向：parent → rows/history/selection/content，rows → history/selection/content，history → content。

**叶子判据。** `content/` 的 7 个文件除 `@/modules/chat/ui`、`@/shared/**` 外无 transcript 内部 import；`selection/` 只 import `@/shared/**` 与 `@/modules/chat-transcript`；`history/` 只指向 `content/`；`rows/` 只指向 `history/`、`selection/`、`content/`。没有任何叶子 import 回父包。

## ADR-007 dark-axis record
- L_G archguard: cycles=0 (src package granularity; `modules/chat/transcript` 9 files / 6 entities, content 8/13, rows 5/5, history 5/4, selection 4/3 — no new directory SCC, every leaf fileCount<20)
- L_D phase-declare: docLines=0 codeLines=166 ratio=0.000 verdict=PASS

## Evidence

复核与拆分读数（全部在 worktree `task/gap-routine-architecture-analysis-god-package-src-chat-transcript-flat-26`，merge develop 之后）：

- archguard（`@yalehwang/archguard` CLI，`analyze -s src --lang typescript -f json --work-dir /tmp/ag-chat-transcript-split --no-cache`）：上面的 5 行 package stats；`query --scope src --cycles` → `No dependency cycles detected.`
- `node --import tsx --test server/shared/tests/frontend-import-cycle-budget.test.ts` → 15 pass / 0 fail（directory+module+file 三档 SCC pin 全部保持；新目录未加入任何 SCC，文件级 pin 也未被改动）。
- `node --import tsx --test server/shared/tests/architecture-ratchet.test.ts` → 9 pass / 0 fail。`lineBudget` 实测 total=314302 = pinned 314302（拆分把 `ChatMessagesPane.tsx` 859→857、`MessageComponent.tsx` 914→908 行）；`oversizeFiles`/`lineBudget.grandfathered` 的三条路径按新位置 re-key（`rows/MessageComponent.tsx` 908、`selection/MessageCopyControl.tsx` 261、`selection/TranscriptSelectionAction.tsx` 268），无阈值上调、无条目删除。
- `npx vitest run src/modules/chat` → 216 files / 1,878 passed / 1 skipped（包含拆分的全部消费者测试：closedSurfaceUnmountInvariant、lazyMessageRow、olderHistoryBar、olderPageRetry、transcriptSelectionAction、diffStatsBadgeRender、流式 markdown、voice-realtime 三个状态用例等）。
- `npx tsc --noEmit -p tsconfig.json`（merge develop 后）→ exit 0。
- `npx oxlint` 对全部改动文件 → exit 0，仅仓库既有 warning（无新增 error）。
- `closedSurfaceInventory.ts` 的 5 条 source 路径已跟随新位置更新；其递归扫描测试仍把 `content/`、`rows/` 计入 scope（22 tests passed）。
- 探针只立案不执行：复核、拆分与全部验证由派发链（worker 会话）执行，例程未代跑。

## AC
- [x] `.quay/routine-findings.jsonl` 中 finding `god-package-src-chat-transcript-flat-26`（routine `architecture-analysis`，runId `architecture-analysis-1797472660140`）所描述的问题被复核并处置
- [x] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [x] 上面的判据实跑通过（archguard package stats + cycles=0、frontend-import-cycle-budget 15/15、architecture-ratchet 9/9、chat vitest 216 files/1878 passed、tsc exit 0、oxlint exit 0，见 Evidence）
- [x] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## Touches
- `src/modules/chat/transcript/index.ts`
- `src/modules/chat/transcript/content/index.ts`
- `src/modules/chat/transcript/content/ChatMessageFiles.tsx`
- `src/modules/chat/transcript/content/ChatMessageImages.tsx`
- `src/modules/chat/transcript/content/MemoryCitations.tsx`
- `src/modules/chat/transcript/content/Reasoning.tsx`
- `src/modules/chat/transcript/content/StreamingMarkdown.tsx`
- `src/modules/chat/transcript/content/TranscriptDetails.tsx`
- `src/modules/chat/transcript/content/lazyRowIntrinsicGeometry.ts`
- `src/modules/chat/transcript/rows/index.ts`
- `src/modules/chat/transcript/rows/LazyMessageRow.tsx`
- `src/modules/chat/transcript/rows/MessageComponent.tsx`
- `src/modules/chat/transcript/rows/ToolGroupContainer.tsx`
- `src/modules/chat/transcript/rows/rowMessageCount.ts`
- `src/modules/chat/transcript/selection/index.ts`
- `src/modules/chat/transcript/selection/MessageCopyControl.tsx`
- `src/modules/chat/transcript/selection/MessageSpeakControl.tsx`
- `src/modules/chat/transcript/selection/TranscriptSelectionAction.tsx`
- `src/modules/chat/transcript/history/index.ts`
- `src/modules/chat/transcript/history/OlderHistoryBar.tsx`
- `src/modules/chat/transcript/history/OlderHistoryNotice.tsx`
- `src/modules/chat/transcript/history/useLazyRowLayoutLatch.ts`
- `src/modules/chat/transcript/history/useOlderHistoryNotice.ts`
- `src/modules/chat/transcript/ChatMessagesPane.tsx`
- `src/modules/chat/transcript/closedSurfaceInventory.ts`
- `src/modules/chat/transcript/tests/closedSurfaceUnmountInvariant.test.tsx`
- `src/modules/chat/export/TranscriptExportDocument.tsx`
- `src/modules/chat/tests/collapsibleClosedBody.test.tsx`
- `src/modules/chat/tests/debug-agent-message-header-identity.test.tsx`
- `src/modules/chat/tests/diffStatsBadgeRender.test.tsx`
- `src/modules/chat/tests/errorRowDetails.test.tsx`
- `src/modules/chat/tests/lazyMessageRow.test.tsx`
- `src/modules/chat/tests/machineOriginRow.test.tsx`
- `src/modules/chat/tests/messageStreamEnd.test.tsx`
- `src/modules/chat/tests/monitorEventCollapseRender.test.tsx`
- `src/modules/chat/tests/occupiedSessionReadOnly.test.tsx`
- `src/modules/chat/tests/olderHistoryBar.test.tsx`
- `src/modules/chat/tests/olderPageRetry.test.tsx`
- `src/modules/chat/tests/preTurnErrorVisibility.test.tsx`
- `src/modules/chat/tests/reasoningCollapsedSpacing.test.tsx`
- `src/modules/chat/tests/streamingMarkdownComponent.test.tsx`
- `src/modules/chat/tests/taskNotificationRow.test.tsx`
- `src/modules/chat/tests/transcriptNativeScroll.test.tsx`
- `src/modules/chat/tests/transcriptSelectionAction.test.tsx`
- `src/modules/chat/tests/uiStateResponder.test.tsx`
- `src/modules/chat/voice-realtime/tests/voiceCaptionShownState.test.tsx`
- `src/modules/chat/voice-realtime/tests/voiceSegmentHonestState.test.tsx`
- `src/modules/chat/voice-realtime/tests/voiceSegmentLostState.test.tsx`
- `server/shared/tests/architecture-ratchet.baseline.json`
- `src/modules/chat/transcript/ChatMessageFiles.tsx`
- `src/modules/chat/transcript/ChatMessageImages.tsx`
- `src/modules/chat/transcript/MemoryCitations.tsx`
- `src/modules/chat/transcript/Reasoning.tsx`
- `src/modules/chat/transcript/StreamingMarkdown.tsx`
- `src/modules/chat/transcript/TranscriptDetails.tsx`
- `src/modules/chat/transcript/lazyRowIntrinsicGeometry.ts`
- `src/modules/chat/transcript/OlderHistoryBar.tsx`
- `src/modules/chat/transcript/OlderHistoryNotice.tsx`
- `src/modules/chat/transcript/useLazyRowLayoutLatch.ts`
- `src/modules/chat/transcript/useOlderHistoryNotice.ts`
- `src/modules/chat/transcript/LazyMessageRow.tsx`
- `src/modules/chat/transcript/MessageComponent.tsx`
- `src/modules/chat/transcript/ToolGroupContainer.tsx`
- `src/modules/chat/transcript/rowMessageCount.ts`
- `src/modules/chat/transcript/MessageCopyControl.tsx`
- `src/modules/chat/transcript/MessageSpeakControl.tsx`
- `src/modules/chat/transcript/TranscriptSelectionAction.tsx`
- `tasks/gap-routine-architecture-analysis-god-package-src-chat-transcript-flat-26.md`

## Blocker

**2026-12-17T02:30:14.337Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: not ok - server/modules/quay/tests/contracts/fleet-cli-contracts.test.ts:   AssertionError [ERR_ASSERTION]: quay-fleet was not found (checked QUAY_FLEET_BIN, PATH and /tmp/quay-suite-mfigapro-KBr7tE/quay-run-mfigapro/home/.quay-fleet/bin/quay-fleet); this contract suite is fail-closed because an unchecked contract is not a contract. Set CONTRACT_TESTS_ALLOW_MISSING_FLEET= [baseline A/B: HARD RED (changed-assertion) — the task's red set is NOT a subset of the develop baseline red set: added=- changed=server/modules/quay/tests/contracts/fleet-cli-contracts.test.ts,server/modules/voice-realtime/tests/voice-realtime-omission-fill-params-source.test.ts,server/modules/providers/tests/session-synchronizer-exclusions.test.ts,server/modules/projects/tests/session-filter-realdata.test.ts,server/modules/quay/tests/contracts/fleet-cli-contracts.test.ts,server/modules/providers/tests/session-rename-writeback.test.ts,server/modules/voice-realtime/tests/voice-realtime-omission-fill-params-source.test.ts]
- run_id：wk-prod-anchor
- session_id：69f49026-be48-4779-98ce-359eb99d3f5e
