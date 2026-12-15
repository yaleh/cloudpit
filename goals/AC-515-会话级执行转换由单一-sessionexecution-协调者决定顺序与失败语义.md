---
id: AC-515
title: 会话级执行转换由单一 SessionExecution 协调者决定顺序与失败语义
status: draft
kind: criterion
goal: GOAL-064
criterion: npx tsx --test
  server/modules/providers/tests/session-execution-coordinator.test.ts
expect: 裸命令 exit 0：start / interrupt / changeMode / dispose
  四类转换共享同一顺序与失败语义；idle、active per-run、resident host、host-close-failure
  四臂均有断言；mode change 失败不得写 row；Run 与 ProcessHost 仍是各自 owner，没有状态复制。
origin: GOAL-064 只读复核：session-disposal.coordinator.ts 已统一 dispose，但
  start（provider-runtime.service.ts run +
  sessionHostManager.trackPerRunTurn）、interrupt（chat-control.service.ts
  abort）、changeMode（sessions.service.ts
  switchSessionLifecycleMode）仍各自实现顺序与失败语义，违反 07 invariant 3。
---
