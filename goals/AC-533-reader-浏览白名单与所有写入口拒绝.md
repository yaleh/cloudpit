---
id: AC-533
title: Reader 浏览白名单与所有写入口拒绝
status: achieved
kind: criterion
goal: GOAL-067
criterion: npx tsx --tsconfig server/tsconfig.json --test
  server/modules/auth/tests/shared-instance-reader.test.ts
expect: Reader 可浏览允许的项目/会话/历史
  transcript/实时输出/必要元数据；REST、WS、MCP、代理、文件、terminal、端口转发和隐式启动的所有写入口在服务端被拒绝且无副作用。
origin: 用户明确要求 Reader 仅浏览；MU-02..MU-08 的验收面。
activatedAt: 2026-12-18T00:05:38.366Z
statusLog:
  - at: 2026-12-18T00:05:38.366Z
    from: draft
    to: active
    actor: goal-cli
    reason: ""
  - at: 2026-12-18T13:37:21.824Z
    from: active
    to: achieved
    actor: goal-driver
    reason: "I2: criterion pass"
fidelity:
  verdict: not-evaluated
  reason: no judge configured
  at: 2026-12-18T00:05:38.366Z
---
