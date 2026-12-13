---
id: gap-discussion-lane-send-path-wiring
title: 讨论 lane 发送接线：讨论 app id 经 startOrResume 每轮过只读策略后 dispatch，发送成功且写工具被服务端拒绝
status: ready
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
goal_ac: AC-474
---
## Proposal

<!-- dedup-ref --> 相关但不同的既有任务是 gap-discussion-lane-human-acceptance-record（人工验收与交接，当前 needs-human）。本任务只交付发送路径接线与测试，不承担 AC-478 人工通过，也不代写验收记录。

现状（在 task/gap-discussion-lane-human-acceptance-record @ da20f5dc0 实读）：讨论页可以渲染 fork transcript，但 `chat.send` 在 `server/modules/websocket/services/dispatch/chat-control.service.ts` 的 `send()` 里先用 `sessionsDb.getSessionById(input.sessionId)` 解析目标；讨论的应用层 session id 不在 sessions 表，于是返回 `SESSION_NOT_FOUND`。`server/modules/discussions/discussion-lane.service.ts` 的 `startOrResume()` 与 `discussion-read-only-policy.ts` 的 `applyDiscussionReadOnlyPolicy()` 目前只有测试调用，讨论路由也没有 send 端点。结果是“服务端只读”只在单测里成立，真实讨论回合发不出去，AC6 的“真实工具调用被拒”也无从发生。

目标：把讨论 app id 作为 `chat.send` 的一等目标解析出来——解析 → 取 discussion 记录 → 校验调用方对来源会话的归属 → `startOrResume(discussionId)`（每次调用都重建 launch，因而每轮都过 `applyDiscussionReadOnlyPolicy`）→ 用 fork provider session 执行 → run/交付/历史按 app id 归属。保持 provider session id 与 app id 的边界，不把 fork 暴露成普通会话。

## Plan

1. 在 `chat-control.service.ts` 的 `send()` 解析 target 处增加讨论分支：`sessionsDb.getSessionById` 未命中时调用 `discussionLane.getDiscussionBySessionId(sessionId)`；命中则走讨论分支，未命中保持现有 `SESSION_NOT_FOUND`。
2. 讨论分支的授权：用来源会话 `sourceSessionId` 的 session 行调用既有 `accessEntry`；未授权返回 `FORBIDDEN`，不得因讨论记录存在而放宽。未知讨论 id 与未知 session 保持同一错误码。
3. 每轮调用 `startOrResume(record.discussionId)`，把返回的 `launch.providerSessionId`（fork）与 `launch.toolsSettings`（只读允许/拒绝表）交给 dispatch；不得缓存首次 launch 或复用调用方传入的 toolsSettings。
4. 让 run 注册、delivery 与 socket 订阅以讨论 app id 为键；provider 调用仍用 fork provider session id。若 `dispatchRun` 只接受 sessions 行，增加一个窄适配层，保持 app id 为唯一路由身份，不新增宽泛错误码。
5. 测试新增 `server/modules/discussions/tests/discussions-send-path.test.ts`（server 侧，`tsx --test`），覆盖：
   - 正臂：讨论 app id 的 send 被接受，`startOrResume` 每轮各调用一次，dispatch 收到只读策略后的 launch；
   - 拒绝臂：模型/执行器尝试 workspace-write 或执行型工具时，服务端返回稳定错误码，且临时目录前后内容摘要一致；
   - 负控：未知 id ⇒ `SESSION_NOT_FOUND`；非来源会话所有者 ⇒ `FORBIDDEN`；移除只读策略时拒绝臂必须红。
6. 如现有 WebSocket 测试夹具需要，补 `server/modules/websocket/tests/chat-discussion-send.test.ts`，但不得 mock 掉 `applyDiscussionReadOnlyPolicy` 或 `startOrResume` 的行为。

## AC

- [x] `chat.send` 对讨论 app id 返回已接受而非 `SESSION_NOT_FOUND`，且 dispatch 使用 `startOrResume` 返回的 launch；`npx tsx --tsconfig server/tsconfig.json --test server/modules/discussions/tests/discussions-send-path.test.ts` exit 0。
- [x] 同一讨论连续两轮都调用 `startOrResume`，且每轮 launch 都由记录重建并含 `applyDiscussionReadOnlyPolicy` 的允许/拒绝表（断言第二次不是复用第一次结果）。
- [x] 拒绝臂：执行器尝试 workspace-write 或执行型工具时被服务端以稳定错误码拒绝，且测试目录前后 SHA/字节一致；UI 禁用态或 mock 拒绝不计。
- [x] 负控：未知 id ⇒ `SESSION_NOT_FOUND`；非来源会话所有者 ⇒ `FORBIDDEN`；移除只读策略注入时拒绝臂测试必须红。
- [x] `npm run typecheck` exit 0；讨论 app id 与 fork provider id 的边界仍有测试覆盖，fork 不出现在普通会话列表。

## DoD

- 在真实应用树（不是仅组件 mock）里，从 fixture 主会话创建讨论后，讨论 composer 能完成一次真实发送并收到回复；同一讨论的第二轮仍走只读策略。
- 一次 workspace-write/执行型工具请求被服务端拒绝，工作区无变更；拒绝码与证据可重读。
- 路由身份仍是讨论 app id；fork provider id 不出现在普通会话列表或导航目标里。
- 新测试文件被 scoped gate 选中，`npm run typecheck` 绿，任务自身 Touches 包含测试与任务文件。

## Evidence

- AC1/AC2：`npx tsx --tsconfig server/tsconfig.json --test server/modules/discussions/tests/discussions-send-path.test.ts` → tests 3 / pass 3 / fail 0。正臂读数为 `accepted=true`，dispatch 的 `options.sessionId` 是 fork provider id、`permissionMode='default'`、`discussionReadOnly=true`，`toolsSettings.allowedTools=['Read','Glob','Grep']`；`chatRunRegistry.getRun(appId)` 存在而 `getRun(forkId)` 为 undefined；`sessionsDb.getAllSessions()` 不含 fork id。第二轮 `startOrResumeCalls=2`，两轮 `toolsSettings` 深度相等但对象不同（不是复用第一次结果）。
- AC3：受控执行器在真实 dispatch 注入的 `discussionToolGate` 上请求 `Write/Edit/Bash/task_write`，全部得到 `{behavior:'deny', code:'DISCUSSION_TOOL_DENIED'}`，`Read/Glob/Grep` allow；`executed=[]`，fixture 工作区摘要前后同为 `e3b0c442…b855`（空目录 SHA256）。
- AC4：未知 id → `SESSION_NOT_FOUND`；注入的访问项对非来源会话所有者返回 false 时 → `FORBIDDEN` 且 `startOrResume` 增量 0、无 run 注册。负控实测：临时移除 `toolsSettings/discussionReadOnly/discussionToolGate` 注入后，同一测试文件 3 例中 2 例转红（`policy injection removed -> executed=["Write","Edit","Bash","mcp__plugin_quay_quay__task_write"]`，摘要由空目录变为 `c97ce940…`）；恢复注入后 3/3 绿。另有 ws 传输层判据 `server/modules/websocket/tests/chat-discussion-send.test.ts` → tests 1 / pass 1，`chat.send` 帧未被回 `protocol_error`，帧内 sessionId 恒为 app id。
- 相关既有判据复跑：`discussions-routes` / `discussions-readonly-anchor` / `chat-control-send` / `chat-control-wiring` / `chat-control-access` 共 28 例全绿；`architecture-ratchet` 9/9、`server-import-cycle-budget` 16/16、`cloudpit-goal-exit-gate` 3/3、`quay-test-script` AC7 覆盖 553/613 全绿。
- AC5：`npm run typecheck`（三份 tsconfig）exit 0；`oxlint` 对本轮改动文件无 error（仅既有 importx warning）。

## ADR-007 暗轴记录

该轴仍暗,理由:本轮只在既有 `services/dispatch/` 目录内新增一个发送适配文件，并复用既有 `shared/ports/discussion-session.port.ts` 缝，未新增/拆分包或目录；新增行以 chat-control 与 chat-run-dispatch 的注释等量删行抵消（lineBudget total 未上升），L_D/L_G 无新读数。

## Touches

- server/modules/websocket/services/dispatch/chat-control.service.ts
- server/modules/websocket/services/dispatch/chat-run-dispatch.service.ts
- server/modules/websocket/services/dispatch/chat-discussion-send.service.ts (new)
- server/modules/websocket/services/dispatch/chat-websocket.service.ts
- server/modules/discussions/discussion-lane.service.ts
- server/modules/discussions/discussion.routes.ts
- server/modules/discussions/index.ts
- server/modules/discussions/tests/discussions-send-path.test.ts (new)
- server/modules/websocket/tests/chat-discussion-send.test.ts (new)
- server/modules/websocket/index.ts
- server/shared/ports/discussion-session.port.ts
- server/http-routes-wiring.ts
- scripts/suite-duration-baseline.tsv
- tasks/gap-discussion-lane-send-path-wiring.md
