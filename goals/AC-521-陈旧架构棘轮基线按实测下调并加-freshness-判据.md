---
id: AC-521
title: 陈旧架构棘轮基线按实测下调并加 freshness 判据
status: achieved
kind: criterion
goal: GOAL-064
criterion: npx tsx --test server/shared/tests/architecture-ratchet-pin-freshness.test.ts
expect: 裸命令 exit 0：目标条目的 pin 等于实测（或落在声明的容差内），合成 +1
  会红；architecture-ratchet.test.ts 保持绿；lineBudget 与 providerNameBranches
  的下调在同一提交内。
origin: GOAL-064 只读复核（2026-12-15）：五个目标共享编排文件的 providerNameBranches 实测
  13→2，lineBudget total=314710 而 pinned=314842，session-host-manager.service.ts
  1747 而 pinned=1750；基线高于实测会留下回归余量。
activatedAt: 2026-12-15T06:06:00.556Z
statusLog:
  - at: 2026-12-15T06:06:00.556Z
    from: draft
    to: active
    actor: goal-driver
    reason: "triage: activate"
  - at: 2026-12-15T11:07:49.048Z
    from: active
    to: achieved
    actor: goal-driver
    reason: "I2: criterion pass"
fidelity:
  verdict: faithful
  reason: "fidelity judge: faithful"
  at: 2026-12-15T06:06:00.556Z
---
