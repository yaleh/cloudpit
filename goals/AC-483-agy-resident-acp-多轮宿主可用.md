---
id: AC-483
title: agy resident ACP 多轮宿主可用
status: draft
kind: criterion
goal: GOAL-058
criterion: npx tsx --tsconfig server/tsconfig.json --test
  server/modules/providers/tests/agy-resident-acp.test.ts
expect: fake ACP transport 下同一会话连续两轮成功且 sessionId 不变；session/cancel
  后进程仍存活并可继续下一轮；session/close 后无残留进程；resident capability 只在上述读数通过后声明，未测即 false。
origin: 本会话 2026-12-07 实测 ACP
  session/new、session/prompt、session/update、session/load 与权限帧
timeoutMs: 180000
---
