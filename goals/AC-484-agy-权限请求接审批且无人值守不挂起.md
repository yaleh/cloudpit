---
id: AC-484
title: agy 权限请求接审批且无人值守不挂起
status: draft
kind: criterion
goal: GOAL-058
criterion: npx tsx --tsconfig server/tsconfig.json --test
  server/modules/providers/tests/agy-permission-bridge.test.ts
expect: session/request_permission 的 allow 与 deny 选项映射到本项目审批请求；allow
  后工具真实执行、deny 后不执行；无浏览器连接且无用户轮时自动拒绝并结束该轮，不留下挂起请求。
origin: 本会话 2026-12-07 实测 request_permission 的 allow_once 与 reject_once 选项及 allow 后命令执行
timeoutMs: 180000
---
