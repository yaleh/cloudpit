---
id: AC-489
title: codebuddy resident ACP 多轮宿主可用（回放边界、cancel、并发拒绝、无残留）
status: achieved
kind: criterion
goal: GOAL-059
criterion: npx tsx --tsconfig server/tsconfig.json --test
  server/modules/providers/tests/codebuddy-resident-acp.test.ts
expect: 一会话一 codebuddy acp 进程；连续两轮 prompt 在同一进程内完成；historyReplay:start 到 end
  之间的回放帧不落为新输出，live 轮开头偶发的 user_message_chunk 不把用户输入画两遍；cancel
  以通知形态发出后进程仍存活且下一轮正常 end_turn；第二个并发 prompt 在 multiplexedHost:false
  下被显式拒绝而不是静默丢弃；close 后进程组无残留。任一轮丢帧、回放画重或并发静默失败即红。
origin: 2026-12-10 本会话实测；证据见 docs/proposals/codebuddy-provider-integration.md
  §2.3/§2.4/§2.7/§2.8/§2.9 与 §7.3 决策 A；criterion 指向 M2 将创建的专用测试文件
activatedAt: 2026-12-10T06:08:00.555Z
statusLog:
  - at: 2026-12-10T06:08:00.555Z
    from: draft
    to: active
    actor: goal-cli
    reason: ""
  - at: 2026-12-10T07:44:41.277Z
    from: active
    to: achieved
    actor: goal-driver
    reason: "I2: criterion pass"
fidelity:
  verdict: not-evaluated
  reason: no judge configured
  at: 2026-12-10T06:08:00.554Z
timeoutMs: 300000
---
