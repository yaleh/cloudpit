---
id: gap-agy-edit-fork-projection
title: "agy edit-and-resend Phase 2: fork at the previous turn with atomic
  rebind and read-side transcript projection"
status: ready
labels:
  - gap
  - agy
parent: null
children: []
extra:
  schema: execution
depends_on:
  - gap-agy-fork-edit-contract
  - gap-agy-edit-first-message
---
## Proposal
Phase 2：把“编辑并重发”从首条消息泛化到任意 user 行。核心是三条：**turn-boundary fork、原子换绑、read-side 前缀投影**。

- `resolveEditAnchor` 把 anchor（`agy-user-<stepIndex>`）映射到“上一轮 user step”：有上一轮则 `resumeThroughId = step-<prevStep>`，首条仍是 `null`（继续走 T2 的空绑定路径）。
- `rewindSession(sessionId, "step-N")`：
  1. 用该 session 的 service profile（gateway auth、model、effort、secret 只进 child env）启动一个短生命周期 ACP 进程，cwd 用 session 的 project path；
  2. 调 `session/fork {sessionId: oldProviderId, cwd, _meta: {jetbrains:{air:{fork:{messageId:"step-N"}}}}}`，要求返回新的 `sessionId`，随后 `session/close` 并结束进程；
  3. 原子调用 `sessionBindingService.replaceBinding({sessionId, providerSessionId: newId, jsonlPath: forkTranscriptPath, forkSource:{parentProviderSessionId, parentJsonlPath, forkMessageId}})`：旧 provider id 进 `superseded_provider_sessions`，新 binding 与 fork source 行同一事务提交；
  4. fork 失败（`-32602`、未知 step、profile/auth 失败、超时）必须在任何绑定变更前抛出；run 不启动，旧会话仍是当前会话。
- 新表 `session_edit_fork_sources`（`session_id` 主键、`parent_provider_session_id`、`parent_jsonl_path`、`fork_message_id`、`created_at`）由 binding 事务写入；`AgySessionsProvider.fetchHistory` 与 token usage 读取时把父 transcript 中 `step_index <= forkStep` 的**原始行**与子 transcript 全部行喂进**同一个** reader pass。不能在两份已归一化列表上拼接：`turnSerial`、`blockKey`、tool call/output 配对和 usage 聚合都依赖单次遍历；子 transcript 若从 0 重新编号，按 offset 重映射并断言 step 唯一，否则 fail closed。
- usage 必须把父前缀的 token 计数一起累计；父 transcript 缺失、fork source 不一致、step 非单调都 fail closed，返回可读错误，不能把半截历史当成完整历史。
- 版本门：只有 `initialize.agentCapabilities.sessionCapabilities.fork` 存在时才允许非空 fork 路径；缺失时 `resolveEditAnchor` 返回不支持，UI 保持 as-new。truth-drift 测试继续钉 flag↔facet。
- 不写 agy 私有日志或 per-conversation SQLite；投影只读。

<!-- dedup-ref -->
Related: T1（`gap-agy-fork-edit-contract`）钉 1.5.30 契约；T2（`gap-agy-edit-first-message`）提供首条 detach 路径。本任务与其保持独立验收：T3 的 done 是真实 fork + reload 稳定的投影，不是空会话重置。

## Plan
1. 消费 T1 的 receipt：把 fork capability 与 `messageId` 映射写成一个小纯函数，缺 fork 时返回 unsupported。
2. 持久化：`schema.ts`/`migrations.ts` 加 `session_edit_fork_sources`；新增 repository；扩展 `sessionBindingService.replaceBinding` 在同一事务写 fork source 与 retirement。
3. ACP fork：`agy-acp-client.ts` 加 typed `session/fork`；新增 `agy-edit-fork.service.ts` 负责短生命周期 launch（profile/model/secret env）、fork、close；fake ACP 覆盖嵌套 `_meta`、`-32602`、超时。
4. anchor/rewind：`AgySessionsProvider.resolveEditAnchor` 泛化到上一轮；`rewindSession` 走 fork/rebind；首条 null 路径保持 T2 行为。
5. projection：`readAgySessionTranscript` 接受 prefix source，单 pass 合并父前缀与子行；usage 前缀累计；测试跨边界 turn/block/tool pairing、step 重启、父文件缺失。
6. 集成：经真实 gateway 的 `chat.edit-send` + fake ACP，验证 truncation → fork → 新 id 上 prompt；fork 失败无 prompt、无 truncation。
7. 更新 `provider-capabilities.service.ts` 注释与 `docs/proposals/agy-provider-integration.md` §10 的实现结论（仍保持 `supportsSessionForking:false`；这是内部编辑 fork，不是用户可见分支按钮）。

## AC
- [x] `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-edit-fork.test.ts` exits 0：非首条 anchor 触发一次 `session/fork`，参数含嵌套 `_meta` 与 `step-<prevStep>`；新 id 写入 binding；旧 id 进 `superseded_provider_sessions`；fork source 行与 binding 同事务；`-32602`/超时/profile 失败时旧 binding 原样保留且 run 不启动。— 已跑：8/8 pass，exit 0。
- [x] `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-transcript-projection.test.ts` exits 0：父前缀 + 子行按一个 transcript 渲染；继承消息的 id/anchor 稳定；跨 fork 边界的 turn/block key 与 tool call/output 配对正确；usage = 父前缀 + 子；父文件缺失或 step 非单调 fail closed。— 已跑：8/8 pass，exit 0。
- [x] `npx tsx --tsconfig server/tsconfig.json --test server/modules/websocket/tests/chat-edit-send.test.ts` exits 0：agy 非首条 edit 先发 `history_truncated`，再 fork 一次，随后在**新** provider id 上发送编辑后的 prompt；fork 失败时没有 prompt。— 已跑：19/19 pass，exit 0。
- [x] `grep -n "session_edit_fork_sources" server/modules/database/schema.ts server/modules/database/migrations.ts` exits 0，且迁移可重复执行（upgrade 一个旧库后表存在）。— grep exit 0；agy-edit-fork.test.ts 的 (8) 先 DROP 该表再连续跑两次 `runMigrations`，两次均 exit 0 且表存在。
- [x] 版本门用例：fake ACP 的 initialize 不广告 fork 时，agy 非首条 edit 返回 `EDIT_NOT_SUPPORTED`/as-new，且没有 `session/fork` 调用。— agy-edit-fork.test.ts (6) 断言 facet 返回 null 且 0 次 session/fork；chat-edit-send.test.ts 的版本门用例断言 `EDIT_NOT_SUPPORTED`、无 run、无 truncation、0 次 session/fork。
- [x] `npx tsc --noEmit -p server/tsconfig.json` exits 0。— 已跑：exit 0。
- [x] 负控制：父 transcript 被删除时 fetchHistory 返回可读错误而不是只显示新轮；重复 `chat.edit-send` 不产生第二次 fork（run registry 串行化或第二次 anchor 已不在旧 transcript）。— projection (5) 断言父文件缺失时 reader 与 fetchHistory 都拒绝并给出可读原因；chat-edit-send 的“重复 edit-send”用例断言第二次回 ANCHOR_NOT_FOUND 且 `session/fork` 仍为 1 次。

## DoD
在本机真实 `agy 1.5.30` 上，用 3 轮 marker 会话（ALPHA/BETA/GAMMA）经生产代码路径编辑第 2 轮：新 prompt 的追问只回忆 ALPHA + 新 marker，BETA/GAMMA 不在上下文；reload 后 `fetchHistory` 返回“前缀 + 新轮”，被编辑轮及其后消失；旧 conversation 在磁盘但已 retirement，不出现在侧栏，服务重启后不被重新索引；token usage 含父前缀。附 ACP log 的 `session/fork` + `session/prompt` 行、fork source 行、retirement 行、reload 前后的 transcript；不写 agy 私有日志/SQLite。

该轴仍暗,理由:Phase 2 新增一个 fork 服务、一个 repository 与一张表，并把 agy 编辑面接进既有 binding 事务，但没有改包/目录边界或跨模块依赖图，没有可比较的 archguard L_D/L_G 读数。

## Touches
- server/modules/providers/list/agy/acp/agy-acp-client.ts
- server/modules/providers/list/agy/host/agy-edit-fork.service.ts (new)
- server/modules/providers/list/agy/sessions/agy-sessions.provider.ts
- server/modules/providers/list/agy/sessions/agy-transcript-reader.ts
- server/modules/providers/list/agy/agy-token-usage.provider.ts
- server/modules/providers/services/provider-capabilities.service.ts
- server/modules/database/schema.ts
- server/modules/database/migrations.ts
- server/modules/database/session-binding.service.ts
- server/modules/database/repositories/sessions/session-binding.db.ts
- server/modules/database/repositories/sessions/session-edit-fork-sources.db.ts (new)
- server/modules/database/index.ts
- server/shared/types/interfaces.ts
- server/modules/providers/tests/agy-edit-fork.test.ts (new)
- server/modules/providers/tests/agy-transcript-projection.test.ts (new)
- server/modules/providers/tests/agy-edit-first-message.test.ts
- server/modules/websocket/tests/chat-edit-send.test.ts
- docs/proposals/agy-provider-integration.md
- scripts/suite-duration-baseline.tsv
- server/shared/tests/architecture-ratchet.baseline.json
- tasks/gap-agy-edit-fork-projection.md

## Evidence

### 1. 真实 agy 1.5.30 DoD 运行（隔离 HOME）

- 环境：真实 `agy --version` → `1.5.30`；gateway profile `tokyo-alpha`（`http://127.0.0.1:26510`，`wireProtocol:openai`），模型 `v4.1flash`；HOME 指向临时树 `/tmp/agy-dod-fork-unVj2S`（profile 文档与 secret 复制进去），真实 `~/.gemini/antigravity-cli` 未被写入。
- 三轮 marker（`ALPHAONE`/`BETATWO`/`GAMMATHREE`）全部 `stopReason=end_turn`，转写落盘。
- 编辑第 2 轮：`resolveEditAnchor(appSession, "agy-user-2")` → `{"found":true,"resumeThroughId":"step-0"}`。
- ACP log（客户端侧逐帧记录，secret 不在帧里）：
  - `session/prompt {"sessionId":"c4117ae4-…","prompt":[{"type":"text","text":"Reply with exactly ALPHAONE…"}]}`（BETA/GAMMA 同形）
  - `session/fork {"mcpServers":[],"sessionId":"c4117ae4-…","cwd":"/tmp/agy-dod-fork-…/workspace","_meta":{"jetbrains":{"air":{"fork":{"messageId":"step-0"}}}}}`
  - `session/close {"sessionId":"fbd6cc2c-…"}`
  - 随后 `session/load` 新 id + `session/set_model v4.1flash` + `session/prompt` 替换问题
- 换绑：`2307eaa2/beta run → 3c36ba7c…`（最终运行 `c4117ae4 → fbd6cc2c`），旧 id 进入 `superseded_provider_sessions`。
- fork source 行（最终运行）：`{"session_id":"32c809a6-…","parent_provider_session_id":"c4117ae4-…","parent_jsonl_path":"/tmp/…/brain/c4117ae4-…/.system_generated/logs/transcript_full.jsonl","fork_message_id":"step-0"}`。
- 替换轮回答：`ALPHAONE\n\nDELTAFOUR` —— 只回忆 ALPHA，BETA/GAMMA 不在上下文。
- reload `fetchHistory`：
  - user rows：`["Reply with exactly ALPHAONE…","In our conversation so far, … DELTAFOUR …"]`
  - assistant rows：`["ALPHAONE","ALPHAONE\n\nDELTAFOUR"]`
  - 被编辑轮（BETA）与其后的 GAMMA 不出现。
- token usage：投影读取 `sessionSpend.inputTokens=18982`，子 transcript 单独读取 `9604` ⇒ 父前缀已累计。
- 侧栏/重启：`AgySessionSynchronizer.synchronize()` 后旧 conversation 不存在；`closeConnection()` + `initializeDatabase()` + 再次 synchronize 后仍不存在。
- 边界：app 没有写 agy 私有日志或 per-conversation SQLite；投影只读父/子 `transcript_full.jsonl`。真实数据根未被修改（隔离 HOME）。

### 2. 相邻判据回归

- `agy-edit-fork` / `agy-transcript-projection` / `agy-edit-first-message` / `agy-read-facets` / `agy-token-usage` / `agy-transcript-origin` / `agy-transcript-thinking` / `agy-turn-segments` / `agy-interrupted-tool` / `provider-capability-truth-drift`：68/68 pass。
- `agy-contract` / `agy-profile-session-rebind` / `agy-session-profile-binding` / `chat-edit-preparation` / `session-edit-continuity` / `sessions.db.integration` / `sessions-provider-mapping`：71/71 pass。
- `architecture-ratchet` / `server-import-cycle-budget` / `resident-legacy-path-ratchet` / `cloudpit-goal-exit-gate` / `quay-test-script`：全部 pass。新测试文件已补 `scripts/suite-duration-baseline.tsv`（覆盖率 537/596 = 90.10%）；`host↔sessions` SCC 已通过把 transcript 路径字面量留在 host 叶子打破；`migrations.ts 1423→1430` 与 `server/shared/types/interfaces.ts 837→843` 以 RECORDED CHANGE 记录。

## Blocker

**2026-12-12T17:36:25.650Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=merge-develop: Auto-merging server/shared/tests/architecture-ratchet.baseline.json
CONFLICT (content): Merge conflict in server/shared/tests/architecture-ratchet.baseline.json
Automatic merge failed; fix conflicts and then commit the result.
- run_id：wk-prod-anchor
- session_id：a91cc307-1a1b-4eac-94fc-2adaef9f2e31
