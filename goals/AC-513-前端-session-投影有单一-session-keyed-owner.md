---
id: AC-513
title: 前端 session 投影有单一 session-keyed owner
status: achieved
kind: criterion
goal: GOAL-063
criterion: npx vitest run
  src/modules/chat-session/tests/sessionWorkspaceController.test.ts
expect: The focused frontend contract test passes and proves transcript
  projection, activity, replay cursor, and pending delivery state are owned per
  app session ID; the app WebSocket stays shared; and transcript viewport/scroll
  state remains in a separate view controller.
origin: "GOAL-063 architecture plan task 5: consolidate client session facts
  without moving viewport geometry into the Session domain."
activatedAt: 2026-12-15T03:18:02.215Z
statusLog:
  - at: 2026-12-15T03:18:02.215Z
    from: draft
    to: active
    actor: goal-cli
    reason: ""
  - at: 2026-12-15T05:16:10.251Z
    from: active
    to: achieved
    actor: goal-driver
    reason: "I2: criterion pass"
fidelity:
  verdict: not-evaluated
  reason: no judge configured
  at: 2026-12-15T03:18:02.215Z
---
