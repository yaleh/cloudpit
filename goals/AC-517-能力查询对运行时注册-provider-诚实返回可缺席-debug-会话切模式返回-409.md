---
id: AC-517
title: 能力查询对运行时注册 provider 诚实返回可缺席，debug 会话切模式返回 409
status: achieved
kind: criterion
goal: GOAL-064
criterion: npx tsx --test
  server/modules/providers/tests/provider-capability-lookup-soundness.test.ts
expect: 裸命令 exit 0：未注册的运行时 provider 读取为 undefined（或显式抛出带码错误），不得伪造全量行；debug 会话调用
  switchSessionLifecycleMode 得到 LIFECYCLE_MODE_NOT_SUPPORTED（409）而非
  TypeError；已注册 provider 仍读到自身行；typecheck 无剩余不健全解引用。
origin: GOAL-064 只读复核：provider-capabilities.service.ts:597 的
  getProviderCapabilities 声明为全量返回 PROVIDER_CAPABILITIES[provider]，而
  debug（debug-agent.gate.ts:30）不在 LLMProvider 并集内；sessions.service.ts:1526 直接解引用
  .lifecycleModes，运行时会抛 TypeError。
activatedAt: 2026-12-15T06:00:23.165Z
statusLog:
  - at: 2026-12-15T06:00:23.166Z
    from: draft
    to: active
    actor: goal-driver
    reason: "triage: activate"
  - at: 2026-12-15T07:27:22.029Z
    from: active
    to: achieved
    actor: goal-driver
    reason: "I2: criterion pass"
fidelity:
  verdict: faithful
  reason: "fidelity judge: faithful"
  at: 2026-12-15T06:00:23.165Z
---
