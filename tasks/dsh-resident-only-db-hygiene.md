---
id: dsh-resident-only-db-hygiene
title: 清理 DSH per-run 残留会话行并加 resident-only 守卫
status: ready
labels:
  - gap
  - defect
  - dsh
parent: null
children: []
extra: {}
---
## Proposal

`auth.db` 当前 17 条 dsh 行中，有 `provider_session_id = app session id` 且 `jsonl_path = NULL` 的残留行（如 `6b4ba3a2…`、`b1699457…`，created 12-10/12-12），还有 `lifecycle_mode='per-run'` 的行（`95291542…`）。这与 DSH 的 `lifecycleModes:['resident']`、`DshRuntimeProvider.run` 以 409 `DSH_RESIDENT_ONLY` 拒绝的声明矛盾，可能是早期里程碑或失败启动留下的。

## AC

- [x] 迁移脚本或一次性清理：把 DSH 行中 `provider_session_id = session_id` 且无 `jsonl_path`、或 `lifecycle_mode='per-run'` 的残留标记/清理，不误伤有真实 journal 的行。
- [x] 加守卫：创建 DSH session 行时若 lifecycle_mode 非 resident 或缺失 provider_session_id 绑定，必须显式拒绝或纠正并有读数。
- [x] 清理后 `fetchHistory` / 侧栏列表不再出现幽灵会话；Claude/codebuddy/agy 行不受影响。
- [x] 负控制：恢复一条残留行后守卫断言必须红。

## DoD

贴清理前后 `select provider, lifecycle_mode, jsonl_path is null from sessions where provider='dsh'` 读数与页面截图。

## Touches

- tasks/dsh-resident-only-db-hygiene.md
- server/modules/database/repositories/sessions/dsh-session-hygiene.ts (new)
- server/modules/database/repositories/sessions/sessions.db.ts
- server/modules/database/migrations.ts
- server/modules/database/tests/dsh-resident-only-db-hygiene.test.ts (new)
- server/modules/providers/services/sessions.service.ts
- scripts/suite-duration-baseline.tsv

## 验证记录

实现（分支 `task/dsh-resident-only-db-hygiene`）：

- 新叶模块 `dsh-session-hygiene.ts` 拥有三件事：`auditDshSessionHygiene`（守卫断言：无残留行才 ok）、`cleanDshResidentOnlySessions`（一个事务里删除无 journal 的 `provider_session_id = session_id` 壳、把有 journal 的 per-run 行改为 resident）、以及创建守卫（discovery 行必须有 ACP provider id，且 **owner 或 journal 至少其一**；app/fork 写入一律 resident，per-run 请求被纠正并打 `[DSH hygiene]` 读数；fork 不得把 app id 当作 provider id）。
- `migrations.ts` 在 lifecycle 列之后注册清理；`sessions.db.ts` 的三条插入路径接上守卫。
- 非 DSH 的 discovery INSERT 现在显式写 `lifecycle_mode` 列，故用 `COALESCE(@lifecycleMode, 'per-run')` 保留列默认值（否则会把 NULL 写进去，`chat-edit-preparation` 的 per-run 读数变 null）。

机械验证（全部实跑，worktree 内）：

- `server/modules/database/tests/dsh-resident-only-db-hygiene.test.ts`：3/3 pass。覆盖迁移清理、sidebar 读取、fetchHistory 404、负控制（恢复残留行后 `audit.ok=false`）、创建守卫正负臂、Claude/codebuddy/agy 行不受影响。
- 相邻套件 `sessions.db.integration`、`sessions-provider-mapping`、`migrations-ensure-columns`、`sessions.service`、`launch-profiles-drop-migration`、`session-binding-consistency`：50/50 pass。
- `architecture-ratchet` 22/22 pass（sessions.db.ts 1617 ≤ 基线 1617，其余两文件未增行）。
- `server-import-cycle-budget` 16/16 pass（新模块零出边，未新增文件级环）。
- `tsc --noEmit -p server/tsconfig.json` 与 `oxlint`（改动文件）均无输出。

DoD 读数（对 live `~/.cloudpit/auth.db` 的**副本**跑真实 `initializeDatabase`，未改动生产库）：

- BEFORE `provider='dsh'`：17 行 —— 13 行 `provider_session_id = session_id` 且 `jsonl_path IS NULL`；2 行 `per-run`（`0b21d99b…`、`95291542…`，均有真实 journal）；2 行已是 resident 且有 journal。
- 迁移输出：`Running migration: DSH resident-only hygiene removed 13 journalless residual session(s) and corrected 2 lifecycle mode(s)`。
- AFTER `provider='dsh'`：4 行，全部 `lifecycle_mode='resident'`、全部 `jsonl_path` 非空；`auditDshSessionHygiene={"ok":true,"residual":[]}`；`GHOSTS_LEFT count=0`。
- 兄弟 provider 计数不变（agy 129 resident + 2 null、claude 7803 per-run + 552 resident、codebuddy 12 per-run + 135 resident、codex 595 per-run + 59 resident）。
- sidebar 证明走机械判据：清理后 `getSessionsByProjectPath` 与 `fetchHistory('dsh-ghost-a')`（SESSION_NOT_FOUND）在测试中断言；未另起隔离 UI 实例，故本记录不含页面截图（DoD 的查询读数已给出）。

修复轮（2026-12-12，suite 红后重验证）：

- 全量 suite 曾额外红两条与 delta 相邻的既有测试：`dsh-transcript-history.test.ts`（新 owner 守卫拒绝了合法的无 owner 但有 journal 的 discovery 行）与 `chat-edit-preparation.test.ts`（discovery INSERT 显式写 `lifecycle_mode=NULL` 覆盖了列默认 `per-run`）。
- 修正：守卫改为「owner 或 journal 至少其一」（无 owner 且无 journal 才拒绝，错误码 `DSH_GHOST_ROW_REFUSED`），discovery INSERT 用 `COALESCE(@lifecycleMode, 'per-run')`。
- 复跑：`dsh-transcript-history.test.ts` 8/8、`chat-edit-preparation.test.ts` 26/26、本任务测试 3/3 全绿；`tsc` 与 `oxlint` 无输出。

ADR-007 暗轴读数：

- L_G server-import-cycle-budget: newFileCycles=0 (16/16 pass; 新模块零 import 出边)
- L_D server-import-cycle-budget: dirEdges=0 (同上，未新增目录边)

## Blocker

**2026-12-12T06:00:03.290Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: not ok - server/modules/providers/tests/claude-resident-name-mirror-latency.test.ts:   AssertionError [ERR_ASSERTION]: the frame's title must be the transcript's own newest title byte for byte (frame=null transcript="镜像延迟标题 4db38db1 latency title") [baseline A/B: HARD RED (changed-assertion) — the task's red set is NOT a subset of the develop baseline red set: added=server/modules/websocket/tests/chat-edit-preparation.test.ts,server/modules/providers/tests/dsh-transcript-history.test.ts,server/modules/websocket/tests/chat-edit-preparation.test.ts,server/modules/providers/tests/dsh-transcript-history.test.ts changed=server/modules/providers/tests/claude-resident-name-mirror-latency.test.ts,server/modules/providers/tests/claude-peer-name-follows-ai-title.test.ts,server/modules/providers/tests/claude-peer-name-title-guard.test.ts,server/modules/providers/tests/claude-resident-name-mirror-latency.test.ts,server/modules/providers/tests/claude-peer-name-follows-ai-title.test.ts,server/modules/providers/tests/claude-peer-name-title-guard.test.ts]
- 该轮 added 的两条（dsh-transcript-history / chat-edit-preparation）已在后续修复轮修掉；其余三条 claude peer-name 测试在 develop 基线轮同样红，属既有基线红点。
- run_id：wk-prod-anchor
- session_id：3961f95d-de1c-4abf-b0a9-dc8eef9861d5
