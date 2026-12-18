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

- [x] `npx vitest run src/modules/chat-session/tests/transcriptSemanticAnchorIntegration.test.ts`
- [x] `npx vitest run src/modules/chat-session/tests/transcriptViewportTakeover.test.tsx src/modules/chat/tests/transcriptScrollOwnership.test.tsx src/modules/chat/tests/transcriptNativeScroll.test.tsx`
- [x] prepend、late geometry、regroup、remount、reactivation、takeover 和 stale completion 均保持 anchor coordinate；unresolved 不假称成功。

## DoD

没有第二个 writer、没有全局 overflow-anchor hack、没有 height-delta fallback 作为 canonical identity。真实浏览器和 focused tests 都能区分 data commit 与 viewport correction authorization，并记录有界 residual。

## Evidence

- Focused：`transcriptSemanticAnchorIntegration.test.ts` 13/13；三个既有所有权测试 55/55；`src/modules/chat{,-session}/tests` 179 文件 1489/1489；`tsc -p tsconfig.json` clean。
- 真实 Chromium：`npx playwright test e2e/transcript-follow.spec.ts --grep "AC-110"` 通过；读数 identity `e2e-transcript-follow-turn-4:user:0`，pane-relative offset 90→90，older page 20→24 行提交，window 内 downward app writes 为空。
- 未解决锚点：`data-transcript-anchor-residual` 记录 `{kind,identity,framesWaited}`（上限 `UNRESOLVED_ANCHOR_WAIT_FRAMES`）；新输入按 stale 取消，不写 residual。
- 完整 real-browser matrix（延迟/失败、status、reload/reactivation ledger）由依赖本任务的 AC-546 `gap-transcript-browsing-acceptance` 承担。
- 细节：`docs/evidence/transcript-anchor-integration/README.md`。同 spec 的 `first open geometry settle` 用例在本环境 pristine develop 上以同样 ~4px 漂移失败，属既有基线红，非本任务引入。

## ADR-007 暗轴

该轴仍暗,理由:本任务只涉及前端 semantic-anchor/viewport owner 与 focused/真实浏览器验证，未运行 ArchGuard 分层轴扫描，故该轴无读数。

## Touches

- src/modules/chat-session/scroll/transcriptSemanticAnchor.ts
- src/modules/chat-session/scroll/transcriptRestoreAnchor.ts
- src/modules/chat-session/scroll/transcriptViewportOperationOwner.ts
- src/modules/chat-session/scroll/transcriptScrollController.ts
- src/modules/chat-session/scroll/transcriptAnchorPolicy.ts
- src/modules/chat/transcript/rows/LazyMessageRow.tsx
- src/modules/chat/transcript/content/lazyRowIntrinsicGeometry.ts
- src/modules/chat-session/tests/transcriptSemanticAnchorIntegration.test.ts (new)
- src/modules/chat-session/tests/transcriptSemanticAnchor.test.ts
- src/modules/chat-session/tests/transcriptViewportTakeover.test.tsx
- src/modules/chat/tests/transcriptScrollOwnership.test.tsx
- src/modules/chat/tests/transcriptNativeScroll.test.tsx
- e2e/transcript-follow.spec.ts
- docs/evidence/transcript-anchor-integration/ (new)
- server/shared/tests/architecture-ratchet.baseline.json
- tasks/gap-transcript-semantic-anchor-integration.md (self)