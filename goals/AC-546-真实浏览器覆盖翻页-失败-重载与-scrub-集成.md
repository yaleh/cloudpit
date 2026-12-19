---
id: AC-546
title: 真实浏览器覆盖翻页、失败、重载与 scrub 集成
status: achieved
kind: criterion
goal: GOAL-069
criterion: npx playwright test e2e/transcript-browsing-acceptance.spec.ts
expect: 专用真实 Chromium 验收覆盖：顶部边缘翻页、延迟 loading、持续
  5xx、Retry、reload/reactivation、stream/layout、jump、输入接管，以及复用 AC-218/219 的 scrub
  pointer pause/resume/latest-wins 回归；记录 source build fingerprint、请求、应用 scroll
  writes、owner/generation、semantic anchor 和可见 status。
origin: 用户 2026-12-19 要求基于近期 transcript 会话和任务建立完整实现验收；架构提案
  docs/proposals/proposal-transcript-browsing-operation-coordination.md。
activatedAt: 2026-12-18T16:15:30.664Z
statusLog:
  - at: 2026-12-18T16:15:30.664Z
    from: draft
    to: active
    actor: goal-driver
    reason: "triage: activate"
  - at: 2026-12-19T08:51:18.005Z
    from: active
    to: achieved
    actor: goal-driver
    reason: "I2: criterion pass"
fidelity:
  verdict: faithful
  reason: "fidelity judge: faithful"
  at: 2026-12-18T16:15:30.664Z
timeoutMs: 240000
---
