---
id: AC-518
title: Owner scope 以判别联合表达且未知 provider fail-closed
status: achieved
kind: criterion
goal: GOAL-064
criterion: npx tsx --test
  server/modules/providers/tests/provider-owner-scope-contract.test.ts
expect: 裸命令 exit 0：process scope 不能传给要求 owner scope 的入口（编译期 + 运行时拒绝）；未知 provider
  不得静默落成 none；DB 层取布尔而 SQL 文本保持显式；DSH owner 隔离负控仍绿。
origin: "GOAL-064 只读复核：session-artifact-strategy.ts:18 的
  ProviderSessionArtifactScope 用可选 ownerUserId，注释却说两种 scope
  永不可互换；synchronizeArtifactFile(ownerUserId: number | undefined, ...)
  把「拒绝」与「process 级」合并；session-binding.db.ts:63/79/116 与
  sessions.db.ts:567/869/1216 按 provider === 'dsh' 选 SQL。"
activatedAt: 2026-12-15T06:02:58.443Z
statusLog:
  - at: 2026-12-15T06:02:58.443Z
    from: draft
    to: active
    actor: goal-driver
    reason: "triage: activate"
  - at: 2026-12-15T10:56:18.173Z
    from: active
    to: achieved
    actor: goal-driver
    reason: "I2: criterion pass"
fidelity:
  verdict: faithful
  reason: "fidelity judge: faithful"
  at: 2026-12-15T06:02:58.442Z
---
