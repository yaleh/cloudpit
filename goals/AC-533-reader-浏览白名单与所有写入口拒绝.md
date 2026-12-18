---
id: AC-533
title: Reader 浏览白名单与所有写入口拒绝
status: draft
kind: criterion
goal: GOAL-067
criterion: npx tsx --tsconfig server/tsconfig.json --test
  server/modules/auth/tests/shared-instance-reader.test.ts
expect: Reader 可浏览允许的项目/会话/历史
  transcript/实时输出/必要元数据；REST、WS、MCP、代理、文件、terminal、端口转发和隐式启动的所有写入口在服务端被拒绝且无副作用。
origin: 用户明确要求 Reader 仅浏览；MU-02..MU-08 的验收面。
---
