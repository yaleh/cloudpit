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

- [x] `npx vitest run src/modules/chat/tests/olderHistoryStatusSurface.test.tsx`
- [x] `npx playwright test e2e/transcript-prefetch.spec.ts -g "older history status|older-page retry|loading manual intent"`
- [x] loading/error/success 在 bar 离屏时可见，仍只有一个 `[data-older-history]`，local reveal 不伪装成 network load。

## DoD

真实浏览器截图和时间线证明请求开始即有 status；bar 离屏后 status 仍能说明 loading 或 failure；Retry 是可操作且有界的；成功 notice 与失败 notice 不互相覆盖。移动和桌面均验证。

## 验证记录

- 单元 AC：`npx vitest run src/modules/chat/tests/olderHistoryStatusSurface.test.tsx` → 10 passed。覆盖 accepted-loading（page/all 两源）、bar 离屏后 loading 仍在、error sticky 且普通 wheel/pointer/key 不清除、notice Retry 只 replay 一次、page/load-all/local 三套成功文案分离、始终只有一个 `[data-older-history]`。
- E2E AC：`npx playwright test e2e/transcript-prefetch.spec.ts -g "older history status|older-page retry|loading manual intent"` → 3 passed。新用例时间线（`docs/evidence/older-history-status/timeline.json`）：older 请求发出于 t=5209ms，6s 延迟仍未返回时 loading status 已于 t=5348ms 可见（kind=loading, source=page, shown=20）；`barVisibleDuringLoading=false`；持续 500 时 automaticAttempts=2（一次自动重试），status Retry 仅开 retryAttempts=1 新链；错误状态经普通滚动后仍可见并在 390x844 手机宽度下仍在视口内。
- 证据截图（1200x460 + 390x844）：`docs/evidence/older-history-status/{loading-offscreen,success-offscreen,error-offscreen,retry-resolved}-*.png`。
- 成功 notice 保持既有 4s 计时与手势 dismiss；loading/error 为 sticky，普通滚动不清除 unresolved error。
- `npx tsc --noEmit -p tsconfig.json` 通过；chat + chat-session 全量 1922 passed（其中 inlineQuoteChip 的 en/zh-CN key-set pin 随新增 3 个文案键重钉）。
- registry-bare-filename-scan 在本仓库 exit 1 仅为 known-sample canary `supervisor-bus-identity.sh` 缺失（非 quay 树，not-applicable）。
- 该轴仍暗,理由:本次仅改 chat 历史状态投影与文案，不新增模块分层或依赖边，未触发 L_D/L_G 判据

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

## Blocker

**2026-12-18T17:19:41.608Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: not ok - server/shared/tests/architecture-ratchet-pin-freshness.test.ts:   AssertionError [ERR_ASSERTION]: ratchet-freshness: lineBudget <total> pin=312730 measured=312736 — 实测高于 pin（回归已发生） [baseline A/B: HARD RED (task-introduced-red) — the task's red set is NOT a subset of the develop baseline red set: added=server/shared/tests/architecture-ratchet-pin-freshness.test.ts,server/shared/tests/architecture-ratchet.test.ts,server/shared/tests/provider-session-ownership-architecture.test.ts changed=-]
- run_id：wk-prod-anchor
- session_id：db17582e-2dc4-4225-8c2a-f330fec4d142
