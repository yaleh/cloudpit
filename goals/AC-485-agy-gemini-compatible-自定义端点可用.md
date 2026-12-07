---
id: AC-485
title: agy Gemini-compatible 自定义端点可用
status: achieved
kind: criterion
goal: GOAL-058
criterion: npx tsx --tsconfig server/tsconfig.json --test
  server/modules/providers/tests/agy-custom-endpoint.test.ts
expect: Settings 写入 modelProvider、customModelsConfig.customModels
  对象、GEMINI_API_KEY 与 GOOGLE_GEMINI_BASE_URL；secret 文件 0600 且只写；mock Gemini
  端点收到正确路径、鉴权头与模型名；多步工具 round-trip 的实测边界被如实记录，未测即标 not-evaluated。
origin: 本会话 2026-12-07 实测；criterion 指向 M4 将创建的专用测试文件
activatedAt: 2026-12-07T15:37:32.620Z
statusLog:
  - at: 2026-12-07T15:37:32.620Z
    from: draft
    to: active
    actor: goal-cli
    reason: ""
  - at: 2026-12-07T17:53:42.374Z
    from: active
    to: achieved
    actor: goal-driver
    reason: "I2: criterion pass"
fidelity:
  verdict: not-evaluated
  reason: no judge configured
  at: 2026-12-07T15:37:32.620Z
timeoutMs: 180000
---
