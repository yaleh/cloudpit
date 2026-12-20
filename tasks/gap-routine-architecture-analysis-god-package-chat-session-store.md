---
id: gap-routine-architecture-analysis-god-package-chat-session-store
title: "architecture-analysis: fresh scope 93e0a992 (generatedAt
  2026-12-20T06:47:55Z, staleness=fresh @6a3da871b4f9):
  modules/chat-session/store = 22 files / 77 entities / fanIn 11 / fanO"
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
fresh scope 93e0a992 (generatedAt 2026-12-20T06:47:55Z, staleness=fresh @6a3da871b4f9): modules/chat-session/store = 22 files / 77 entities / fanIn 11 / fanOut 172 — the largest entity bucket in src and the only src package flagged on all four signals (tooManyEntities at default minEntities=50); its files already cluster into session*/sessionWorkspace*/delivery/history families behind a 16-line index.ts

载体记录（逐字来源）：`.quay/routine-findings.jsonl` · routine `architecture-analysis` · probe `architecture-analysis` · runId `architecture-analysis-1797749164167` · ts `2026-12-20T06:46:04.167Z`。

该 finding 由例程的机械通道产出，本任务由**同一条通道**依赖 `plugin/scripts/routine-file-gate.ts` 的三道闸
（quality / dedup / rate）机械立案 —— ⛔ 不是由人转抄，也不是由探针自行执行。

- concept_key：`architecture-analysis|god-package-chat-session-store`
- 观测符号：`sessionStore`、`sessionWorkspaceStore`、`sessionStoreDelivery`、`sessionStoreHistoryRead`、`sessionWorkspaceFrames`
- 涉及文件：
- `src/modules/chat-session/store/sessionStore.ts:1`
- `src/modules/chat-session/store/sessionWorkspaceStore.ts:1`
- `src/modules/chat-session/store/index.ts:1`
- `src/modules/chat-session/tests/sessionStore.test.ts:1`
- kind：`god-package`
- verdict：`CONFIRMED`

## Requested action
split into store/session, store/workspace, store/delivery with a shared core leaf, keeping index.ts as the only door; sweep the 29 import sites of 'chat-session/store' and assert archguard_detect_cycles (scope 93e0a992, outputScope package) still returns cycles=[] maxScc=1

## Effect Prediction
- metric: concept_recurs_after_merge
- expected: false
- statement: 修复后 `architecture-analysis|god-package-chat-session-store` 不再以同一 concept_key 复发（同 routine + concept_key 的后续记录数应为 0）
- recorded_at: 2026-12-20T06:46:04.167Z

## AC
- [ ] `.quay/routine-findings.jsonl` 中 finding `god-package-chat-session-store`（routine `architecture-analysis`，runId `architecture-analysis-1797749164167`）所描述的问题被复核并处置
- [ ] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [ ] 上面的判据实跑通过
- [ ] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## Touches
- `src/modules/chat-session/store/sessionStore.ts`
- `src/modules/chat-session/store/sessionWorkspaceStore.ts`
- `src/modules/chat-session/store/index.ts`
- `src/modules/chat-session/tests/sessionStore.test.ts`
- `tasks/gap-routine-architecture-analysis-god-package-chat-session-store.md`