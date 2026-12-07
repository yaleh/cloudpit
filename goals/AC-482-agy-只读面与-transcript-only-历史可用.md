---
id: AC-482
title: agy 只读面与 transcript-only 历史可用
status: achieved
kind: criterion
goal: GOAL-058
criterion: npx tsx --tsconfig server/tsconfig.json --test
  server/modules/providers/tests/agy-read-facets.test.ts
expect: provider id agy 已注册且 auth、models、MCP、skills、shell 可读；同步器只读
  conversation_summaries.db 元数据与 transcript_full.jsonl，绝不解析 conversations 目录下的
  protobuf 数据库；缺失字段或越界读取即红。
origin: 本会话 2026-12-07 实测；criterion 指向 M1 将创建的专用测试文件
activatedAt: 2026-12-07T15:37:22.725Z
statusLog:
  - at: 2026-12-07T15:37:22.725Z
    from: draft
    to: active
    actor: goal-cli
    reason: ""
  - at: 2026-12-07T16:33:51.192Z
    from: active
    to: achieved
    actor: goal-driver
    reason: "I2: criterion pass"
fidelity:
  verdict: not-evaluated
  reason: no judge configured
  at: 2026-12-07T15:37:22.725Z
timeoutMs: 180000
---
