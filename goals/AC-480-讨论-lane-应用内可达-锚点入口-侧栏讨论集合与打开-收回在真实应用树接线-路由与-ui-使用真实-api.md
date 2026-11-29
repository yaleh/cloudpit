---
id: AC-480
title: 讨论 lane 应用内可达：锚点入口、侧栏讨论集合与打开/收回在真实应用树接线，路由与 UI 使用真实 API
status: achieved
kind: criterion
goal: GOAL-057
criterion: "node -e 'const
  {execFileSync}=require(\"child_process\");try{execFileSync(\"npx\",[\"vitest\
  \",\"run\",\"src/modules/discussions/tests/discussionLaneWiring.test.tsx\"],{\
  stdio:\"inherit\"});execFileSync(\"npx\",[\"tsx\",\"--tsconfig\",\"server/tsc\
  onfig.json\",\"--test\",\"server/modules/discussions/tests/discussions-routes\
  .test.ts\"],{stdio:\"inherit\"})}catch(e){console.error(\"discussion lane app
  wiring or routes test failed or missing:
  src/modules/discussions/tests/discussionLaneWiring.test.tsx /
  server/modules/discussions/tests/discussions-routes.test.ts\");process.exit(1\
  )}'"
expect: 在 goal/GOAL-057 的判据 worktree 运行两组测试，均 exit 0：(a)
  `src/modules/discussions/tests/discussionLaneWiring.test.tsx`
  渲染真实应用接线（WorkspaceMain 挂载的 DiscussionLaneHost + 真实 MessageComponent 的锚点入口 + 真实
  SidebarContent 的讨论集合），断言入口按钮出现在 assistant 尾部、侧栏讨论集合默认收纳、打开/收回调用真实 API
  而非仅前端过滤；(b) `server/modules/discussions/tests/discussions-routes.test.ts` 对真实
  Express
  路由断言创建/列出/结束/继续/打开/收回的请求与响应，且只读属性不被打开/收回改变。红先行：两个测试文件尚不存在，当前必红。取假形态：只在组件内部
  mock、不挂到真实应用树，或路由返回前端过滤结果，均使测试红。
origin: 人 yale 2026-11-29：要求除最终人工 AC 外无阻碍；AC-474/475/476/477 四个分片都尚未接线到真实应用（无
  HTTP 路由、无挂载），人工验收会因功能不可达而必然失败。补一条应用内可达性 AC 与集成任务，先于人工验收闭合。
activatedAt: 2026-11-29T15:44:44.752Z
statusLog:
  - at: 2026-11-29T17:23:56.733Z
    from: active
    to: achieved
    actor: goal-driver
    reason: "I2: criterion pass"
---
