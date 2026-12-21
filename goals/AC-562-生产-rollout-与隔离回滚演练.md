---
id: AC-562
title: 生产 rollout 与隔离回滚演练
status: draft
kind: criterion
goal: GOAL-070
criterion: npx tsx --tsconfig server/tsconfig.json --test
  server/modules/auth/tests/shared-instance-default-rollback.test.ts
expect: 读取 rollout 证据：多用户与 SHARED_INSTANCE=0 两段启动的 shared/login/health
  读数、auth.db 含 WAL/SHM 的备份、build SHA == HEAD；生产 rollout 证据由人提供，未提供不得 achieved。
origin: GOAL-070 退出条件 8；gap-shared-instance-default-flip-rollout（测试文件由该任务创建）。
---
