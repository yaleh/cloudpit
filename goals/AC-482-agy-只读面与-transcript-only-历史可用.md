---
id: AC-482
title: agy 只读面与 transcript-only 历史可用
status: draft
kind: criterion
goal: GOAL-058
criterion: npx tsx --tsconfig server/tsconfig.json --test
  server/modules/providers/tests/agy-read-facets.test.ts
expect: provider id agy 已注册且 auth、models、MCP、skills、shell 可读；同步器只读
  conversation_summaries.db 元数据与 transcript_full.jsonl，绝不解析 conversations 目录下的
  protobuf 数据库；缺失字段或越界读取即红。
origin: 本会话 2026-12-07 实测存储布局与 quay 仓 2026-12-04 的 agy MCP 路径实测
timeoutMs: 180000
---
