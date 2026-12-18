---
id: AC-543
title: 旧页读取失败按 cursor 锁存且显式重试
status: achieved
kind: criterion
goal: GOAL-069
criterion: npx vitest run
  src/modules/chat/tests/transcriptHistoryOperationLifecycle.test.ts
expect: 专用测试证明：transient failure 仅自动重试一次；持续失败和 zero-progress 锁存到
  session、strategy、cursor revision；被动 scroll/proximity 不会再次请求；显式 Retry 开启新的
  request id 和 retry budget；abort/session switch 不显示为错误；在途显式点击最多排队一次。
origin: 用户 2026-12-19 要求补测延迟与失败路径；架构提案
  docs/proposals/proposal-transcript-browsing-operation-coordination.md。
activatedAt: 2026-12-18T16:12:05.442Z
statusLog:
  - at: 2026-12-18T16:12:05.442Z
    from: draft
    to: active
    actor: goal-driver
    reason: "triage: activate"
  - at: 2026-12-18T16:57:37.954Z
    from: active
    to: achieved
    actor: goal-driver
    reason: "I2: criterion pass"
fidelity:
  verdict: faithful
  reason: "fidelity judge: faithful"
  at: 2026-12-18T16:12:05.442Z
---
