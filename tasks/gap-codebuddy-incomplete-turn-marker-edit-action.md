---
id: gap-codebuddy-incomplete-turn-marker-edit-action
title: CodeBuddy 的 status:incomplete 中断行映射为 interrupted 标记；UI
  渲染中断行并提供“编辑上一条并重发”（chat.edit-send）
status: ready
labels:
  - gap
  - defect
  - codebuddy
parent: null
children: []
extra:
  schema: execution
---
## Proposal

CodeBuddy 的中断不是“未配对的 tool_use”，而是一条持久的 assistant 行：现场 JSONL 行 `01a26fa9-91cf-760f-9a67-9524ebb143b0` 带 `role:"assistant"`、`status:"incomplete"`、`providerData.error.message:"Interrupted by user"`、`providerData.skipRun:true`，文本为 `Interrupted by user`。当前 `server/modules/providers/list/codebuddy/sessions/codebuddy-sessions.ts` 的 `normalizeCodebuddyTranscriptRow` 只读 role/text，于是它被画成普通 assistant 回答；`readCodebuddyInterruptedTurn`（同文件 `:447` 附近）只扫描“打开但没有 result 的 tool_use”，本例没有 tool call，`turnInterrupted` 读数因此为 `null`。用户看到的就是“没执行完的 assistant message 还在，而且像正常回答”。

本任务把这种中断行升级为一等状态，并给出一条不用猜 anchor 的替换入口：

1. 服务端归一化：`message` 行满足 `status:"incomplete"`（至少对 `providerData.error.message:"Interrupted by user"` / `skipRun:true` 的形态）时，输出机器可读的中断标记，而不是普通 prose。标记至少携带 `interrupted: true`、`interruptedBy: 'user'`，以及沿 `parentId` 链找到的**最近前一条 user 行 id**作为 `editAnchorId`。同步在 `server/shared/types/provider-launch.ts` 与 `src/shared/types/chatMessages.ts` 增加可选字段，保持前后端 mirror。
2. 历史读数：`fetchHistory` 对该形态返回可消费的 `turnInterrupted`（或一个新的等价 reading），条件仍是会话未在运行；live run 期间仍返回 `null`。这补上“纯文本中断、无 tool call”的读数空洞。
3. UI：中断行渲染为“本轮被中止”的标记行（不是普通 assistant 回答），并提供“编辑上一条并重发”动作。该动作把 `editAnchorId` 交给 composer，发送帧必须是 `chat.edit-send`；不得再走 `chat.send`，也不得要求客户端 store 里恰好有这条 anchor。
4. 服务端端到端 fixture：在既有 `codebuddy-edit-rewind.test.ts` 的 fake sandbox 上增加 U1 → M(incomplete) → U2 形态，驱动 shipped edit preparation 与 CodeBuddy rewind（anchor=U1），断言 host 关闭、rewind 请求、磁盘截断，以及重新 `fetchHistory` 后 U1/M 不再出现。

本任务不实现 P2 的通用读时 supersession，也不做 P2.5 的备份；它只处理“中断行语义 + 一条显式替换入口”。与 P0.5 共享 UI 文件，调度器串行即可，验收独立。

<!-- dedup-ref -->
- 与 `agy-interrupted-tool-row`（done）不同：那条终结未返回的 tool 行并扩展 `turnInterrupted`；本条处理 CodeBuddy 的 `status:"incomplete"` assistant 行，且没有 tool call。
- 与 `codebuddy-edit-resend-rewind`（done）不同：那条已有 rewind 写入机制；本条让中断行可被识别并直接发起该机制。
- 与 `gap-abort-complete-history-refresh-anchor` 不同：那条修乐观行重新拿到 anchor；本条由服务端在中断标记上直接给出前一条 user 的 anchor，不依赖客户端对账。
- 与 `gap-unanchored-user-row-edit-fallback-gate` 不同：那条禁止未锚定行静默追加；本条给中断行一条合法的替换路径。

## AC

- [x] 归一化臂：给定 `role:"assistant"`、`status:"incomplete"`、`providerData.error.message:"Interrupted by user"` 的 row，`normalizeCodebuddyTranscriptRow` 返回带 `interrupted:true`、`interruptedBy:'user'`、`editAnchorId`（等于前一条 user row id）的标记；普通 assistant 行不带这些字段。
- [x] 历史读数臂：fixture U1 → M(incomplete) → U2，在未运行状态下 `fetchHistory` 返回可消费的中断 reading（或标记行），`editAnchorId` 指向 U1；`running:true` 时该 reading 为 `null`。
- [x] UI 臂：中断行渲染为“本轮被中止”标记，不渲染为普通 assistant 回答；点击“编辑上一条并重发”后 composer 收到 `editAnchorId`，发送帧是 `chat.edit-send` 且 anchor 等于 U1（不是 `chat.send`）。
- [x] 服务端端到端 fixture：`server/modules/providers/tests/codebuddy-edit-rewind.test.ts` 新增 U1/M/U2 用例，驱动 shipped edit preparation + fake rewind，断言 `closeHostForEditAndWait` 被调用、control request 的 `user_message_id === U1`、主 transcript 截断后不含 U1/M，重新 `fetchHistory` 也不再返回它们。
- [x] `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/codebuddy-read-facets.test.ts server/modules/providers/tests/codebuddy-edit-rewind.test.ts` exit 0；`npx vitest run src/modules/chat/tests/codebuddyEditResend.test.tsx` exit 0；`npm run typecheck` exit 0；`architecture-ratchet` 与 `server-import-cycle-budget` 全绿。
- [x] 负控制：删掉 `status:"incomplete"` 映射 → 第 1/2/3 条红；把动作改回 `chat.send` → 第 3 条红；恢复后全绿。

## DoD

真实 CodeBuddy 会话：发送一条会立刻被 abort 的消息，页面必须出现“本轮被中止”的标记行与“编辑上一条并重发”动作；点击后修改并重发，reload 后旧 user 行与中断行都消失，只剩替代消息。贴原始 JSONL（含 `status:"incomplete"` 行）、页面截图、WS 帧（`chat.edit-send`、`history_truncated`）与截断前后 `fetchHistory` JSON。只有 fake fixture 绿、真实 app 仍把中断行画成普通回答不算达成。

## Touches

- tasks/gap-codebuddy-incomplete-turn-marker-edit-action.md (self)
- server/modules/providers/list/codebuddy/sessions/codebuddy-sessions.ts
- server/modules/providers/tests/codebuddy-read-facets.test.ts
- server/modules/providers/tests/codebuddy-edit-rewind.test.ts
- server/modules/providers/tests/provider-runtime-contract.test.ts
- server/shared/types/provider-launch.ts
- src/shared/types/chatMessages.ts
- src/modules/chat-session/utils/session/turnInterruptedRows.ts
- src/modules/chat-session/hooks/useChatMessages.ts
- src/modules/chat/transcript/MessageComponent.tsx
- src/modules/chat/ChatInterface.tsx
- src/modules/chat-composer/hooks/useChatComposerState.ts
- src/modules/chat/tests/codebuddyEditResend.test.tsx
- server/shared/tests/architecture-ratchet.baseline.json
## ADR-007 Dark Axis

- L_G server-import-cycle-budget: violations=0
- L_D architecture-ratchet: violations=0

## Blocker

**2026-12-13T15:56:20.277Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: not ok - server/modules/providers/tests/provider-runtime-contract.test.ts:   AssertionError [ERR_ASSERTION]: provider test LOC 99475 exceeds the 99272-line budget; move shared behaviour into providerRuntimeContract.ts instead of copying a provider file [baseline A/B: HARD RED (task-introduced-red) — the task's red set is NOT a subset of the develop baseline red set: added=server/modules/providers/tests/provider-runtime-contract.test.ts,server/modules/providers/tests/provider-runtime-contract.test.ts changed=-]
- run_id：wk-prod-anchor
- session_id：4818a245-0288-41b6-a00e-80902decb9c1
