---
id: AC-557
title: 客户端端点积压闸（census 判据）
status: draft
kind: criterion
goal: GOAL-070
criterion: npx tsx --tsconfig server/tsconfig.json --test
  server/modules/auth/tests/shared-instance-client-endpoint-coverage.test.ts
expect: 判据 4/4 pass；client endpoints=222；APP_UI_BACKLOG 与 SETTINGS_BACKLOG 为空；剩余
  24 条全部为显式 deny 组；任何未分类 client 调用或失效 backlog 条目即红。
origin: GOAL-070 退出条件 1；2026-12-21 实测读数。
---
