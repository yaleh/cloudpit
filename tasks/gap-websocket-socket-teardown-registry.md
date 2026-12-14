---
id: gap-websocket-socket-teardown-registry
title: Bound WebSocket close listeners with a per-socket teardown registry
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

一个 WebSocket 上订阅的 session 越多，挂在它上面的 `close`/`error` 监听就越多：`attachActivityHeartbeat`（`activity-heartbeat.service.ts:227-228`）对**每个 session** 各加一对，`attachActivityFeed`（`chat-websocket.service.ts:1033-1034`）同样。看 11 个 session 就触发 `MaxListenersExceededWarning`（日志已实测），且监听/闭包随订阅数线性增长。

这不会直接让发送失败，但它是真实泄漏：每个 session 的 teardown 闭包常驻，socket 关闭时逐个 `off`；告警会掩盖真正的监听泄漏，也让长连接内存随浏览的 session 数上升。

修复：把「socket 级 teardown」收敛为每个 socket 一条 `close` + 一条 `error`，所有订阅的 stop 注册到同一个集合；集合清空时移除这两条监听。

<!-- dedup-ref --> 全库按机制检索无 `MaxListeners` / teardown registry 任务；`gap-ac188-composer-stop-outlives-dock-idle`（done）是前端 stop 与 dock 的关系，不是 socket 监听生命周期。本任务按 socket 级 teardown 单独立项。

## Plan

1. 新增 `server/modules/websocket/services/socket-teardown.service.ts`（既有 `services/` 目录内的 leaf，不反向 import modules）：
   ```ts
   onSocketTeardown(ws, stop): () => void
   ```
   `WeakMap<WebSocket, { stops: Set<() => void>; handler: () => void }>`；首次注册安装一个 `close` + 一个 `error`，触发时执行并清空全部 stop；集合为空时移除监听并删除表项。
2. `attachActivityHeartbeat` 与 `attachActivityFeed` 改为向该 registry 注册自己的 `stopBeat`/`stopFeed`，删除各自的 `ws.on('close'|'error')`。
3. 测试（扩展 `server/modules/websocket/tests/websocket-heartbeat.service.test.ts`，避免新增 server 测试文件）：
   - 同一 fake socket 注册 12 个 stop ⇒ `listenerCount('close') <= 2`、`listenerCount('error') <= 2`；
   - 把 registry 改回「每 session 一条 close」的内存副本必须红（12）；
   - `close` 后 12 个 stop 各执行一次、timer 全清；注销其中一个不影响其余。

## AC

- [ ] 同一 socket 无论注册多少 stop，`close` 与 `error` 监听各不超过 2 条；12 个 session 的测试读数逐字打印监听计数。
- [ ] 把注册实现临时改回每 session 各加一对 `close`/`error` 的副本，同一测试必须红（12/12），逐字打印红态读数。
- [ ] socket `close` 时所有已注册 stop 恰好执行一次，心跳 timer 与 activity feed 订阅全部停止；注销单个 stop 保其余存活。
- [ ] `attachActivityHeartbeat` / `attachActivityFeed` 路径中不再有 per-session `ws.on('close'|'error')`（`grep` 读数）；heartbeat/feed 既有行为测试仍绿。
- [ ] `npm run typecheck`、`npm run lint` exit 0；`architecture-ratchet` / `server-import-cycle-budget` 不升（新 leaf 在既有目录，不新增 SCC/目录）。
- [ ] anti-drift：`node /home/yale/.claude/plugins/cache/quay/quay/0.35.0/scripts/dist/anti-drift-touches-check.js --task gap-websocket-socket-teardown-registry --worktree <wt> --merge-target develop` → `ANTI-DRIFT OK`。

## DoD

隔离实例上：一个 socket 订阅 12 个 session 后，监听计数 ≤2/≤2，日志无 `MaxListenersExceededWarning`；关闭该 socket 后 12 个各自的 timer/订阅全部停止（读数逐条打印）。证据含正控与「每 session 一条」的反向红态。

## ADR-007 暗轴记录

该轴仍暗,理由:本任务是 WebSocket 监听生命周期收敛，不触碰 L_D/L_G 的模型或数据语义。

## Touches

- server/modules/websocket/services/socket-teardown.service.ts (new)
- server/modules/websocket/services/activity-heartbeat.service.ts
- server/modules/websocket/services/dispatch/chat-websocket.service.ts
- server/modules/websocket/tests/websocket-heartbeat.service.test.ts
- tasks/gap-websocket-socket-teardown-registry.md
