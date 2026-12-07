---
id: AC-485
title: agy Gemini-compatible 自定义端点可用
status: draft
kind: criterion
goal: GOAL-058
criterion: npx tsx --tsconfig server/tsconfig.json --test
  server/modules/providers/tests/agy-custom-endpoint.test.ts
expect: Settings 写入 modelProvider、customModelsConfig.customModels
  对象、GEMINI_API_KEY 与 GOOGLE_GEMINI_BASE_URL；secret 文件 0600 且只写；mock Gemini
  端点收到正确路径、鉴权头与模型名；多步工具 round-trip 的实测边界被如实记录，未测即标 not-evaluated。
origin: 2026-12-04 会话 1882522c 对 1.5.22 的 LiteLLM Gemini-compatible
  实测，2026-12-07 未在 1.5.25 复测
timeoutMs: 180000
---
