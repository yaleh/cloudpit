---
id: gap-transcript-top-edge-older-page-policy
title: 旧页自动加载改为已加载窗口顶部触发
status: ready
labels:
  - gap
  - defect
parent: null
children: []
extra: {}
goal_ac: AC-542
---
## Proposal

移除旧历史离顶部两屏自动预取，建立明确的 loaded-window top-edge policy。自动 older-page 请求只能由到达已加载窗口顶部附近的向上意图触发；向下输入、普通中段滚动和程序化 prepend restore 不得触发。保留短首屏无原生溢出时的 wheel/touch/key 直接意图入口、显式 Load earlier、单飞和顶部重复手势释放。

这项任务显式 supersede 当前 `OLDER_PAGE_PREFETCH_VIEWPORTS=2` 的行为合同；不改变页大小、SessionStore offset/merge 协议或 semantic-anchor writer。AC-216 相关触发断言需要按新产品决策改写，锚点稳定回归仍保留。

## Plan

1. 先建立 red-first 的纯策略和 controller/dispatcher 测试，固定顶部阈值、短 pane、向下负控、同手势、在途和新手势释放。
2. 将 proximity 入口改为顶部边缘策略；保留 intent/control 共用 guarded dispatcher，程序化 scroll report 只可释放当前 operation，不可启动新读。
3. 更新真实浏览器 prefetch spec：中段滚动零请求、顶部向上恰好一页、短首屏向上可读、向下不读、连续顶部手势不风暴。
4. 合并 develop 后重跑相关 scroll ownership、prefetch、older-history loading/feedback 和 semantic-anchor 回归。

## AC

- [ ] `npx vitest run src/modules/chat/tests/transcriptTopEdgeOlderPagePolicy.test.ts`
- [ ] `npx playwright test e2e/transcript-prefetch.spec.ts -g "top edge older page|short first page|downward input"`
- [ ] AC-216 的旧两屏触发断言已被明确替换为顶部策略；页大小、短首屏入口、single-flight 和 anchor restore 回归保持通过。

## DoD

真实浏览器 request ledger 证明中段不读、顶部向上单次读、向下不读、短首屏可读；同手势和 in-flight guard 不产生风暴。所有滚动写入仍经现有 controller，且没有创建第二个 older-page request path。

## Touches

- src/modules/chat-session/utils/session/history/sessionMessagePagination.ts
- src/modules/chat-session/scroll/olderPageDispatcher.ts
- src/modules/chat-session/hooks/chatSessionScrollController.ts
- src/modules/chat-session/scroll/useTranscriptScrollIntentListeners.ts
- src/modules/chat-session/scroll/transcriptScrollController.ts
- src/modules/chat/tests/transcriptTopEdgeOlderPagePolicy.test.ts (new)
- src/modules/chat/tests/transcriptScrollOwnership.test.tsx
- e2e/transcript-prefetch.spec.ts
- tasks/gap-transcript-top-edge-older-page-policy.md (self)