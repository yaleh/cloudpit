---
id: gap-transcript-offscreen-history-status
title: 旧页加载与错误反馈移出滚动内容生命周期
status: ready
labels:
  - gap
  - ui
parent: null
children: []
extra: {}
depends_on:
  - gap-transcript-history-operation-lifecycle
goal_ac: AC-544
---
## Proposal

扩展现有 `OlderHistoryNotice` 为 history operation 的 pane-level status surface。loading 必须在 operation accepted 时出现；旧历史 bar 因 prepend restore 离开 pane 后，loading、error/Retry 和 success 仍可见。保持一个 in-flow `[data-older-history]` 控制，不复制第二个 older-history control；network page、Load all、local Show earlier/Show all 的状态和文案必须分开。

## Plan

1. 先写组件/状态投影测试，固定 loading、retrying、failed、success、local reveal 和 single-control invariant。
2. 将 operation snapshot 接入现有 notice hook；状态变化不依赖 bar 是否仍在 pane viewport 内。
3. 对 1200x460 和 390x844 真实页面做延迟、持续失败、显式 Retry、自动顶部加载和 anchor restore 读数。
4. 保留现有成功通知计时和手势 dismiss 语义，但 unresolved error 不得被普通 scroll 静默清掉。

## AC

- [ ] `npx vitest run src/modules/chat/tests/olderHistoryStatusSurface.test.tsx`
- [ ] `npx playwright test e2e/transcript-prefetch.spec.ts -g "older history status|older-page retry|loading manual intent"`
- [ ] loading/error/success 在 bar 离屏时可见，仍只有一个 `[data-older-history]`，local reveal 不伪装成 network load。

## DoD

真实浏览器截图和时间线证明请求开始即有 status；bar 离屏后 status 仍能说明 loading 或 failure；Retry 是可操作且有界的；成功 notice 与失败 notice 不互相覆盖。移动和桌面均验证。

## Touches

- src/modules/chat/transcript/history/OlderHistoryNotice.tsx
- src/modules/chat/transcript/history/useOlderHistoryNotice.ts
- src/modules/chat/transcript/history/OlderHistoryBar.tsx
- src/modules/chat/transcript/ChatMessagesPane.tsx
- src/modules/chat/ChatInterface.tsx
- src/modules/chat-session/utils/session/history/olderHistoryState.ts
- src/modules/chat/tests/olderHistoryStatusSurface.test.tsx (new)
- src/modules/chat/tests/olderHistoryBar.test.tsx
- src/modules/chat/tests/inlineQuoteChip.test.tsx
- e2e/transcript-prefetch.spec.ts
- src/modules/i18n/locales/*/chat.json
- docs/evidence/older-history-status/ (new)
- tasks/gap-transcript-offscreen-history-status.md (self)
