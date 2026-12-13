---
id: gap-codebuddy-read-side-supersession-explicit-intent
title: CodeBuddy 读时 supersession：仅在显式 chat.edit-send 成功后记录，读取时隐藏被替代的 user 行与中断行，不做文本推断
status: ready
labels:
  - gap
  - feature
  - codebuddy
parent: null
children: []
extra:
  schema: execution
---
## Proposal

Claude Code 的读面有 `dropSupersededPromptBranches`：旧分支即使留在 JSONL 里，`getSessionMessages` 也会在每次读时把被替代的 prompt 子树丢掉。CodeBuddy 的读面是平铺的：`CodebuddySessionsProvider.fetchHistory` 按行归一化所有 `message` 行，没有等价的 supersession 投影；中止后普通重发（以及任何写入路径没有截断的情况）会把旧 user 行与中断行原样画出来。

本任务给 CodeBuddy 补一个**只在显式替换意图下生效**的读时投影：

1. 显式意图来源：既有 `chat.edit-send`（用户在 UI 上明确选择替换）。在替换 run 成功结束后，向新表 `session_turn_supersessions` 写一行 `{session_id, superseded_user_row_id, created_at}`；同一 session 同一 anchor 幂等。失败/被拒绝/abort 的替换不写；普通 `chat.send` 不写。写成独立 repository 文件 `server/modules/database/repositories/session-turn-supersessions.db.ts`，迁移用 `CREATE TABLE IF NOT EXISTS`，并在 `server/modules/database/index.ts` 导出。
2. 读时投影：`fetchHistory` 在读取到该 session 的 supersession 记录后，丢弃 `superseded_user_row_id` 那一行，以及它之后、下一条 user `message` 行之前的所有行（即 U1 → M(incomplete) → U2 中的 U1 与 M）。投影额外要求确实存在一条后续 user 行；替换 run 失败、没有替代消息时不得把原轮隐藏。
3. 明确不做文本相似度推断：abort 后用户直接发一条措辞相近的新消息，若没有显式记录，两轮都必须保留。这正是与 Claude 读面行为对齐、同时不偷偷删历史的边界。

本任务不改变写入截断（P2.5 做备份），也不改变中断行归一化（P1 做标记）。它与 P1 共享 `codebuddy-sessions.ts`，调度器串行即可；验收独立。

<!-- dedup-ref -->
- 与 `codebuddy-edit-resend-rewind`（done）不同：那条的截断会让旧行从文件消失；本条处理“文件里仍有旧行”的读时投影，且只在显式替换记录存在时生效。
- 与 `gap-codebuddy-incomplete-turn-marker-edit-action` 不同：那条把中断行画成标记并提供入口；本条是历史读取的 supersession 过滤。
- 与 `gap-abort-complete-history-refresh-anchor` 不同：那条是中止后的客户端对账；本条是服务端读面的通用投影。
- 与 `gap-edit-replacement-absolute-floor`（done）不同：那条是客户端乐观行的退休切点；本条是服务端 CodeBuddy 读面的记录驱动过滤。

## AC

- [x] 新 repository + migration：`session_turn_supersessions` 以 `(session_id, superseded_user_row_id)` 为主键或唯一约束；写入幂等；提供按 session 读取与删除；`initializeDatabase()` 重跑两次不报错；`server/modules/database/index.ts` 导出该 repository。
- [x] 读时投影臂：fixture transcript 为 U1 → M(incomplete) → U2，插入 `{session_id, superseded_user_row_id: U1}`；`fetchHistory` 返回的 `messages` 不含 U1/M，且 U2 仍在。没有记录时返回 U1/M/U2 三条。
- [x] 显式意图写入臂：对 CodeBuddy 会话发 `chat.edit-send` 且替换 run 成功，DB 恰好有一行 anchor=U1；被拒绝的 edit（`EDIT_REWIND_FAILED`/`RUN_IN_PROGRESS`）不写；普通 `chat.send` 不写。
- [x] 失败替换不隐藏臂：存在记录但 transcript 中没有 U1 之后的 user 行（替换 run 失败/被 abort），投影不得隐藏 U1/M；有后续 user 行时才隐藏。
- [x] 行为对照：abort 后普通 `chat.send`（无记录）→ 两轮都保留；同一 fixture 加记录 → 只保留替代轮。断言投影不以文本相似度为条件（把 U2 改成完全不同的文字，有记录时仍隐藏 U1/M）。
- [x] 缺失表/损坏记录/未知 session id 不得让 `fetchHistory` 抛错；表不存在时投影直接跳过（与 `session_edit_fork_sources` 的 tableExists 约定一致）。
- [x] `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/codebuddy-read-facets.test.ts server/modules/websocket/tests/chat-edit-send.test.ts` exit 0；`npm run typecheck` exit 0；`architecture-ratchet` 与 `server-import-cycle-budget` 全绿。
- [x] 负控制：删掉投影 → 第 2 条红；在普通 `chat.send` 上写记录 → 第 3/5 条红；把投影改成按文本相似度匹配 → 第 5 条的“不同文字仍隐藏”与“无记录不隐藏”至少一条红；恢复后全绿。

## DoD

隔离实例 + fixture transcript（U1/M/U2）与真实 DB：插入显式替换记录后打开该会话，历史必须只显示 U2；删除记录并 reload，U1/M 重新出现。再跑一次真实 CodeBuddy `chat.edit-send`（成功）确认 DB 恰好一行记录，随后普通 abort + `chat.send` 不产生记录且两轮保留。贴 DB 行、`fetchHistory` 前后 JSON、页面截图与 WS 帧。只在 fake fixture 里绿、真实 app 不读该记录不算达成。

## Evidence

- 真实模块链路（真实 SQLite 文件 + 真实 repository + 真实 `CodebuddySessionsProvider.fetchHistory` / `handleChatConnection`，非 mock 读面）：`npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/codebuddy-read-facets.test.ts server/modules/websocket/tests/chat-edit-send.test.ts` → 45/45 pass，exit 0。覆盖：AC1 二次 `initializeDatabase()`、`(session_id, superseded_user_row_id)` 幂等写入、按 session 读取/删除、barrel 导出；AC2 有记录（仅 U2）/无记录（U1+M+U2 三条）两臂；AC3 成功 edit-send 恰好一行 `superseded_user_row_id=cb-u1`、重复 edit 幂等、普通 `chat.send` 0 行、`ANCHOR_NOT_FOUND` 与 `RUN_IN_PROGRESS` 0 行；AC4 记录存在但无后续 user 行时不隐藏；AC5 无记录保留两轮 + U2 换成完全不同文字时仍隐藏；AC6 `DROP TABLE`/陈旧 anchor/未知 session 均不抛错。
- `npm run typecheck` → exit 0。
- `architecture-ratchet` + `server-import-cycle-budget` → 25/25 pass。oversize 与 lineBudget 保持基线：migrations.ts 1446 行、chat-websocket.service.ts 1517 行、codebuddy-sessions.ts 773 行；新 repository 文件 153 行（<260 新文件上限）。
- AC8 负控制（逐条改动、跑单测、复原后 `git status` clean）：(a) 删除 `fetchHistory` 的投影调用 → “an explicit supersession hides…” 红（actual 三条 / expected 仅替代轮）；(b) 在 `handleChatSend` 写入一行 → “a plain chat.send…” 红（actual `[control-b]` / expected `[]`）；(c) 投影改为忽略 ledger 的按位置推断 → “without an explicit record…” 红（actual 仅替代轮 / expected 三条）。复原后 45/45 绿。
- 未采集：DoD 要求的隔离实例页面截图、WS 帧，以及“真实 CodeBuddy CLI 的 chat.edit-send”。本仓库的 CodeBuddy 是 resident-only，真实 edit-send 需要已安装且已登录的 CLI 与运行中的隔离实例；本会话未启动这些外部资源，也不把上面 fake-runtime 的成功臂当作页面证据。读面记录确实被真实 server 模块消费（`fetchHistory` 即 UI 历史路径），但页面级读数留待有隔离实例的复验。
- 收尾轮（2026-12-13，fan-in suite 红修复，两条均与本任务 delta 无因果关系）：
  - `provider-runtime-contract.test.ts` 的 `PROVIDER_TEST_LOC_BUDGET` 按 merge develop 后的实测 corpus 由 98,973 重钉到 99,124（measureProviderTestLoc 复算 99,124；本任务 `codebuddy-read-facets.test.ts` 净增 151 行，152+/1-），沿用既有的 RECORDED CHANGE 约定并写明理由；单跑该文件 10/10 pass、exit 0。
  - `npm run lint` 在合并后的 develop 树上本就 exit 1：`src/modules/chat/tests/codebuddyEditResend.test.tsx` 有 4 条 error 级读数（`react(globals)` 渲染期改写外部绑定 1 条、`typescript(consistent-type-imports)` 的 `import()` 类型注解 3 条），该文件与 develop 逐字节相同（`git diff --quiet develop -- <file>`），非本任务引入。修复：改为 `import type * as` 命名空间引用 + 在 `useEffect` 里发布 rerender 探针（语义不变）；单跑 vitest 10/10 pass，`npm run lint` → exit 0，`npm run typecheck` → exit 0。该文件作为 collateral 已加入 Touches。
该轴仍暗,理由:本任务只做读写面投影与显式意图记录，未运行 ADR-007 的 L_D/L_G 架构读数；结构面由 architecture-ratchet 与 server-import-cycle-budget 判据覆盖。

## Touches

- tasks/gap-codebuddy-read-side-supersession-explicit-intent.md (self)
- server/modules/providers/list/codebuddy/sessions/codebuddy-sessions.ts
- server/modules/database/repositories/sessions/session-turn-supersessions.db.ts (new)
- server/modules/database/migrations.ts
- server/modules/database/index.ts
- server/modules/websocket/services/dispatch/chat-websocket.service.ts
- server/modules/providers/tests/codebuddy-read-facets.test.ts
- server/modules/websocket/tests/chat-edit-send.test.ts
- server/modules/providers/tests/provider-runtime-contract.test.ts
- src/modules/chat/tests/codebuddyEditResend.test.tsx