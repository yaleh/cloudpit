---
id: gap-routine-architecture-analysis-god-package-chat-session-hooks-regrowth
title: "architecture-analysis: Fresh scope 93e0a992: hooks is now 30 files / 82
  entities / 10,067 LOC with fanOut 276, up from the 17 files / 42 entities /
  9,355 LOC recorded by the routin"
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
Fresh scope 93e0a992: hooks is now 30 files / 82 entities / 10,067 LOC with fanOut 276, up from the 17 files / 42 entities / 9,355 LOC recorded by the routine finding at 2026-12-12T16:22:35Z (git shows refactors moving React-free owners in), and past the <10,000-LOC-per-chat-directory cap set by the done split task gap-routine-architecture-analysis-god-package-src-chat (chat-session was then 25 files / 9,539 LOC).

载体记录（逐字来源）：`.quay/routine-findings.jsonl` · routine `architecture-analysis` · probe `architecture-analysis` · runId `architecture-analysis-1797178988721` · ts `2026-12-13T16:23:08.721Z`。

该 finding 由例程的机械通道产出，本任务由**同一条通道**依赖 `plugin/scripts/routine-file-gate.ts` 的三道闸
（quality / dedup / rate）机械立案 —— ⛔ 不是由人转抄，也不是由探针自行执行。

- concept_key：`architecture-analysis|god-package-chat-session-hooks-regrowth`
- 观测符号：`useSessionStore`、`createSessionStore`、`useChatSessionState`、`createChatSessionLifecycle`、`createTranscriptScrollController`、`createChatSessionOutbox`
- 涉及文件：
- `src/modules/chat-session/hooks/sessionStore.ts:247`
- `src/modules/chat-session/hooks/useSessionStore.ts:23`
- `src/modules/chat-session/hooks/useChatSessionState.ts:17`
- `src/modules/chat-session/hooks/transcriptScrollController.ts:1`
- kind：`god-package`
- verdict：`confirmed`

## Requested action
Extract the transcript-scroll controllers and the session-store rows/window/outbox modules into sibling leaves under chat-session/ with their own barrels; AC: hooks fileCount < 20 and LOC < 10,000, no new directory SCC, and the fanOut re-measured after the split.

## Effect Prediction
- metric: concept_recurs_after_merge
- expected: false
- statement: 修复后 `architecture-analysis|god-package-chat-session-hooks-regrowth` 不再以同一 concept_key 复发（同 routine + concept_key 的后续记录数应为 0）
- recorded_at: 2026-12-13T16:23:08.721Z

## AC
- [x] `.quay/routine-findings.jsonl` 中 finding `god-package-chat-session-hooks-regrowth`（routine `architecture-analysis`，runId `architecture-analysis-1797178988721`）所描述的问题被复核并处置
- [x] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [x] 上面的判据实跑通过
- [x] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## Evidence
复核结论：**修掉（split）**，不是「已注意到」。finding 指出的两个自包含集群已提取为 `chat-session/` 的兄弟叶子，各自带 barrel：

- `src/modules/chat-session/scroll/` — transcript-scroll controller、geometry、first-open settle、restore/search anchor 与两个 React 绑定（7 文件 + `index.ts`）。
- `src/modules/chat-session/store/` — session store 及其 rows / window / delivery / slot / token-usage 组合模块，连同 store 依赖的 history-page fetch 与 outline model（8 文件 + `index.ts`）。

实测（worktree `task/gap-routine-architecture-analysis-god-package-chat-session-hooks-regrowth`，split 提交后）：

- `chat-session/hooks` fileCount=17（< 20），LOC=6117（< 10,000）—— 从 32 文件 / 10,296 LOC 降下来。
- 两个叶子在导入图上都是叶子：只导入 `@/modules/chat-transcript`、`@/shared/*` 与彼此，不反向导入 `hooks/`；`frontend-import-cycle-budget.test.ts` 读 `src` 目录图 0 个非平凡 SCC（directory+module+file 三档），无新目录 SCC。
- fanOut 复测（architecture-ratchet `godPackages src/modules/chat-session`）：fanOut=90 / fanIn=47（移动前 pin 88/47；差值来自 develop 漂移，split 只搬包内文件、barrel 的 `export *` 也是包内边，不新增跨包边，故 fanOut 不因 split 改变）。
- 验证实跑：`tsc --noEmit -p tsconfig.json` 通过；`architecture-ratchet.test.ts` 9/9；`frontend-import-cycle-budget.test.ts` 15/15；`sessionStore.test.ts` + `chatSessionController.test.ts` + `transcriptScrollOwnership.test.tsx` 50/50。

- L_G frontend-import-cycle-budget: cycles=0 (directory+module+file；archguard-runner 在本 worktree 无 `.archguard` 产物、六个 scope 全 not-evaluated，故 L_G 读数取自提交的 `frontend-import-cycle-budget.test.ts` —— 与 AC-394 同一 Tarjan 核，扫描 `src` 目录图)

## Touches
- `src/modules/chat-session/scroll/index.ts`
- `src/modules/chat-session/scroll/transcriptFirstOpenSettle.ts`
- `src/modules/chat-session/scroll/transcriptRestoreAnchor.ts`
- `src/modules/chat-session/scroll/transcriptScrollController.ts`
- `src/modules/chat-session/scroll/transcriptScrollGeometry.ts`
- `src/modules/chat-session/scroll/transcriptSearchAnchor.ts`
- `src/modules/chat-session/scroll/useTranscriptScrollController.ts`
- `src/modules/chat-session/scroll/useTranscriptScrollIntentListeners.ts`
- `src/modules/chat-session/store/index.ts`
- `src/modules/chat-session/store/sessionHistoryPage.ts`
- `src/modules/chat-session/store/sessionOutline.ts`
- `src/modules/chat-session/store/sessionStore.ts`
- `src/modules/chat-session/store/sessionStoreDelivery.ts`
- `src/modules/chat-session/store/sessionStoreRows.ts`
- `src/modules/chat-session/store/sessionStoreSlot.ts`
- `src/modules/chat-session/store/sessionStoreTokenUsage.ts`
- `src/modules/chat-session/store/sessionStoreWindow.ts`
- `src/modules/chat-session/hooks/chatSessionController.ts`
- `src/modules/chat-session/hooks/chatSessionJumpController.ts`
- `src/modules/chat-session/hooks/chatSessionWindowController.ts`
- `src/modules/chat-session/hooks/useSessionStore.ts`
- `src/modules/chat-session/index.ts`
- `src/modules/chat-session/tests/chatSessionController.test.ts`
- `src/modules/chat-session/tests/sessionStore.test.ts`
- `src/modules/chat/tests/transcriptScrollOwnership.test.tsx`
- `server/shared/tests/architecture-ratchet.baseline.json`
- `scripts/contraction-candidates/dead-exports-baseline.json`
- `tasks/gap-routine-architecture-analysis-god-package-chat-session-hooks-regrowth.md`
