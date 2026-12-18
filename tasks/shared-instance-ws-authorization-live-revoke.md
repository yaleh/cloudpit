---
id: shared-instance-ws-authorization-live-revoke
title: MU-05 WebSocket 授权与即时撤权：每条消息按语义判定，Reader 只读，旧连接在撤权后失效
status: todo
labels:
  - shared-instance
  - security
parent: null
children: []
extra:
  milestone: MU-05
depends_on:
  - shared-instance-principal-capability-contract
  - shared-instance-local-accounts-auth-revoke
goal_ac: AC-535
---
## Proposal

WebSocket 是消息、实时输出、terminal 输入、聊天运行控制的主通道。现状在 upgrade 阶段只验证 token（`server/modules/websocket/services/transport/websocket-auth.service.ts`），连接建立后每条消息不再检查角色；`shell-websocket.service.ts` 直接把 PTY 输入写出，`chat-websocket.service.ts` 直接触发运行。Reader 即使不能点 UI 按钮，仍可手工发一条 WS 消息执行写操作。

本任务把 MU-02 的 Gate 接到 WS 的“每条消息分派前”：所有 message type 按语义分类，Reader 仅保留浏览/订阅/实时输出所需类型；写类型在 handler 之前拒绝。同时实现即时撤权：Owner 禁用/吊销/降权后，活跃连接在下一次消息或服务端推送的撤权事件时被关闭/拒绝。代理 WS 由 MU-06 处理，本任务不碰。

## Plan

1. `ws-capability-table.ts`：message type → capability 的唯一表；覆盖 chat 发送/编辑/中断、shell 输入/尺寸/重启、file 操作、git 操作、UI 导航、订阅/心跳、运行控制等；未登记 type 返回未分类。
2. `ws-authorization.service.ts`：连接建立时解析 Principal（共享 MU-03 的会话/token 解析）；每条消息 dispatch 前调用 MU-02 `authorize`；未知 type 默认拒绝并回稳定错误码。拒绝路径不得调用原 handler。
3. 修订 `websocket-server.service.ts` / `chat-websocket.service.ts` / `shell-websocket.service.ts`：在统一入口接线，而不是每个 handler 各自判断；Reader 允许订阅 transcript/activity/实时输出，禁止 shell 输入、运行启动、编辑与审批。
4. 即时撤权：账号状态/角色变更发出 in-process 事件；WS 服务按 userId 找到活跃连接，关闭或标记为“下一消息拒绝”，不等待 token 过期。测试同时覆盖“撤权瞬间正在输入”的竞态：已进入 handler 的写操作必须有最终拒绝/回滚读数，后续消息不得通过。
5. 测试 `shared-instance-ws.test.ts`：真实 WS 连接（三 Principal）→ Reader 可订阅并收到实时输出；Reader 的写 type 全拒绝且无副作用；Writer 既有 type 可用；Owner-only type 拒绝 Writer；撤权后连接关闭/下一消息拒绝；未知 type 拒绝；shared 关闭时现有 WS 测试不变。

## AC

- [ ] AC1：`npx tsx --tsconfig server/tsconfig.json --test server/modules/auth/tests/shared-instance-ws.test.ts` 退出 0；覆盖 Reader 订阅/实时输出成功，以及 chat 发送、shell 输入、文件写、git 写、运行启动/中断、审批等写类型的服务端拒绝。
- [ ] AC2：拒绝发生在业务 handler 之前：handler 调用计数为 0，PTY 无输入、运行未启动、文件/数据库无变化；错误以 WS 协议错误信封返回，不含敏感信息。
- [ ] AC3：授权即时失效：撤权事件后活跃 socket 被关闭或下一消息被拒；降权后下一消息按新角色判定；竞态用例不产生越权写入。
- [ ] AC4：未分类 message type 默认拒绝；`classification-ratchet --check` 对 family=ws 的每个 entry 有映射；新增 type 未分类时测试红。
- [ ] AC5：单一入口：`chat-websocket.service.ts`、`shell-websocket.service.ts` 不出现直接角色比较；都经统一 WS 授权入口。
- [ ] AC6：单用户默认无回归：shared 关闭时现有 WS 行为与测试不变；`npx tsc --noEmit -p server/tsconfig.json` 退出 0；`git diff --name-only develop...HEAD` 只列 `## Touches`。

## DoD

- 真对象：真实 WS 连接与真实消息分派；拒绝与撤权来自服务端实际行为，不是只测表函数。
- Reader 不能通过手工 WS 消息绕过 UI 执行任何写操作；Writer 既有能力保留；撤权即时生效。
- 代理入口未在本任务实现（MU-06 负责），文档明确边界。

## Touches

- tasks/shared-instance-ws-authorization-live-revoke.md
- server/modules/auth/authorization/ws-capability-table.ts (new)
- server/modules/auth/authorization/ws-authorization.service.ts (new)
- server/modules/auth/authorization/index.ts
- server/modules/websocket/services/transport/websocket-auth.service.ts
- server/modules/websocket/services/transport/websocket-server.service.ts
- server/modules/websocket/services/dispatch/chat-websocket.service.ts
- server/modules/websocket/services/ui/shell-websocket.service.ts
- server/modules/auth/tests/shared-instance-ws.test.ts (new)
