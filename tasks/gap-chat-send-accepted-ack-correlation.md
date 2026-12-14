---
id: gap-chat-send-accepted-ack-correlation
title: Correlate a chat send with an explicit accepted frame
status: ready
labels:
  - gap
  - defect
parent: null
children: []
extra:
  schema: execution
---
## Proposal

发送投递的 ack 目前是**任何该 session 的帧**（`useSendDeliveryState.ts`），配合 5s 截止（`sendDelivery.ts:33`）。但服务端 `handleChatSend`（`chat-websocket.service.ts:509`）与 `handleChatEditSend`（:618）在 run 注册成功后**不发接受确认**；同一 socket 上却持续有 `chat_subscribed`（:1180 订阅/重连即发）、`activity.heartbeat`（间隔 5s，正好等于截止，`activity-heartbeat.service.ts:26`）、`session_upserted` 广播等该 session 的帧。

这造成两个方向的误判：

- **误判失败**：服务端已接受、模型首帧 >5s；显示失败并撤掉乐观行，run 其实在跑，重试撞 `RUN_IN_PROGRESS`。
- **误判成功（更严重）**：心跳/订阅/upsert 先到、`protocol_error` 后到 ⇒ delivery 已 settle `delivered`，草稿被清空，随后才出现错误行。重连后立刻发送（`chat.subscribe` ack 与 send 相邻）是最容易触发的窗口。

修复：让「服务端接受了这次发送」成为一条**显式、可关联**的帧，而不是任何帧的副作用。

<!-- dedup-ref --> 与既有的 resident delivery ledger `deliveryId`（`gap-ac385-send-deliveryid-runid-compat-window`、`gap-ac383-delivery-activity-snapshot-channel` 等 done）不是同一机制：那些是服务端 run 的投递账本 id；本条的 `deliveryId` 是**客户端为一次发送铸的关联 id**，只用于把接受确认与这一条发送绑定。也区别于 `gap-ac249-session-send-criterion-hermetic`（判据隔离）。

## Plan

1. **协议**：客户端为每条发送生成 `deliveryId`（不透明、长度受限），随 `chat.send` / `chat.edit-send` 发出。服务端在 `control.send` 返回 `{ok:true, runId}` 后，向请求 socket 发送 `{kind:'chat.send.accepted', sessionId, runId, deliveryId}`；拒绝路径的 `protocol_error` 回带同一个 `deliveryId`。仅 websocket 调用方发送该帧。
2. **客户端**：`beginDelivery(sessionId, deliveryId, onSettle)`；只认匹配 `deliveryId` 的 `chat.send.accepted` 为 ack；匹配的 `protocol_error` 结算 `refused`；心跳/订阅/upsert 一律不结算投递。5s 截止的含义变为「服务端登记了这次发送」。
3. **兼容**：`chat_subscribed` hello 增加能力位（如 `sendAck:'chat.send.accepted'`）。新客户端 + 旧服务端时回退旧的「任何帧」启发式；旧客户端收到新帧无影响。
4. **帧序列判据**：`server/modules/session-hosts/tests/session-host-per-run-parity.test.ts` 经真实 `handleChatConnection` 录帧并与 pre-wrapper 基线逐帧比较。`projectFrames` 必须**按 kind 显式排除** `chat.send.accepted`（具名，不是宽泛过滤），run 帧零差异断言保持；新增一条正控读取「每次被接受的发送恰好一条 accepted、被拒绝的发送零条」，并保留 busy 场景恰好一条 `RUN_IN_PROGRESS`。
5. **测试**：服务端接受/拒绝/编辑三条路径的 exactly-one 读数；客户端心跳不 ack、匹配 accepted ack、匹配 protocol_error refuse、旧 hello 回退；变异（accepted 广播给所有 session）必须红。
6. **Rollout**：服务端与客户端同一 build 发布；旧标签页（旧客户端）把新帧当普通帧，不回归。

## AC

- [x] `chat.send` / `chat.edit-send` 携带客户端 `deliveryId`；服务端在 run 注册成功后恰好发送一条 `chat.send.accepted`（同 `deliveryId`），拒绝时零条，且 `protocol_error` 携带同一 `deliveryId`。
- [x] 客户端只认匹配 `deliveryId` 的 `chat.send.accepted` 为 ack；该 session 的 `activity.heartbeat` / `chat_subscribed` / `session_upserted` 不结算投递；把实现改回「任何帧即 ack」的副本必须红。
- [x] `chat_subscribed` hello 广告 `sendAck`；缺失该能力位的旧 hello 回退旧启发式，新客户端 + 旧服务端用例绿。
- [x] parity 判据：`per-run-frame-scenarios.ts` 的 `projectFrames` 仅排除具名控制帧 `chat.send.accepted`；run 帧序列仍与基线逐帧相等；新增读数「accepted 每次被接受一条、被拒绝零条」；把 accepted 改成广播给所有 session 的变异必须红。
- [x] 客户端两条既有行为保持：被拒绝的发送 settle `refused`、保留草稿、不显示 "server not responding"；被接受的发送清空草稿（正控）。
- [x] 定向 server/client 测试、`npm run typecheck`、parity 判据全绿；anti-drift 通过。
- [x] anti-drift：`node /home/yale/.claude/plugins/cache/quay/quay/0.35.0/scripts/dist/anti-drift-touches-check.js --task gap-chat-send-accepted-ack-correlation --worktree <wt> --merge-target develop` → `ANTI-DRIFT OK`。

## DoD

隔离实例上：被接受的发送由匹配的 accepted 帧确认并清空草稿；run 进行中再次发送被 `protocol_error` 拒绝（带同一 `deliveryId`）且草稿保留；只靠心跳不会结算任何发送。证据为服务端逐帧读数、客户端状态机读数与 parity 基线零点差。

## ADR-007 暗轴记录

该轴仍暗,理由:本任务是 WebSocket 发送确认协议与客户端投递状态机，不触碰 L_D/L_G 的模型或数据语义。

## Touches

- server/modules/websocket/services/dispatch/chat-websocket.service.ts
- server/modules/websocket/services/dispatch/chat-run-dispatch.service.ts
- server/modules/websocket/services/dispatch/chat-task-settlement.ts (new)
- server/modules/websocket/services/websocket-protocol-error.ts
- server/modules/websocket/tests/chat-send-accepted-ack.test.ts (new)
- server/modules/websocket/tests/chat-control-send.test.ts
- server/modules/websocket/tests/chat-edit-send.test.ts
- server/modules/session-hosts/tests/per-run-frame-scenarios.ts
- server/modules/session-hosts/tests/session-host-per-run-parity.test.ts
- src/modules/chat-session/utils/session/delivery/sendDelivery.ts
- src/modules/chat-session/index.ts
- src/modules/chat-composer/hooks/send/useSendDeliveryState.ts
- src/modules/chat-composer/hooks/useChatComposerState.ts
- src/modules/chat/tests/sendDelivery.test.ts
- server/shared/tests/quay-test-script.test.ts
- scripts/suite-duration-baseline.tsv
- tasks/gap-chat-send-accepted-ack-correlation.md

## Blocker

**2026-12-14T03:55:55.824Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: not ok - server/shared/tests/architecture-ratchet.test.ts:   AssertionError [ERR_ASSERTION]: ratchet: oversizeFiles server/modules/websocket/services/dispatch/chat-websocket.service.ts 1517→1586 — 基线内读数不得上调（此基线只允许下降） [baseline A/B: HARD RED (task-introduced-red) — the task's red set is NOT a subset of the develop baseline red set: added=server/shared/tests/architecture-ratchet.test.ts,server/shared/tests/architecture-ratchet.test.ts changed=-]
- run_id：wk-prod-anchor
- session_id：156e3458-0f80-462b-b24f-14a27d6ba082
