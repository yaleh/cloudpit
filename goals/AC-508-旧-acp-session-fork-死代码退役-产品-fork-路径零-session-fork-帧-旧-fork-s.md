---
id: AC-508
title: 旧 ACP session/fork 死代码退役：产品 fork 路径零 session/fork 帧，旧 fork service 移除或标
  experiment-only
status: achieved
kind: criterion
goal: GOAL-062
criterion: "bash -c
  'f=server/modules/providers/tests/agy-fork-retired-acp-session-fork.test.ts;
  test -f \"$f\" || { echo \"missing test: $f\" >&2; exit 1; }; exec npx tsx
  --tsconfig server/tsconfig.json --test \"$f\"'"
expect: 该测试在 target 树上断言：(i) 产品模块（从
  `server/modules/providers/provider.routes.ts` 与 provider registry 可达的源码）没有任何
  `import` 指向 `agy-edit-fork.service.ts`，且该文件被删除或在首段以 `@experiment-only`
  明确标注；(ii) 产品 fork 路径（`sessionsService.forkSessionById` → `AgyProvider.fork` →
  private-store branch 核）在注入的 fake ACP client 上录制到的 `session/fork` 帧数 =
  0，`session/new` 只用于 target provider id 分配；(iii) `AgyAcpClient.forkSession`
  被删除，或仅被标为 experiment-only 的模块引用；(iv) 旧 `session_edit_fork_sources`
  **读取**路径可保留用于旧会话兼容（不在本 AC 判红范围）；(v) `npm run
  typecheck`、`architecture-ratchet`、`server-import-cycle-budget`、`provider-runtime-contract`
  全绿。取假形态：把 `agy-edit-fork.service` 重新 import 进产品路径 ⇒ 红；让 fork 路径调用
  `AgyAcpClient.forkSession` ⇒ fake ACP 录到 1 帧 `session/fork` ⇒ 红；把 legacy
  `session_edit_fork_sources` 读取删掉（若纳入同一测试）⇒ 旧会话 fixture 红。
origin: 2026-12-14 用户 yale 采纳
  gap-goal-062-retire-old-acp-session-fork-dead-code-ac 的提案 (a)，授权创建 AC-508 覆盖
  GOAL-062 范围第 6 条末项「清理旧 ACP session/fork 死代码」；criterion/expect 与提案逐字一致。
activatedAt: 2026-12-14T15:46:57.553Z
statusLog:
  - at: 2026-12-14T16:05:35.164Z
    from: active
    to: achieved
    actor: goal-driver
    reason: "I2: criterion pass"
timeoutMs: 600000
branch: false
phase: pre-merge
---
