---
id: AC-519
title: Artifact strategy 的未安装与故障分离，root 缺失不静默
status: achieved
kind: criterion
goal: GOAL-064
criterion: npx tsx --test
  server/modules/providers/tests/provider-artifact-strategy-failure.test.ts
expect: 裸命令 exit 0：strategy 的 listScopes 抛错时被报告或传播，不得读成空数组；registry 未安装时仍返回进程默认
  root；session-synchronizer-coalescing.test.ts 保持绿。
origin: GOAL-064 只读复核：provider-artifact-strategy.ts:47-66 的
  listProviderArtifactWatchRoots 用 try 包住整个 listScopes 循环，任一 strategy 抛错都变成「无
  root」，DSH owner root 会静默消失。
activatedAt: 2026-12-15T06:03:40.555Z
statusLog:
  - at: 2026-12-15T06:03:40.555Z
    from: draft
    to: active
    actor: goal-driver
    reason: "triage: activate"
  - at: 2026-12-15T06:43:13.512Z
    from: active
    to: achieved
    actor: goal-driver
    reason: "I2: criterion pass"
fidelity:
  verdict: faithful
  reason: "fidelity judge: faithful"
  at: 2026-12-15T06:03:40.555Z
---
