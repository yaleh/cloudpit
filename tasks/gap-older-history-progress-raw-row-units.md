---
id: gap-older-history-progress-raw-row-units
title: 旧历史进度改用已加载的持久行 / 服务端 total，消除折叠行与 raw 行混用
status: ready
labels:
  - gap
  - ui
parent: null
children: []
extra:
  schema: execution
---
## Proposal

- `OlderHistoryBar` shows `Showing {shown} of {total}`. `total` is the server's persisted row count (`fetchHistory`), while `shown` is `chatMessages.length`, produced from `sessionStore.getMessages()` → `computeMerged` → `groupThinkingBursts`, which folds consecutive thinking updates into one row. On 100e62c1 all 319 persisted rows load but `shown` stops at 222; on b37523fe 560→407; on 7d30eb84 Load all shows `All messages loaded | Showing 150 of 3370`; a 50-row page can add only 2 folded rows (agy b37523fe page 2). The count is not a truthful progress and can never reach `total` at exhausted.
- Fix: expose `loaded` = raw persisted rows held (`slot.offset` / `serverMessages.length`) and `total` = `slot.total`; render `Loaded {loaded} of {total}` (or explicit raw units) and add `data-older-history-loaded`; keep the folded/drawn count separate (`data-older-history-shown` or `-drawn`). `All messages loaded` only when `loaded >= total`/`hasMore=false`; at exhausted the final reading is `total/total`. Update all 12 locales. Keep the four-state and `shown<=total` contract.

## Plan

1. Plumb raw held rows from the session store/controller to the pane/bar.
2. Add `loaded` to the reading/selector; keep `shown` as folded drawn rows (or rename explicitly and update tests).
3. Update copy/attributes/locales; ensure all-loaded is consistent with loaded==total.
4. Tests: selector with folded/raw divergence, real browser paging increments equal raw page lengths, Load all consistent, exhausted final count.

## AC

- [x] `npx vitest run src/modules/chat/tests/olderHistoryBar.test.tsx` exits 0 with a fixture raw 20 / folded 4 / total 319: reading `loaded=20`, `shown=4`, visible `20 / 319`, `data-older-history-loaded="20"`.
- [x] Real browser on 100e62c1: each Load earlier increments `loaded` by the page's raw length (50, final 49), all loaded = `319 / 319`, never `222 / 319`; `Load all` shows `All messages loaded` with `319 / 319`; `local` Show earlier changes only the drawn count.
- [x] `shown <= total`/realtime-over-total unit cases stay green; 12 locale files updated; e2e reads `data-older-history-loaded`, AC-110 marker still readable.
- [x] Evidence in `docs/evidence/older-history-progress/`.

## DoD

Real browser readings, commit, typecheck, scoped tests; no page-size/store-protocol change.

## Touches

- tasks/gap-older-history-progress-raw-row-units.md (self)
- src/modules/chat-session/utils/session/history/olderHistoryState.ts
- src/modules/chat/transcript/OlderHistoryBar.tsx
- src/modules/chat/transcript/ChatMessagesPane.tsx
- src/modules/chat/ChatInterface.tsx
- src/modules/chat-session/hooks/chatSessionController.ts
- src/modules/i18n/locales/*/chat.json
- src/modules/chat/tests/olderHistoryBar.test.tsx
- src/modules/chat/tests/inlineQuoteChip.test.tsx
- e2e/transcript-prefetch.spec.ts
- docs/evidence/older-history-progress/ (new)

## ADR-007 dark axis

该轴仍暗,理由:本任务只把 older-history 进度读数从折叠行改到 raw persisted 行并补选择器/文案/测试，不新增模块目录、不新增跨包导入边，目录级 SCC 读数不变。

## Evidence

- docs/evidence/older-history-progress/readings.md
- docs/evidence/older-history-progress/readings.json

## Blocker

**2026-12-15T09:24:42.052Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: not ok - server/shared/tests/provider-session-ownership-architecture.test.ts:   AssertionError [ERR_ASSERTION]: the hooks owner must really shrink against the pre-goal tree (6615→6217); a relocation that leaves it flat is not a reduction [baseline A/B: HARD RED (task-introduced-red) — the task's red set is NOT a subset of the develop baseline red set: added=server/shared/tests/provider-session-ownership-architecture.test.ts,src/modules/chat/tests/inlineQuoteChip.test.tsx,server/shared/tests/provider-session-ownership-architecture.test.ts,src/modules/chat/tests/inlineQuoteChip.test.tsx changed=-]
- run_id：wk-prod-anchor
- session_id：88da3407-a07b-4310-a0de-1571495e37db
