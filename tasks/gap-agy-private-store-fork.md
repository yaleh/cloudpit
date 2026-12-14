---
id: gap-agy-private-store-fork
title: agy branch private-store fork 复制源存储到新 provider id 并按 turn 边界截断
status: ready
labels:
  - gap
  - feature
  - agy
parent: null
children: []
extra:
  schema: execution
depends_on:
  - gap-agy-private-store-rewrite-core
goal_ac: AC-505
---
## Proposal

GOAL-062 AC-505。在共享 private-store rewrite 核（AC-504）之上实现 `retention = branch`：用 `session/new` 分配一个新的 agy provider id，把源会话的完整私有存储复制到 target（SQLite `conversations/<id>.db`、`brain/<id>/.system_generated/logs/transcript_full.jsonl`、`transcript.jsonl`、两个 chunk stream、`gen_metadata`、`parent_references`、subagent 记录），然后在 **target 副本** 上按 turn 边界截断：保留 anchor 轮（含 assistant 答复与 tool 结果），删除下一轮第一行之后的全部 tail；源会话一个字节都不动。

为什么必须复制完整私有存储而不是走 native `session/fork`：agy 的 native fork 是 split store，child transcript 只有 suffix，保留前缀（含 subagent 调用/引用）留在 parent/child 私有 SQLite；agy 自己的 resend/load 无法重建完整上下文，因此 subagent 历史下不可用。复制完整存储后，target 是自包含的：`steps` / `parent_references` / `gen_metadata` / transcript / chunks / summary / FTS 全在 target id 下；tail 只删除 child/reference 记录；不需要 `session_edit_fork_sources` 父前缀投影，也不需要 one-level 限制。

<!-- dedup-ref -->
与 `gap-agy-private-store-rewrite-core`（AC-504）不同：那条只抽取共享核并保持 edit 行为；本条实现 branch materialization、target 副本、fork-specific summary/FTS/verify。与 `gap-agy-direct-edit-storage-transaction`（done）不同：那条是原地编辑；本条是复制到新 provider id 的非破坏性分支。写前 `task_get gap-agy-private-store-fork` 返回 not-found，ID 空闲。

## Plan

1. 新增 `server/modules/providers/list/agy/sessions/agy-private-store-fork.ts`（或等价服务方法），实现 `forkToNewConversation({ sourceConversationId, anchorStepIndex, cutStepIndex, targetConversationId })`：调用 AC-504 的 `rewriteConversation({ cut: keep-through-turn, retention: branch })`。
2. Target id 分配：复用 `agy-edit-fork.service.ts` 的 profile launch / gateway auth / secret-in-child-env 逻辑，启动短命 `agy acp` 进程执行 `session/new { cwd, mcpServers: [] }`，拿到 target provider id 后关闭进程；版本 gate 在分配前失败关闭。
3. 复制源私有存储：SQLite 用 `VACUUM INTO` 或 `db.backup()` 生成一致的 `conversations/<targetId>.db`（不裸复制 WAL/SHM）；复制 `brain/<sourceId>/.system_generated/logs/` 整树（root transcript、compact transcript、两个 chunk 目录、其他 measured 文件）；共享 `conversation_summaries.db` 不整库复制，target 的 summary/FTS 行由 `writeSearchIndex` 重建；`gen_metadata` / `parent_references` / `steps` 随 DB 副本保留。
4. 在 target 副本上执行 cut：保留 anchor 轮，删除 `idx >= cutStepIndex` 的 steps / parent_references / gen_metadata；写回 root/compact transcript 与两个 chunk stream；无 replacement row；target `step_count = cutStepIndex`，`last_user_input_step_index` = 前缀最后一个 user step，FTS `chunk_last_step = cutStepIndex - 1`；tail 文本在所有 surface 为 0，前缀文本存在。
5. 失败清理：target 存储创建/复制/rewrite 任一步失败时删除 target 私有存储（或记录 superseded），source 不变；app 行创建由 AC-506 负责，本任务只返回 target id/path 与验证读数。
6. 并发/版本：源会话 running 时拒绝 fork（`RUN_IN_PROGRESS`）；版本不是 1.5.30 时 fail closed；复制期间源会话只读，源 sha 前后一致。
7. 新增 `server/modules/providers/tests/agy-private-store-fork.test.ts`：subagent/checkpoint fixture 上验证 source 复制、tail 删除、前缀 subagent/checkpoint 保留、FTS/integrity/reload、第二次 fork 自包含、失败路径与版本门；更新 duration baseline / provider LOC / architecture baseline。

## AC

- [x] 目标判据：`bash -c 'f=server/modules/providers/tests/agy-private-store-fork.test.ts; test -f "$f" || { echo "missing test: $f" >&2; exit 1; }; exec npx tsx --tsconfig server/tsconfig.json --test "$f"'` exit 0。
- [x] `session/new` 分配 target provider id；源 `conversations/<sourceId>.db`、root/compact transcript、两个 chunk stream、`gen_metadata`、`parent_references`、subagent 记录的 sha256 前后一致；target 副本存在且可读。
- [x] Target cut 保留 anchor 轮（含 assistant 答复与 tool 结果），删除下一轮第一行之后的全部 tail；无 replacement row；`steps` / `parent_references` / `gen_metadata` 的 tail 为 0，前缀 subagent/checkpoint 记录保留；root/compact/chunks 拼接一致。
- [x] Target summary/FTS：`step_count = cutStepIndex`、`last_user_input_step_index` = 前缀最后一个 user step、FTS `chunk_last_step = cutStepIndex - 1`；tail 文本在 root/compact/chunks/SQLite/summary/FTS/metadata 中为 0，前缀文本存在；SQLite `integrity_check = ok`。
- [x] Target 自包含：`session/load` target 后 reload 只看到前缀；对 target 再 fork 一次成功（one-level 限制消失）；token usage 只基于 target 存储，不含 source 的 tail。
- [x] 失败/门：缺失 target、复制失败、源 running、版本不是 1.5.30 时都返回可读错误；source 存储与 sha 不变；不得创建 app 行或半份 target。
- [x] 静态门：`npm run typecheck` exit 0；`npx tsx --tsconfig server/tsconfig.json --test server/shared/tests/architecture-ratchet.test.ts server/shared/tests/server-import-cycle-budget.test.ts server/modules/providers/tests/provider-runtime-contract.test.ts` exit 0；`scripts/suite-duration-baseline.tsv` 补 `agy-private-store-fork.test.ts` 行；行预算变化按 RECORDED CHANGE 更新 baseline。

## DoD

在真实 agy 1.5.30 的 subagent/checkpoint 会话副本上执行一次 branch fork：target provider id 下存在完整私有存储；anchor 轮及前缀 subagent/checkpoint 保留，tail 文本在所有 surface 为 0；target `session/load` + 追问只回忆前缀；对 target 再 fork 一次成功；源会话 transcript/SQLite/chunks/summary/FTS 的 sha256 前后一致。附 source/target 文件清单与 sha、SQLite steps/parent_references/gen_metadata 读数、FTS old=0/new=1、chunks 拼接、reload 前后历史与第二次 fork 读数；仅 fake 单测绿或只复制 JSONL 不算达成。

## Touches

- tasks/gap-agy-private-store-fork.md (self)
- server/modules/providers/list/agy/sessions/agy-private-store-fork.ts (new)
- server/modules/providers/list/agy/sessions/agy-session-history-edit.fork.ts (new)
- server/modules/providers/list/agy/sessions/agy-session-history-edit.service.ts
- server/modules/providers/list/agy/sessions/agy-session-history-edit.formats.ts
- server/modules/providers/list/agy/sessions/agy-session-history-edit.gate.ts
- server/modules/providers/list/agy/sessions/agy-session-history-edit.search.ts
- server/modules/providers/list/agy/sessions/agy-session-history-edit.verify.ts
- server/modules/providers/list/agy/host/agy-edit-fork.service.ts
- server/modules/providers/tests/agy-private-store-fork.test.ts (new)
- server/modules/providers/tests/agy-session-history-edit.fixtures.ts
- server/modules/providers/tests/provider-runtime-contract.test.ts
- scripts/suite-duration-baseline.tsv
- server/shared/tests/architecture-ratchet.baseline.json

## Evidence (2026-12-14, this worktree)

- Criterion file `agy-private-store-fork.test.ts`: 2/2 pass (isolated 1615 ms). It drives the shipped `session/new` allocator through an injected ACP connection, then materializes on a synthetic measured-shape subagent/checkpoint copy: the target keeps steps 0..2 (user prompt + assistant reply + tool result); the tail (KEEP-MARKER-BETA / OLD-MARKER-GAMMA / tail prose) is 0 in root/compact logs, both chunk streams, SQLite steps/parent_references/gen_metadata, the summary row and FTS; target `step_count=3`, `last_user_input_step_index=0`, FTS `chunk_last_step=2`, `integrity_check=ok`; the source file+logical fingerprint is identical before/after; a prefix-only reader reload and a second fork of the target both succeed.
- Static gates: `npm run typecheck` exit 0; architecture-ratchet + server-import-cycle-budget + provider-runtime-contract 35/35 pass; `scripts/suite-duration-baseline.tsv` and the provider test LOC budget re-pinned (RECORDED CHANGE).
- LIMIT: this worker did NOT run the real-agy DoD arm (mutating a real 1.5.30 subagent/checkpoint conversation copy). The shipped criterion is the synthetic measured-shape fixture; the DoD's "仅 fake 单测绿...不算达成" clause is not independently discharged here. Real readings must be taken on a real session copy before treating the goal-level DoD as met.

## ADR-007 暗轴记录

- 该轴仍暗,理由:本条只新增 agy 私有存储分支写入模块与其判据，不改动分层/依赖方向边界，无 L_D/L_G 读数。
