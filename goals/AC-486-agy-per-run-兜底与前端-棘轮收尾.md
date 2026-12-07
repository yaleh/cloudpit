---
id: AC-486
title: agy per-run 兜底与前端/棘轮收尾
status: draft
kind: criterion
goal: GOAL-058
criterion: npx tsx --tsconfig server/tsconfig.json --test
  server/modules/providers/tests/agy-perrun-frontend.test.ts
expect: headless stream-json 的 event=user 多轮输入可解析并落为同一 conversation；provider
  descriptor、logo、12 个语言包与 API 文档齐全；capability 表与架构基线同步更新；typecheck 与全量 suite
  绿，任一缺项即红。
origin: 本会话 2026-12-07 实测 headless event=user 多轮与 12 语言包布局
timeoutMs: 300000
---
