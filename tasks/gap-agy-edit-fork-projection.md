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
- tasks/gap-agy-edit-fork-projection.md
