---
id: gap-transcript-history-operation-lifecycle
title: 旧页读取建立可锁存的 operation 生命周期
status: ready
labels:
  - gap
  - defect
parent: null
children: []
extra: {}
depends_on:
  - gap-transcript-top-edge-older-page-policy
goal_ac: AC-543
---
## Proposal

把 older-page read 的 accepted、loading、retrying、success、failed、aborted/stale、zero-progress 统一成可识别的 operation 生命周期。复用 `sessionHistoryPage` 的错误分类和单次 bounded retry，不在 dispatcher、controller、UI 再加第二套 retry。最终失败按 session、strategy、cursor/window revision 锁存；被动 scroll/proximity 不能重复开启同一失败 cursor，只有显式 Retry 创建新 request id 和 retry budget。

数据提交授权和 viewport correction 授权保持分离：同 session 的有效页可以按 store policy 合并，但用户 takeover 或 generation 变化后不得恢复旧 anchor。abort/session switch 不得呈现为失败。

## Plan

1. 建立 operation lifecycle 的纯状态测试，覆盖 transient fail-once、persistent 5xx、4xx/timeout、zero-progress、abort 和 session switch。
2. 在既有 history reader/store failure face 上增加 cursor/revision latch 与 request identity，移除任何会在 passive scroll 后重新触发失败读的路径。
3. 保留显式 control 的单槽 queue；Retry 清除旧 latch、创建新 request id，并让 UI/viewport 收到一致的 lifecycle snapshot。
4. 更新 older-page retry/loading e2e 和之前的 failure evidence，确认失败后无重复请求。

## AC

- [ ] `npx vitest run src/modules/chat/tests/transcriptHistoryOperationLifecycle.test.ts`
- [ ] `npx playwright test e2e/transcript-prefetch.spec.ts -g "older-page retry|loading manual intent"`
- [ ] 同一失败 cursor 在 bounded retry exhausted 后被 passive scroll 锁住；显式 Retry 只开启一个新 request chain；abort 不变成 error。

## DoD

request ledger、attempt、cursor revision 和状态转移可复核；持续失败不会在页面顶部反复请求；显式 Retry 成功后 latch 清除；同 session 数据提交与 viewport restore 的授权分别可测试。

## Touches

- server/modules/providers/list/claude/sessions/history.ts
- src/modules/chat-session/store/sessionHistoryPage.ts
- src/modules/chat-session/store/sessionHistoryOperation.ts (new)
- src/modules/chat-session/store/sessionOlderPageRead.ts
- src/modules/chat-session/store/sessionStore.ts
- src/modules/chat-session/store/sessionStoreWindowCommands.ts
- src/modules/chat-session/store/sessionStoreHistoryCommands.ts
- src/modules/chat-session/scroll/olderPageDispatcher.ts
- src/modules/chat-session/hooks/chatSessionController.ts
- src/modules/chat-session/index.ts
- src/modules/chat/tests/transcriptHistoryOperationLifecycle.test.ts (new)
- src/modules/chat/tests/olderPageRetry.test.tsx
- e2e/transcript-prefetch.spec.ts
- tasks/gap-transcript-history-operation-lifecycle.md (self)