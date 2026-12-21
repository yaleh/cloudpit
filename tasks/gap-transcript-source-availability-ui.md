---
id: gap-transcript-source-availability-ui
title: 把 transcript source availability 渲染到 older-history bar 与消息面板
status: ready
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
---
## Proposal

`sessionSourceAccess` 已由 workspace store 暴露（`beginSourceRead` / `reloadSourceRead` / `acceptSourcePage` / `getSourceAccess`），但没有任何组件读取 `getSourceAccess`（`rg getSourceAccess src --glob '!**/tests/**'` 只命中 store），真实页面上看不到 missing/unavailable/partial，也没有 Retry 入口。本任务把该读数接到 older-history bar 与消息面板：loading 显示进行中、missing/unavailable 显示可重试错误、partial 显示部分可用、stale 响应不覆盖已渲染行；复用既有 OlderHistoryBar 与语义锚点，不新增 viewport controller、不复制 transcript。按 AGENTS.md 的 UI DoD，需要 MCP 浏览器实操截图与场景运行器报告。

## AC

- [ ] `npx vitest run src/modules/chat/transcript/tests/sourceAvailabilityNotice.test.tsx` exits 0 and proves each state renders its own notice, Retry starts a new request chain, a stale response never replaces rendered rows, and a successful empty transcript still reads as empty (not an error).
- [ ] `node scripts/ui-scenario.mjs scripts/ui-scenarios/transcript-source-availability.json` exits 0 and its report shows available → missing → retry → restored with stable message ids and no duplicate rows; the task record links the MCP browser screenshots under `tmp/`.

## DoD

In a real running page, a session whose transcript source is removed shows an explicit missing/unavailable notice with Retry instead of an empty transcript, Retry after the source returns restores the same rows without duplication, and the older-history loading/error feedback stays visible while the viewport anchor is preserved; screenshots and the scenario report are attached to the task.

## Touches

- src/modules/chat/transcript/history/OlderHistoryBar.tsx
- src/modules/chat/transcript/history/OlderHistoryNotice.tsx
- src/modules/chat/transcript/history/useOlderHistoryNotice.ts
- src/modules/chat/transcript/ChatMessagesPane.tsx
- src/modules/chat/transcript/tests/sourceAvailabilityNotice.test.tsx (new)
- scripts/ui-scenarios/transcript-source-availability.json (new)
- tasks/gap-transcript-source-availability-ui.md