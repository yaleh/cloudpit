---
id: codebuddy-provider-m3-permission-bridge
title: codebuddy provider M3：ACP 三选项权限请求接审批与无人值守拒绝
status: ready
labels:
  - feature
parent: null
children: []
extra:
  schema: execution
depends_on:
  - codebuddy-provider-m2-resident-acp
goal_ac: AC-490
---
## Proposal
本任务把 codebuddy 的 `session/request_permission` 接到本仓库既有的审批服务上，并保证无人值守时不挂起。真实形态在 proposal §2.5 有实测：请求带三个选项（allow、allow_always、reject），不是二选一；allow 与 reject 都跑通过；`allow_always` 与 `kind:"accept"` 是否真把该工具加入会话级白名单**未测**，本条必须留在 not-evaluated，不能凭「有三个选项」推定。

两个容易写错的边界。其一，reject 之后下一轮是 `cancelled` 加 `outcome:"CANCELLED"`，但正文完整——UI 必须把「用户拒绝了这个工具」和「用户取消了整轮」区分开，否则两个完全不同的用户动作在界面上读成同一件事。其二，图片轮会先发一个叫 ViewImage 的权限请求（proposal §2.1），如果产品选择自动 allow 读图，那是在权限层开了一个缺口，必须显式写进策略并留下可审计记录，不能藏在适配器的默认分支里。

工具执行位置也要钉住：默认臂是 `clientCapabilities:{}`，agent 自己执行工具、结果落 `tool_call_update.rawOutput`；`terminal/*` 与 `fs/*` 是可选委托，本方案**刻意不声明**，让 agent 自己跑（proposal §2.6 由 cap2.json 实测纠正了「必须实现 fs/terminal」的旧假设）。

## Plan
1. `codebuddy-permission-bridge.ts` 把三选项映射到既有审批服务的决议类型，保留原始 optionId 以便回送时逐字一致。
2. 无人值守路径：无浏览器连接且无用户轮时，按 fail closed 自动 reject 并结束该轮，带明确原因写进事件，不轮询等待。
3. 结果归一：allow 继续该轮；reject 结束该轮并把 cancelled 与 outcome:CANCELLED 同时带出正文；不允许把 reject 渲染成「用户取消了对话」。
4. ViewImage 策略：显式配置项，默认跟随全局权限模式；开启自动 allow 时在审批事件里记一条可审计记录。
5. 守住不声明 terminal/fs：适配器在 initialize 的 clientCapabilities 里保持空对象，并在测试里断言这一点。

## AC
- [ ] `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/codebuddy-permission-bridge.test.ts` exit 0。
- [ ] 三选项逐一被识别：回送 optionId 与请求里给出的 id 逐字一致，写死 allow 或 reject 一个字面量会让测试红。
- [ ] allow 之后该工具真的执行（fake 里工具写一个 marker 文件，断言文件存在）；只断言「收到 allow」不算。
- [ ] reject 之后该轮结束且 UI 读数里被拒与被取消是两种不同状态；断言正文仍完整渲染，不能被清空。
- [ ] 无人值守：无浏览器、无用户轮时，请求在 5 s 内得到 reject 决策，该轮结束，进程仍存活；挂起即红（用超时断言而不是靠人工观察）。
- [ ] `initialize` 发出的 clientCapabilities 为空对象，且测试断言没有 terminal 或 fs 方法被声明。
- [ ] ViewImage 自动 allow 开启时，审批事件里存在一条对应记录；关闭时不产生该记录。
- [ ] `npm run typecheck` exit 0。

## DoD
真实 codebuddy 跑一轮带 Bash 工具时，用户在界面上点 allow 工具真执行、点 reject 该轮结束且界面明说「工具被拒绝」而不是「会话被取消」；用户关掉浏览器或无人值守时，请求自动拒绝且代理不会卡在等审批上。图片轮能跑通且审批记录能解释那次 ViewImage 是谁放行的。仅「权限请求能被收到」不算达成。

## Touches
- tasks/codebuddy-provider-m3-permission-bridge.md
- server/modules/providers/list/codebuddy/acp/codebuddy-permission-bridge.ts (new)
- server/modules/providers/list/codebuddy/host/codebuddy-host-driver.ts
- server/modules/providers/list/codebuddy/acp/codebuddy-acp-normalize.ts
- server/modules/providers/tests/codebuddy-permission-bridge.test.ts (new)
