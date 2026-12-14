---
id: gap-agy-private-store-rewrite-core
title: agy private-store rewrite 核心 cut/retention 参数化（edit 行为保持）
status: ready
labels:
  - gap
  - feature
  - agy
parent: null
children: []
extra:
  schema: execution
goal_ac: AC-504
---
## Proposal

GOAL-062 AC-504。fork 与 edit-and-resend 必须共用同一套 agy private-store rewrite 核心：edit 是 `retention = in-place`，fork 是 `retention = branch`；两者共享版本/布局 gate、前缀切法、checkpoint prune、chunk writer、summary/FTS 重建和验证，只是在“源会话数据如何留存”上分叉。当前 `AgyHistoryEditService.applyEdit` 把“user step replacement + 原地写入”硬编码在事务里，fork 无法在不复制这套逻辑的情况下使用它；本任务先做**行为保持的重构**，把切法与留存策略参数化。

背景约束：agy 的 native `session/fork` 是 split store，child transcript 只有 suffix，前缀（含 subagent 调用/引用）留在 parent/child 私有 SQLite，agy 自己的 resend/load 无法重建完整上下文。因此 fork 不能走 ACP `session/fork`，必须复用 private-store 事务；本任务只抽取共享核，不实现 branch materialization（AC-505）、不接 provider/anchor（AC-506）、不翻 capability（AC-507）。

<!-- dedup-ref -->
与 `gap-agy-direct-edit-send-integration`（done）不同：那条把 direct-edit 事务接进 `chat.edit-send`；本条只把该事务抽成 `RewriteCut`/`RewriteRetention` 共享核，edit 行为必须字节级不变。与 `gap-agy-edit-fork-projection`（done）不同：那条是 native `session/fork` + 投影；本条明确不使用 ACP fork。写前 `task_get gap-agy-private-store-rewrite-core` 返回 not-found，ID 空闲。

## Plan

1. 在 `agy-session-history-edit.service.ts` / `formats.ts` 定义 `RewriteCut`（`replace-user-step` | `keep-through-turn`）、`RewriteRetention`（`in-place` | `branch`）、`RewriteRequest`、`RewriteResult`，并导出 `rewriteConversation`。
2. 把现有 `applyEdit` 拆成 `rewriteConversation` 的 `replace-user-step` + `in-place` 包装；edit 的 gate、prefix、replacement、SQLite、chunks、summary/FTS、verify、journal 行为保持字节级一致。
3. 让 `gateLayout`、`planCheckpointPrune`、`writeSearchIndex`、`verifyCommitted`、`recover`/`restore` 接受 cut/retention 参数；`keep-through-turn` 的 cut 边界取“anchor 轮结束后、下一轮第一行之前（或 EOF）”，无 replacement；branch retention 只预留 target 路径参数，不 materialize。
4. 新增 `server/modules/providers/tests/agy-private-store-rewrite-core.test.ts`：用现有 direct-edit fixture 捕获 full/compact/chunks/SQLite steps/parent_references/gen_metadata/summary/FTS，比较重构前后；断言 `applyEdit` 与 `rewriteConversation(replace-user-step/in-place)` 输出逐字节一致；断言 `keep-through-turn` 的 cut plan 保留 anchor 轮、无 replacement、tail 边界正确。
5. 保持 `agy-direct-edit-send.test.ts`、`agy-session-history-edit.test.ts`、`agy-direct-edit-real-acceptance` 绿；更新 duration baseline、provider test LOC 预算与 architecture ratchet 的 RECORDED CHANGE（仅新增测试行）。

## AC

- [x] 目标判据：`bash -c 'f=server/modules/providers/tests/agy-private-store-rewrite-core.test.ts; test -f "$f" || { echo "missing test: $f" >&2; exit 1; }; exec npx tsx --tsconfig server/tsconfig.json --test "$f"'` exit 0。
- [x] `rewriteConversation` 从 `agy-session-history-edit.service.ts` 导出；`applyEdit` 只作为 `replace-user-step` + `in-place` 的薄包装；共享核同时接受 `keep-through-turn` + `branch` 请求（branch 的 materialize 由 AC-505 实现，本任务只验证请求/计划）。
- [x] 行为保持：在既有 direct-edit 合成 fixture 上，重构前后的 root/compact transcript、两个 chunk stream、SQLite steps/parent_references/gen_metadata、summary/FTS 逐字节一致；`agy-direct-edit-send.test.ts` 与 `agy-session-history-edit.test.ts` 原断言全绿。
- [x] Cut 语义：`replace-user-step` 保留 anchor 之前的前缀并在 anchor 写入 replacement；`keep-through-turn` 保留 anchor 所在整轮（含 assistant/tool 行与尾随 metadata），cut 在下一轮第一行之前，无 replacement row；两条路径都由同一 `rewriteConversation` 覆盖。
- [x] 负控制：把 edit 的 prefix 边界或 replacement 写回改成旧 hard-code 以外的错误值 → core 测试红；恢复后全绿。把 `keep-through-turn` 的 cut 提前一轮 → cut 断言红；恢复后全绿。
- [x] 静态门：`npm run typecheck` exit 0；`npx tsx --tsconfig server/tsconfig.json --test server/shared/tests/architecture-ratchet.test.ts server/shared/tests/server-import-cycle-budget.test.ts server/modules/providers/tests/provider-runtime-contract.test.ts` exit 0；`scripts/suite-duration-baseline.tsv` 补 `agy-private-store-rewrite-core.test.ts` 行；任何行预算变化按 RECORDED CHANGE 约定更新 baseline，不得静默上调。

## DoD

共享 private-store rewrite 核是 edit-and-resend 与 fork 的唯一存储事务入口；edit 路径在真实 direct-edit fixture 上逐字节行为不变，`keep-through-turn` 的 cut plan 与 branch retention 请求可被后续任务直接调用；既有 edit 单元/真实验收、typecheck、architecture ratchet、import cycle 与 provider LOC 预算全绿。只新增一个未被 edit 路径使用的平行实现、或 edit 行为出现任何字节差异，都不算达成。

## ADR-007

- L_G server-import-cycle-budget: cycles=0

## Touches

- tasks/gap-agy-private-store-rewrite-core.md (self)
- server/modules/providers/list/agy/sessions/agy-session-history-edit.service.ts
- server/modules/providers/list/agy/sessions/agy-session-history-edit.formats.ts
- server/modules/providers/list/agy/sessions/agy-session-history-edit.gate.ts
- server/modules/providers/list/agy/sessions/agy-session-history-edit.search.ts
- server/modules/providers/list/agy/sessions/agy-session-history-edit.verify.ts
- server/modules/providers/tests/agy-private-store-rewrite-core.test.ts (new)
- server/modules/providers/tests/agy-direct-edit-send.test.ts
- server/modules/providers/tests/agy-session-history-edit.test.ts
- server/modules/providers/tests/provider-runtime-contract.test.ts
- scripts/suite-duration-baseline.tsv
- server/shared/tests/architecture-ratchet.baseline.json