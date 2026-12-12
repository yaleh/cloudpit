---
id: AC-494
title: DSH provider 注册与只读面
status: achieved
kind: criterion
goal: GOAL-060
criterion: npx tsx --tsconfig server/tsconfig.json --test
  server/modules/providers/tests/dsh-read-facets.test.ts
expect: dsh provider 注册、auth、models、MCP、skills、sessions 与 synchronizer 均可在隔离
  HOME 下复跑；每用户 DSH_HOME 与凭据不交叉；模型目录使用静态兜底加 live configOptions 缓存且不提供
  custom-model 写路径；历史只读 compression:none 的 vN.jsonl，遇到 .jsonl.zstd 显式
  unsupported；MCP 只允许 user scope 的 stdio/http；无 resident runtime 时 fail closed。
origin: 2026-12-10 本会话基于 DSH ACP、session-persistence-jsonl、settings 文档与 Cloudpit
  coding-agent integration guide 的只读核对；证据将写入
  docs/proposals/dsh-provider-integration.md。
activatedAt: 2026-12-10T08:35:15.074Z
statusLog:
  - at: 2026-12-10T08:35:15.074Z
    from: draft
    to: active
    actor: goal-cli
    reason: ""
  - at: 2026-12-10T10:58:09.589Z
    from: active
    to: achieved
    actor: goal-driver
    reason: "I2: criterion pass"
fidelity:
  verdict: not-evaluated
  reason: no judge configured
  at: 2026-12-10T08:35:15.074Z
---
