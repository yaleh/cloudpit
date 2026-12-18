---
id: gap-transcript-browsing-acceptance
title: 建立 transcript 浏览稳定性的最终真实浏览器验收
status: ready
labels:
  - gap
  - ui
parent: null
children: []
extra: {}
depends_on:
  - gap-transcript-top-edge-older-page-policy
  - gap-transcript-history-operation-lifecycle
  - gap-transcript-offscreen-history-status
  - gap-transcript-semantic-anchor-integration
goal_ac: AC-546
---
## Proposal

建立最终真实 Chromium 集成验收，不重复实现已有 scrub loader 或 viewport primitives。验收以 fresh source build 为准，记录 frontend/server fingerprint，并把顶部翻页、延迟、失败、Retry、reload/reactivation、stream/layout、jump、takeover 和 AC-218/219 scrub 回归放进同一套可归因 ledger。

## Plan

1. 建立专用 `e2e/transcript-browsing-acceptance.spec.ts`，通过稳定 seeded sessions 和真实 route/network 操作覆盖各场景。
2. 在 navigation init 中记录 requests、response status/attempt、app scrollTop writes/stacks、input sequence、viewport owner/generation、anchor identity/coordinate、row geometry 和 status surface。
3. 将 scrub pause/resume/latest-wins 作为既有 AC-218/219 的回归臂，不复制 production loader；失败时按 source build fingerprint 归因。
4. 运行至少两次 fresh source instance，保存 docs/evidence ledger、截图和 console/network 结果；只在所有前置任务落地后重写 AC-546。

## AC

- [ ] `npx playwright test e2e/transcript-browsing-acceptance.spec.ts`
- [ ] 两次 fresh source build 运行均记录相同关键不变量：top-edge request、offscreen status、failure latch、anchor coordinate、takeover no-write、scrub latest-wins。
- [ ] AC-218/219 既有 scrub 规范仍通过；本任务不新增第二个 scrub 实现。

## DoD

交付真实浏览器 request/write/anchor/status ledger、截图、console/network 摘要和 frontend/server build fingerprint。测试不使用 skip/retry 掩盖问题，不以当前 :3001 stale bundle 代替 source build；所有 failure 都能归因到产品行为、测试夹具或环境。

## Touches

- e2e/transcript-browsing-acceptance.spec.ts (new)
- e2e/transcript-prefetch.spec.ts
- e2e/transcript-follow.spec.ts
- e2e/transcript-scrub-smooth.spec.ts
- e2e/transcript-global-scrollbar.spec.ts
- docs/evidence/transcript-browsing-acceptance/ (new)
- tasks/gap-transcript-browsing-acceptance.md (self)