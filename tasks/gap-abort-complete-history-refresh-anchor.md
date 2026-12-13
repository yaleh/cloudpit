---
id: gap-abort-complete-history-refresh-anchor
title: abort 后的 complete 不刷新历史，乐观 user 行没有 transcriptAnchorId，编辑重发静默降级成 chat.send
status: ready
labels:
  - gap
  - defect
  - chat
parent: null
children: []
extra:
  schema: execution
---
## Proposal

现场（CodeBuddy 会话 `0b1e5dc3-b889-4d4c-a45b-142a6164cabe`，provider `01a26f7d-ab30-7675-b5e7-5171d72493fa`，2026-12-13T13:48Z）：用户中止最后一轮，修改一个错字后重发；旧 user 行与 assistant 中断行仍然可见。JSONL 显示重发是普通追加：新 user 行 `01a26fa9-b1c3-…` 的 `parentId` 是中断行 `01a26fa9-91cf-…`（`status:"incomplete"`、`providerData.error.message:"Interrupted by user"`），而不是被替换回合之前的 assistant 行。CodeBuddy 日志显示第二次 prompt 由同一个 resident 进程 `pid=2755540` 接收，窗口内没有第二个控制进程、没有 rewind、没有 host 重启，并且第二次 prompt 仍带 `turn_aborted` 边界；即 `chat.edit-send` 从未执行。

客户端机制：`src/modules/chat-session/hooks/useChatRealtimeHandlers.ts:591` 对 `complete` 且 `msg.aborted === true` 直接 `break`，跳过了 `:617` 的 `requestLatestMessages(sid, ...)`。中止后用户刚发的消息仍是 composer 创建的 `local_…` 乐观行，没有 `transcriptAnchorId`；`src/modules/chat/transcript/MessageComponent.tsx:403/418` 因而渲染的是“编辑为新消息”fallback（与真正替换共用同一个铅笔图标），发送帧只由 `editingAnchorId` 决定（`src/modules/chat-composer/hooks/useChatComposerState.ts:950`），没有 anchor 就是 `chat.send`。另一个放大因素：`server/modules/providers/services/sessions/sessions-watcher.service.ts:25` 的 `PROVIDER_WATCH_PATHS` 没有 `codebuddy`，所以也没有 watcher upsert 触发的兜底刷新。

本任务只修“中止后的对账”：让 aborted complete 也请求最新历史，使服务端持久 user 行替换乐观行并带回 anchor。真正的替换仍由既有 `chat.edit-send` → close host → CodeBuddy control-plane rewind → 磁盘截断路径完成；本任务不触碰 rewind 实现。必须同时钉住“abort 后普通 `chat.send` 仍保留两轮”的语义：中止后直接输入新消息不是替换，不能被刷新逻辑静默删除。

<!-- dedup-ref -->
- 与 `codebuddy-edit-resend-rewind`（done）不同：那条实现 anchor/rewind/truncate；本条修中止后客户端拿不到 anchor 的对账时序。
- 与 `chat-edit-as-new-fallback`（done）不同：那条实现 fallback 本身；本条让 editable provider 的中止回合不再落到 fallback。
- 与 `gap-session-edit-preparation`（done）不同：那条是编辑准备顺序；本条是 abort complete 的历史刷新。
- 与 `gap-resident-edit-send-truncates-in-place`（done）不同：那条是 resident 截断；本条不改变 provider rewind。

## AC

- [x] aborted complete 且 `sid === activeViewSessionId` 时，客户端发起且只发起一次 `requestLatestMessages(sid, ...)`；测试断言刷新后该 user 行带 `transcriptAnchorId`，并且 `onEditMessage` 在该行可用。
- [x] 刷新后点击该行铅笔，发送帧是 `chat.edit-send` 且 `anchorId` 等于持久 user 行 id（不是 `chat.send`，不是空 anchor）。
- [x] 行为对照：同一 fixture 下 abort 后不点铅笔、直接普通发送，仍发送 `chat.send`；旧 user 行与 `Interrupted by user` 行都保留；服务端没有收到 `history_truncated`。
- [x] 非 aborted 的 complete（成功 run 与失败 run 各一例）仍按原逻辑刷新一次历史，没有重复请求或回归。
- [x] `npx vitest run src/modules/chat/tests/codebuddyEditResend.test.tsx src/modules/chat/tests/editAsNewFallback.test.tsx` exit 0；`npm run typecheck` exit 0。
- [x] 负控制：删掉 aborted 分支的刷新，第 1、2 条必须红；把刷新扩成“任何 complete 都刷新两次”或删掉普通发送保留两轮的断言，第 3 条必须红；恢复后全绿。

## DoD

真实 app（隔离实例或当前实例的非生产会话）：在 CodeBuddy 会话发送一条消息并 abort；点击该 user 行的铅笔修改后重发，reload 后旧 user 行与 `Interrupted by user` 行必须消失，新消息成为唯一对应行。随后再做一次 abort 后直接输入新消息（不点铅笔），两轮都必须保留。贴 `chat.edit-send` / `history_truncated` / `chat.send` 的 WS 帧、JSONL 截断前后与页面截图。只有单测绿、真实 reload 仍看到旧行不算达成。

## Evidence

- `npx vitest run src/modules/chat/tests/codebuddyEditResend.test.tsx src/modules/chat/tests/editAsNewFallback.test.tsx` → 2 files / 14 tests passed (exit 0)。
- `npm run typecheck` → exit 0（tsconfig / server / scripts 三份）。
- 负控制 A（把 aborted 分支恢复成直接 `break`）：新增的第 1、2 条红；恢复修复后 10/10 绿。
- 负控制 B（把 viewed-session 的 `requestLatestMessages` 扩成每 complete 调用两次）：第 3 条（以及计数断言）红；恢复后绿。
- 单测证据的边界：真实 app + CodeBuddy resident 的 reload/JSONL 截断截图未在本 worker 回合执行；见 DoD。

该轴仍暗,理由:本任务只改中止后的客户端对账刷新与两个既有测试文件，未新增模块目录或跨模块 import 边，L_D/L_G 没有可读的架构增删读数。

## Touches

- tasks/gap-abort-complete-history-refresh-anchor.md (self)
- src/modules/chat-session/hooks/useChatRealtimeHandlers.ts
- src/modules/chat/tests/codebuddyEditResend.test.tsx
- src/modules/chat/tests/editAsNewFallback.test.tsx

## Blocker

**2026-12-13T14:28:50.576Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: not ok - server/shared/tests/architecture-ratchet.test.ts:   AssertionError [ERR_ASSERTION]: ratchet: lineBudget <total> 312534→312537 — pinned 总行数只降不升 [baseline A/B: HARD RED (task-introduced-red) — the task's red set is NOT a subset of the develop baseline red set: added=lint,server/shared/tests/architecture-ratchet.test.ts,lint,server/shared/tests/architecture-ratchet.test.ts changed=-]
- run_id：wk-prod-anchor
- session_id：b77f8067-2d00-4d27-900c-77d8792a177e
