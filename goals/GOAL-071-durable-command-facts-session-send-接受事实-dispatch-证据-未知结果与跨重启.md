---
id: GOAL-071
title: Durable Command Facts：session_send 接受事实、dispatch 证据、未知结果与跨重启可读性
status: achieved
kind: goal
origin: 用户在 2026-12-20 的 Cloudpit 架构讨论中明确决定：暂缓 Codex
  TUI/Web、离线能力和跨实例聚合，优先建立可恢复的命令事实面与故障矩阵；本目标是 GOAL-045 Delivery/Turn
  内存语义的持久化后继切片，不重做 GOAL-045。
activatedAt: 2026-12-20T15:55:19.069Z
statusLog:
  - at: 2026-12-20T19:08:30.293Z
    from: active
    to: achieved
    actor: goal-driver
    reason: "I2: all ACs achieved + sufficiency covered"
---
## 背景

Cloudpit 已经通过 GOAL-045 建立 run/turn/delivery 的进程内语义、resident ledger、activity snapshot 和 run_get；WebSocket/MCP 也共用 control.send。但 resident ledger、run registry、delivery correlation 和 completion Promise 仍主要是进程内状态。服务在 accepted、dispatch、provider 调用或 terminal 写入之间退出时，系统只能诚实地回答 restarted/unknown_delivery，却没有跨重启的最小命令事实。用户明确不要求复制完整 provider transcript；receipt 只记录 Cloudpit 自己知道的命令事实和证据引用。

## 范围

为 WebSocket chat.send 与 MCP session_send 建立小型、可持久化、可审计的 command receipt。明确区分 clientCorrelationId、commandId、deliveryId、runId 和 providerMessageId；记录 accepted、dispatching、queued、running、succeeded、failed、cancelled、unknown；让 receipt 在 accepted 返回前落盘，终态写入幂等，旧 boot 的未终态按证据转为 unknown；扩展既有 run_get 读取面，并让 context-events 的 peer delivery 复用 durable receipt 而不是再造 ledger。故障矩阵必须在真实临时 SQLite 和生产组合根中覆盖命令边界。

## 非目标

不复制 prompt、assistant、tool output 或完整 transcript；不承诺 provider side effect exactly-once；不自动重放 unknown 命令；不重写 GOAL-045 resident ledger、run replay 或 activity protocol；不先做通用 effect worker、全量 event sourcing、scheduled/liaison/voice receipt 统一或新的 session_await 工具；不改 Quay 任务状态。

## 退出条件

- AC-547：命令身份与状态转移 contract 通过 red-first 载体，区分五类 ID，unknown 不是 failed 且不可自动重放。
- AC-548：真实临时 SQLite 的 restart 载体证明 accepted/terminal 持久性、post-dispatch unknown adjudication 和无自动二次 dispatch。
- AC-549：control.send、WebSocket、MCP、run_get 与现有 context-events delivery correlation 共用一个 durable accepted/read path，授权仍 fail-closed。
- AC-550：故障矩阵真实记录 insert、accepted、dispatch、provider call、terminal、client ACK 边界及重启读数；无证据不得声称 completed/failed。

AC-547..AC-550 先以 draft 保留，待对应 carrier task 落地可执行测试载体后再逐条激活；Goal 本身保持 active，不能以任务合入替代 AC 证据。