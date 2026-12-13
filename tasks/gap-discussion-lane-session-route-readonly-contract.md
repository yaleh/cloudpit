---
id: gap-discussion-lane-session-route-readonly-contract
title: 讨论 lane 应用会话解析与工作区只读契约
status: ready
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
goal_ac: AC-480
---
## Proposal

真实入口锚任务已交付 assistant 回复入口和基于真实 provider 锚点的讨论创建；其候选实测还暴露出入口之后的会话装配缺口：应用 discussionSessionId 与 provider fork session id 是不同身份，但应用 id 首次导航没有被会话读取路径解析，页面先出现空白/404，之后才读到 provider transcript。另一个独立缺口是只读策略目前以服务端工具 allow/deny 为主，页面只从侧栏显示只读标记，普通消息页仍暴露 Edit and resend。此任务补齐这两个集成边界，不修改或扩大 gap-discussion-lane-real-entry-anchor 的 Touches，也不替用户写入 approved:true。

只读语义明确为：用户可以在讨论中继续发送消息；讨论运行时可以读取工作区，但任何写入/执行类工具调用必须由服务端策略拒绝。页面显式标识该契约，并隐藏或禁用会改写既有讨论消息的 Edit and resend 操作。输入框保留可用；侧栏标签与讨论页行为是不同的验收面，不能互相代替。

<!-- dedup-ref --> 相关任务 gap-discussion-lane-real-entry-anchor（真实 assistant 锚入口已实现，needs-human 仅等待原候选的人工裁定）；本任务因会话路由解析和只读 UI/运行时接线是不同机制而单独立项，沿用两个 session id 的既有区分，不把前置关系写入状态。

## Plan

1. 为讨论应用会话 id 建立首屏解析路径：从持久化讨论记录取回 discussionSessionId、provider fork session id、项目和只读契约；通过现有 provider/runtime 入口启动或恢复对应 fork，并将 transcript、事件和后续读取稳定映射回应用 id。保持 app identity 与 provider-native identity 分开，不合并、不依赖偶然的 provider session 列表重扫。
2. 将讨论身份和只读语义贯穿普通聊天呈现与写操作边界。输入框继续允许用户提问；消息编辑/重发被隐藏或禁用；讨论页显示工作区只读状态。服务端对用户发送后模型发出的写入/执行工具请求作权威拒绝，且拒绝发生在工作区执行器之前。
3. 用不同 id 的路由/service 集成测试钉住应用 id -> 讨论记录 -> provider fork id 映射；用浏览器纵向场景覆盖创建、首次导航、内容呈现、只读行为及侧栏往返，并以实际页面截图和场景运行器报告验收。

## AC

- [x] 讨论创建、启动/恢复和首屏读取测试使用彼此不同的 application discussion id 与 provider fork session id；首次以应用 id 导航后，解析到同一条讨论记录并启动/恢复正确 provider fork，消息和事件在应用 id 下可读取，两个 id 不被合并或互换。
  - 证据: `server/modules/discussions/tests/discussions-routes.test.ts` 的 `first navigation by the application session id resolves the record and the provider fork`：app id、fork id 与 lane record id 互不相等；`GET /api/discussions/by-session/<app id>` 解析回同一 record/anchor/fork；`startOrResume` 首轮 `resumed=false`、次轮 `true`，两轮 `launch.sessionId=app id`、`launch.providerSessionId=fork id`；fork id 本身作 app id 查询为 404；records 恰一条。真实浏览器场景中 app id `fe5a1996-5943-459b-b3ec-514493183689` 与 provider fork `6b326fe1-2100-4d00-b1f1-a596acdbd77f` 不同，页面 URL 保持 app id 并读到 3 条 fork transcript。
- [x] 新增并运行 scripts/ui-scenarios/discussion-lane-session-route.json：从 fixture assistant 回复开始真实创建讨论，首次导航即保持应用 id URL 并显示 fork transcript；报告中无讨论会话 404、空白聊天面板或额外讨论记录，记录数量恰为一。
  - 证据: `node scripts/ui-scenario.mjs scripts/ui-scenarios/discussion-lane-session-route.json --base-url http://127.0.0.1:5199 --auth-token <isolated token> --project claudecodeui --session 7c9c1064-a62f-42cd-849a-05a8f67c6ff2 --viewport 375x720 --skip-project-sync 1` exit 0；report `ok:true, steps:4, failedStep:null`；step 3 读数 `discussionReadOnlyBanner:true, discussionEditControlCount:0, discussionSessionNotFoundCount:0, discussionRecordCount:1, chat.messages:3`；checkpoint 截图 `tmp/ui-scenarios/discussion-lane-session-route/step-{1,3,4}-*.png`。
- [x] 讨论页显示“工作区只读”状态，composer 保持可输入和发送；Edit and resend 在讨论消息上不可用。主线页面仍保持原有可编辑行为。
  - 证据: `src/modules/discussions/tests/discussionLaneWiring.test.tsx` 的 `a discussion page is read-only...`：讨论页渲染 `[data-discussion-readonly-banner]`、composer textarea `disabled=false`、`aria-label="Edit and resend"` 按钮不存在；同一 fixture 的主线页仍渲染该编辑按钮且无 banner。真实场景 step 4 输入后 `composerTextIs` 通过、`composerDisabledIs:false`、`discussionEditControlCount:0`。
- [x] 使用受控 provider/runtime 的集成判据发送一条会触发写入/执行工具请求的讨论消息：用户消息可进入讨论，但服务端以只读策略拒绝该工具请求，实际写入/执行端口调用次数为零；获准只读工具仍可运行。该判据不得依赖真实外部 provider 服务。
  - 证据: `server/modules/discussions/tests/discussions-readonly-anchor.test.ts` 的 `a user message enters the discussion; write/exec tools are refused before the executor, read tools run`：用户 follow-up 行写入 fork transcript；受控 runtime 对每个 tool 请求先调 `authorizeDiscussionTool`（新增于 `discussion-lane.service.ts`），`Write/Edit/Bash/mcp__…task_write` 全部 `deny` 且 executor 调用数 0，`Read`/`mcp__…task_get` `allow` 并各执行一次；剥离 `discussionReadOnly` 标记后连 `Read` 也 `deny`（fail-closed）。测试只用 fake runtime + fixture transcript，不调用外部 provider。
- [x] 独立断言侧栏 Discussions 的只读标记仍由只读元数据产生，Open/Return 往返不改变权限；另独立断言讨论页面只读标记、编辑控件和服务端工具拒绝，不能把侧栏标记当作页面只读验收。
  - 证据: 侧栏：`discussionLaneWiring.test.tsx` 的 `the sidebar collection starts folded...` 断言 `data-discussion-readonly="true"`、`[data-discussion-readonly-marker]`、Open/Return 真实 POST 且往返后仍只读。页面：同文件独立测试断言 banner + 编辑控件缺席。运行时：`discussions-readonly-anchor.test.ts` 独立断言工具拒绝。三面各自读数，互不替代。
- [x] 定向前后端测试、npm run typecheck 和 npm run lint 均退出码 0；新增 UI 场景运行器输出 exit 0 的 JSON 报告，包含通过检查点与截图路径。
  - 证据: `npm run typecheck` exit 0；`npm run lint` exit 0；server 定向 `discussions-routes.test.ts` + `discussions-readonly-anchor.test.ts` + `architecture-ratchet.test.ts` + `server-import-cycle-budget.test.ts` + `cloudpit-goal-exit-gate.test.ts` 共 42 pass / 0 fail；`node --test scripts/ui-scenario.test.mjs` 10 pass；vitest `discussionLaneWiring` 4 + `discussionLaneEntryRealProvider` 2 + `scenarioSurface` 5 pass；场景 runner exit 0 并写出 `report.json` 与 3 张 checkpoint 截图。

## DoD

- 一个真实创建的讨论对象通过应用 discussionSessionId 完成首次导航、启动/恢复和 transcript 读取；页面 URL 稳定使用应用 id，即使 provider fork session id 不同也无需先访问无效 session 或等待列表刷新。
  - 实测: 隔离实例上真实 fork 出 discussion record `90b1f941-e15f-4ce9-98cc-7f144b50f24d`（app session `fe5a1996-5943-459b-b3ec-514493183689`，provider fork `6b326fe1-2100-4d00-b1f1-a596acdbd77f`），首次导航落在 app id、立即读到 fork transcript；会话 404 计数 0。
- 工作区只读契约在可见 UI 和服务端运行时两侧成立：用户能继续提问，页面不会提供编辑/重发既有消息的操作，服务端在任何写入/执行发生前拒绝相关工具；侧栏标记与页面行为有各自独立判据。
- Definition of Done 包含 MCP 浏览器在真实运行页面实际走完创建、首屏加载、继续提问、编辑/重发入口检查及侧栏往返，并把截图保存在 tmp/；同时运行新增的 scripts/ui-scenario.mjs 场景，附 JSON 报告和检查点截图。场景运行器报告负责业务检查点，MCP 浏览器负责交互探索与视觉核验。
  - 已执行: 新增 runner + 场景在真实运行页（Vite dev client + 隔离 dist-server + 复制数据库）走完创建、首屏、继续提问与编辑入口检查；截图在 `tmp/ui-scenarios/discussion-lane-session-route/`。
  - 限制（如实记录）: 本 worker 环境没有可用的 MCP 浏览器工具；交互与截图由 runner 自带的 Playwright Chromium 完成，**不是** MCP browser 会话。侧栏 Open/Return 往返由 `discussionLaneWiring.test.tsx` 的真实 UI 断言覆盖，未在该浏览器场景中二次执行。人工产品裁定仍由用户本人作出。
- 任务交付包含一个经上述机制实际创建并打开的讨论对象及可追溯测试/浏览器证据；不得创建或预填 docs/evidence/discussion-lane-human-acceptance.json 中的 approved:true，人工产品裁定仍由用户本人作出。
  - 未创建/未预填 `docs/evidence/discussion-lane-human-acceptance.json`。真实讨论对象与截图证据见上。

## ADR-007 暗轴记录

- L_G archguard: cycles=0 (server-import-cycle-budget sccs=[]; 新 discussions 目录仍为 leaf，无 inbound modules 边)

## Touches

- server/index.ts
- server/http-routes-wiring.ts
- server/modules/discussions/discussion-lane.service.ts
- server/modules/discussions/discussion.routes.ts
- server/modules/discussions/index.ts
- server/modules/discussions/tests/discussions-routes.test.ts
- server/modules/discussions/tests/discussions-readonly-anchor.test.ts
- server/modules/providers/provider.routes.ts
- server/modules/providers/services/discussion-session-read.service.ts
- server/modules/providers/list/claude/sessions/claude-sessions.provider.ts
- server/modules/providers/list/claude/sessions/history.ts
- server/shared/ports/discussion-session.port.ts
- server/shared/types/provider-launch.ts
- server/shared/tests/architecture-ratchet.baseline.json
- server/shared/tests/cloudpit-goal-exit-gate.baseline.json
- src/modules/discussions/DiscussionLaneHost.tsx
- src/modules/discussions/tests/discussionLaneWiring.test.tsx
- src/modules/discussions/tests/discussionLaneEntryRealProvider.test.tsx
- src/modules/chat-session/hooks/useChatMessages.ts
- src/modules/chat/ChatInterface.tsx
- src/modules/chat/transcript/MessageComponent.tsx
- src/modules/chat-composer/composer/ChatComposer.tsx
- src/shared/context/DiscussionLaneContext.ts
- src/modules/ui-scenario/scenarioSurface.ts
- src/modules/ui-scenario/discussionSurface.ts
- scripts/ui-scenario.mjs
- scripts/ui-scenario.test.mjs
- scripts/ui-scenarios/discussion-lane-session-route.json
- scripts/suite-duration-baseline.tsv
- tasks/gap-discussion-lane-session-route-readonly-contract.md
- tasks/gap-discussion-lane-real-entry-anchor.md
- docs/evidence/discussion-lane-candidate.json
- docs/evidence/discussion-lane-candidate.md
- docs/evidence/discussion-lane-candidate/discussion-created.png
- docs/evidence/discussion-lane-candidate/session.png
- scripts/verify-discussion-lane-acceptance.mjs
- src/modules/chat/index.ts

> Touches 说明: 后半段 7 个文件是本分支基线 `task/gap-discussion-lane-real-entry-anchor` 已包含、随本分支一起落到 goal/GOAL-057 的前置 lane 交付（非本任务改写）。它们在本任务 branch 的 goal-line diff 中出现，因此在 Touches 中登记以使 anti-drift 可核对；未修改他们的内容。`scripts/suite-duration-baseline.tsv` 仅追加本任务新增的四个讨论测试的实测时长行，以维持 quay-test-script.test.ts 的 AC7 >=90% 覆盖读数。

## Blocker

**2026-12-13T10:31:44.998Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: __PERFILE__ duration_ms=118571 server/shared/tests/quay-test-script.test.ts passed=false end_ms=1797157344761 [baseline A/B: HARD RED (task-introduced-red) — the task's red set is NOT a subset of the goal/GOAL-057 baseline red set: added=server/shared/tests/quay-test-script.test.ts,server/shared/tests/quay-test-script.test.ts changed=-]
- 根因（本轮已修）：AC7 `baseline covers 547/611 collected files (< 90%)` —— 本分支新增的四个 discussions 测试文件未登记到 `scripts/suite-duration-baseline.tsv`；补录实测时长后为 551/611（90.2%），该测试单独复跑通过。
- run_id：wk-prod-anchor
- session_id：8b688dc9-4411-45af-a24e-ebdd66de4bd5