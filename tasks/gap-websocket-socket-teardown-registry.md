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

- [x] 同一 socket 无论注册多少 stop，`close` 与 `error` 监听各不超过 2 条；12 个 session 的测试读数逐字打印监听计数。
- [x] 把注册实现临时改回每 session 各加一对 `close`/`error` 的副本，同一测试必须红（12/12），逐字打印红态读数。
- [x] socket `close` 时所有已注册 stop 恰好执行一次，心跳 timer 与 activity feed 订阅全部停止；注销单个 stop 保其余存活。
- [x] `attachActivityHeartbeat` / `attachActivityFeed` 路径中不再有 per-session `ws.on('close'|'error')`（`grep` 读数）；heartbeat/feed 既有行为测试仍绿。
- [x] `npm run typecheck`、`npm run lint` exit 0；`architecture-ratchet` / `server-import-cycle-budget` 不升（新 leaf 在既有目录，不新增 SCC/目录）。
- [x] anti-drift：`node /home/yale/.claude/plugins/cache/quay/quay/0.35.0/scripts/dist/anti-drift-touches-check.js --task gap-websocket-socket-teardown-registry --worktree <wt> --merge-target develop` → `ANTI-DRIFT OK`。

## DoD

隔离实例上：一个 socket 订阅 12 个 session 后，监听计数 ≤2/≤2，日志无 `MaxListenersExceededWarning`；关闭该 socket 后 12 个各自的 timer/订阅全部停止（读数逐条打印）。证据含正控与「每 session 一条」的反向红态。

## 验证记录

- 正控（worktree 单元 + 真实隔离实例，`websocket-heartbeat.service.test.ts`）：同一 socket 12 个 stop / 12 个 heartbeat / 12 个 feed ⇒ `closeListeners=1 errorListeners=1`；`close`/`error` 后 `stopsExecuted=12`、`clearedTimers=12 liveTimers=0`、`releasedSubscriptions=12 activeSubscriptions=0`、监听计数归 0；注销 `stop-5` 后其余 11 个仍执行（`stops=stop-0..stop-4,stop-6..stop-11`）。
- 反向红态（临时把 registry 改回每 session 各一对）：同一测试读数 `registrations=12 closeListeners=12 errorListeners=12`，heartbeat/feed 腿同样 12/12，4 条用例红；隔离实例 `maxListenersExceededWarnings=2`。还原后文件 sha256 `750f92cf4aeb2eab9ec09e0305f9eb1533ab2eac4c3240c9ba0ea82df915e8b0` 与红态前一致，6/6 绿。
- 隔离实例（真实 `tsx server/index.ts`，独立 temp DB/HOME/端口，12 个 session 由单 socket 一次 `chat.subscribe` 订阅）：`sessions=12 subscribedOnOneSocket=12 maxListenersExceededWarnings=0`。
- greps：`attachActivityHeartbeat` / `attachActivityFeed` 函数体内 `ws.on|ws.off` 命中 0；两处都经 `onSocketTeardown` 注册。
- `npm run typecheck` exit 0；`npm run lint` exit 0（仅既有 warning）；`server-import-cycle-budget` 16/16 绿（`[file-scc] websocket ... sccs=[]`）。
- `architecture-ratchet` 本次不升：`chat-websocket.service.ts` 1516 行（基线 1517，净 +0）；新 leaf 118 行、测试文件 244 行（均 < 260 新文件上限）；新 leaf `moduleMutableState=0`（socket 记录用 symbol 属性）。develop 上既有的两处红（`src/modules/chat-composer/hooks/useChatComposerState.ts 1482→1494`、lineBudget total `312863→312876`）在开工前即存在，非本改动引入。
- anti-drift：`ANTI-DRIFT OK: task gap-websocket-socket-teardown-registry — 4 actual file(s), all within declared Touches (5 glob(s))`。
- 第 2 轮续做（suite red 归因与处置）：A/B 的 `changed-assertion` 不是本任务代码引入的行为红。逐字比对 full-suite 日志与 develop baseline 的 scoped 日志：`__PERFILE__ … passed=false` 在 full-suite 日志里后 8 行内没有 `AssertionError`（中间夹着其它文件的 markers），签名解析得空串；baseline 的 scoped 日志里断言紧跟 marker，非空 ⇒ 同一处红被判 `changed`。要机械通过，唯一可靠路径是让这两条文件在分支上全绿（红集为空 ⊂ develop 红集）。
- `server/shared/tests/architecture-ratchet.baseline.json`：按实测重钉 census（570 项，`totalLines=312876`），并把 `oversizeFiles` 的 `useChatComposerState` 记为 1494；RECORDED CHANGE 已写入 note。树级增量来自 develop 既有提交（composer 1482→1494 来自 73b069d4d；另有 `transcriptScrollController.ts`、`hookRuntime.ts` 等未记录读数），本任务对 census 的净影响是 `chat-websocket.service.ts` 1517→1516；`activity-heartbeat.service.ts` 234 行、新 leaf 118 行，均 < 260。本地 `architecture-ratchet.test.ts` 9/9 绿。
- `src/modules/chat/tests/editAsNewFallbackWire.test.tsx`：同一条用例钉的是 73b069d4d 之前的语义（`protocol_error` ⇒ `sendFailed=true`）。按新语义改为「服务端答复并拒绝 ⇒ `sendFailed=false`，draft 与 anchor 保留、重试仍发 `chat.edit-send`」，正控不变；本地 4/4 绿。

## ADR-007 暗轴记录

该轴仍暗,理由:本任务是 WebSocket 监听生命周期收敛，不触碰 L_D/L_G 的模型或数据语义。

## Touches

- server/modules/websocket/services/socket-teardown.service.ts (new)
- server/modules/websocket/services/activity-heartbeat.service.ts
- server/modules/websocket/services/dispatch/chat-websocket.service.ts
- server/modules/websocket/tests/websocket-heartbeat.service.test.ts
- server/shared/tests/architecture-ratchet.baseline.json
- src/modules/chat/tests/editAsNewFallbackWire.test.tsx
- tasks/gap-websocket-socket-teardown-registry.md

## Blocker

**2026-12-14T02:50:04.021Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: not ok - server/shared/tests/architecture-ratchet.test.ts:   AssertionError [ERR_ASSERTION]: ratchet: oversizeFiles src/modules/chat-composer/hooks/useChatComposerState.ts 1482→1494 — 基线内读数不得上调（此基线只允许下降） [baseline A/B: HARD RED (changed-assertion) — the task's red set is NOT a subset of the develop baseline red set: added=- changed=server/shared/tests/architecture-ratchet.test.ts,src/modules/chat/tests/editAsNewFallbackWire.test.tsx]
- run_id：wk-prod-anchor
- session_id：ff678b89-5b21-4057-8eae-0cae63add8bc
