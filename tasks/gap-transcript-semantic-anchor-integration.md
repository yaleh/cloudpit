---
id: gap-transcript-semantic-anchor-integration
title: 补齐语义锚点与 history operation 集成边界
status: ready
labels:
  - gap
  - defect
parent: null
children: []
extra: {}
depends_on:
  - gap-transcript-top-edge-older-page-policy
  - gap-transcript-history-operation-lifecycle
goal_ac: AC-545
---
## Proposal

对当前 semantic-anchor owner 做集成缺口审计和必要修复，不重复创建 viewport controller。重点覆盖 prepend 后的 late row geometry、WorkSegment regroup、同 timestamp identity、LazyMessageRow remount、tab reactivation、session switch、input takeover 和 stale response。核心验收对象是 anchor identity 与 pane-relative coordinate，而不是裸 scrollTop。

数据 operation 可以在有效 session 中提交，但 stale viewport token 不得恢复旧位置。capture/restore 必须使用同一 permanent wrapper geometry；WorkSegment 使用 stable member identity 映射到当前 group；锚点暂时不在 DOM 时等待 bounded commit，无法恢复时记录 unresolved residual。

## Plan

1. 先扩展现有 semantic-anchor、viewport takeover、transcriptNativeScroll 和 ownership 测试，建立 red-first 的集成场景。
2. 核对 `transcriptSemanticAnchor`、`transcriptRestoreAnchor`、operation generation 和 row measurement provenance 的实际边界，只修被测试证明的缺口。
3. 加入有限 stable-geometry settle 和 unresolved outcome；确保 native-first idle 与有限 app-owned correction 不双重补偿。
4. 以真实 Chromium 记录 anchor identity、pane-relative offset、row geometry、native scroll、app writes、operation generation 和 response timing。

## AC

- [ ] `npx vitest run src/modules/chat-session/tests/transcriptSemanticAnchorIntegration.test.ts`
- [ ] `npx vitest run src/modules/chat-session/tests/transcriptViewportTakeover.test.tsx src/modules/chat/tests/transcriptScrollOwnership.test.tsx src/modules/chat/tests/transcriptNativeScroll.test.tsx`
- [ ] prepend、late geometry、regroup、remount、reactivation、takeover 和 stale completion 均保持 anchor coordinate；unresolved 不假称成功。

## DoD

没有第二个 writer、没有全局 overflow-anchor hack、没有 height-delta fallback 作为 canonical identity。真实浏览器和 focused tests 都能区分 data commit 与 viewport correction authorization，并记录有界 residual。

## Touches

- src/modules/chat-session/scroll/transcriptSemanticAnchor.ts
- src/modules/chat-session/scroll/transcriptRestoreAnchor.ts
- src/modules/chat-session/scroll/transcriptViewportOperationOwner.ts
- src/modules/chat-session/scroll/transcriptScrollController.ts
- src/modules/chat-session/scroll/transcriptAnchorPolicy.ts
- src/modules/chat/transcript/rows/LazyMessageRow.tsx
- src/modules/chat/transcript/content/lazyRowIntrinsicGeometry.ts
- src/modules/chat/tests/transcriptSemanticAnchorIntegration.test.ts (new)
- src/modules/chat-session/tests/transcriptSemanticAnchor.test.ts
- src/modules/chat-session/tests/transcriptViewportTakeover.test.tsx
- src/modules/chat/tests/transcriptScrollOwnership.test.tsx
- src/modules/chat/tests/transcriptNativeScroll.test.tsx
- e2e/transcript-follow.spec.ts
- docs/evidence/transcript-anchor-integration/ (new)
- tasks/gap-transcript-semantic-anchor-integration.md (self)