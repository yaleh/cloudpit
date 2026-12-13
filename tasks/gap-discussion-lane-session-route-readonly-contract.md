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

- [ ] 讨论创建、启动/恢复和首屏读取测试使用彼此不同的 application discussion id 与 provider fork session id；首次以应用 id 导航后，解析到同一条讨论记录并启动/恢复正确 provider fork，消息和事件在应用 id 下可读取，两个 id 不被合并或互换。
- [ ] 新增并运行 scripts/ui-scenarios/discussion-lane-session-route.json：从 fixture assistant 回复开始真实创建讨论，首次导航即保持应用 id URL 并显示 fork transcript；报告中无讨论会话 404、空白聊天面板或额外讨论记录，记录数量恰为一。
- [ ] 讨论页显示“工作区只读”状态，composer 保持可输入和发送；Edit and resend 在讨论消息上不可用。主线页面仍保持原有可编辑行为。
- [ ] 使用受控 provider/runtime 的集成判据发送一条会触发写入/执行工具请求的讨论消息：用户消息可进入讨论，但服务端以只读策略拒绝该工具请求，实际写入/执行端口调用次数为零；获准只读工具仍可运行。该判据不得依赖真实外部 provider 服务。
- [ ] 独立断言侧栏 Discussions 的只读标记仍由只读元数据产生，Open/Return 往返不改变权限；另独立断言讨论页面只读标记、编辑控件和服务端工具拒绝，不能把侧栏标记当作页面只读验收。
- [ ] 定向前后端测试、npm run typecheck 和 npm run lint 均退出码 0；新增 UI 场景运行器输出 exit 0 的 JSON 报告，包含通过检查点与截图路径。

## DoD

- 一个真实创建的讨论对象通过应用 discussionSessionId 完成首次导航、启动/恢复和 transcript 读取；页面 URL 稳定使用应用 id，即使 provider fork session id 不同也无需先访问无效 session 或等待列表刷新。
- 工作区只读契约在可见 UI 和服务端运行时两侧成立：用户能继续提问，页面不会提供编辑/重发既有消息的操作，服务端在任何写入/执行发生前拒绝相关工具；侧栏标记与页面行为有各自独立判据。
- Definition of Done 包含 MCP 浏览器在真实运行页面实际走完创建、首屏加载、继续提问、编辑/重发入口检查及侧栏往返，并把截图保存在 tmp/；同时运行新增的 scripts/ui-scenario.mjs 场景，附 JSON 报告和检查点截图。场景运行器报告负责业务检查点，MCP 浏览器负责交互探索与视觉核验。
- 任务交付包含一个经上述机制实际创建并打开的讨论对象及可追溯测试/浏览器证据；不得创建或预填 docs/evidence/discussion-lane-human-acceptance.json 中的 approved:true，人工产品裁定仍由用户本人作出。

## Touches

- server/index.ts
- server/modules/discussions/discussion-lane.service.ts
- server/modules/discussions/discussion.routes.ts
- server/modules/discussions/tests/discussions-routes.test.ts
- server/modules/discussions/tests/discussions-readonly-anchor.test.ts
- server/modules/providers/provider.routes.ts
- src/modules/discussions/DiscussionLaneHost.tsx
- src/modules/chat-session/hooks/useChatMessages.ts
- src/modules/chat/ChatInterface.tsx
- src/modules/chat/transcript/MessageComponent.tsx
- src/modules/chat-composer/composer/ChatComposer.tsx
- src/modules/discussions/tests/discussionLaneWiring.test.tsx
- scripts/ui-scenarios/discussion-lane-session-route.json
- tasks/gap-discussion-lane-session-route-readonly-contract.md