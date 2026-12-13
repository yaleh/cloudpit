---
id: gap-temporary-projects-cleanup-center
title: 清理中心：Temporary 项目分组 + 手动 Hide/Ignore + 批量会话清理（同批 sync 排除与测试 HOME 隔离）
status: ready
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
---
## Proposal

**实测基线（2026-12-13，live :3001，立案时读数）**：Projects 1,285 个 active 项目，`/api/projects` 响应 805 KB / 约 2.5 s；其中 1,229 个是临时项目（709 `/var/tmp/quay-suite-tmp-*`、313 其它 `/tmp/*`、144 `/tmp/x3wt/*`、63 `quay-worktrees`），1,198 个目录已不存在，1,072 个只有 1 条会话。Conversations 可见 2,627 条，1,505 条属于临时项目，894 条 Untitled，928 条超过 30 天。234 条可见会话来自 CodeBuddy 测试夹具 `gate-project`；大量 Codex 测试转写实际写在真实 `/home/yale/.codex/sessions/**`，因此 live watcher 会持续把这些临时项目重新索引回来。

**人的决定（2026-12-13）**：
1. 默认动作是 **Hide/Ignore**，不是永久删除；永久删除是二次确认的次按钮。
2. 入口放在**侧栏扫帚 + Temporary 分组**，不只放 Settings。
3. **只做手动清理**；本轮不做自动 TTL / 自动删除策略。
4. **测试 HOME 隔离与 sync 排除同批做**：sync 排除是本仓库的防线；quay suite 的 HOME/CODEX_HOME/CLAUDE_CONFIG_DIR 隔离作为配套跨仓库任务在同一批次启动并记录 id。

**方案**：
- 给 projects 行增加持久的 `hidden_by_user` / `hidden_at`，语义是“用户明确隐藏，sync 永不翻转”，与现有可被 sync 复活的 `isArchived` 分开。
- `/api/projects` 每行增加 `ephemeralKind`（`tmp` / `var-tmp` / `baseline-worktree` / null）与 `dirMissing`（目录是否存在），复用并扩展 `server/shared/utils/workspace.ts` 的 `isEphemeralProjectPath`（补 `/var/tmp`）。
- Sidebar Projects 增加默认折叠的 Temporary 分组，显示数量与 missing-on-disk 数量；侧栏头部加扫帚按钮打开 Cleanup Center。
- Cleanup Center 是规则驱动：规则卡片 → 去重后的 preview（项目/会话/转写文件/字节数/跳过项）→ Hide 或 Delete 后台 job（进度、取消、逐项结果）。规则包括：目录已不存在、临时路径、空项目、Untitled >30 天（默认不勾选）、归档 >30 天。
- Conversations 增加 facet：Untitled / Temporary projects / Older than 30d / provider / project；支持“全选当前筛选结果”（服务端 selection token，不是只选已加载的 40 条），批量 Archive / Delete。
- sync 入口按 `isEphemeralProjectPath` 跳过索引；配置默认开启，隔离/e2e 实例可显式关闭。已有行不自动删除，交给手动清理。
- 本仓库所有会 spawn provider CLI 的 e2e / 隔离实例入口显式设置隔离的 `HOME`、`CODEX_HOME`、`CLAUDE_CONFIG_DIR`、`XDG_*`；加一个 preflight 判据防止回归。quay suite 的同类修复由配套 quay 任务承担。

**非目标**：不做自动策略；不默认删除 Untitled；不把 starred / running / resident 会话纳入默认候选；不新增 MCP 工具面；不做跨工作区批量删除。

<!-- dedup-ref -->
与 `resident-restore-window-project-priority`（done）相关但不重复：那条只改 resident-restore 候选排序并新增 `isEphemeralProjectPath`；本条复用该 predicate 做项目/会话清理交互与 sync 排除。与 `gap-cloudcli-per-run-session-delete-ttl-interface`（done）相关但不重复：那条记录 MCP 面缺少删除工具并明确不采纳自动 TTL；本条的删除走既有 HTTP/服务层路径，且明确不做自动策略。

## Plan

1. **数据模型与分类**：`projects` 增 `hidden_by_user`（0/1）与 `hidden_at`；迁移与 schema 同步；`projectsDb.createProjectPath` 的 UPSERT 不得重置隐藏标志；`getProjectsWithSessions` / `getRecentSessionsPage` 过滤隐藏项目；`/api/projects` 增加 `ephemeralKind` / `dirMissing`。扩展 `isEphemeralProjectPath` 覆盖 `/var/tmp`，但 `/data/.../*-worktrees` 不按名字判临时。
2. **服务端清理 API**：新增 `GET /api/maintenance/projects/summary`、`POST /api/maintenance/projects/preview`、`POST /api/maintenance/projects/jobs`；preview 按 project_path 去重并返回 `selectionToken`、项目/会话/文件/字节数、skipped（starred/running）；job 支持 `mode: hide|delete`、分块执行、进度、取消、逐项错误。项目删除复用 `deleteOrArchiveProject(force=true)`；会话批量归档/删除复用 `deleteOrArchiveSessionById`，并补服务端 running/resident 守卫。
3. **客户端入口**：`SidebarHeader.tsx` 加扫帚按钮；新增 `CleanupCenter.tsx` + `useCleanupCandidates.ts`；`SidebarProjectList.tsx` 接入新 `TemporaryProjectsGroup.tsx`（默认折叠、计数、Review）；`SidebarRecentConversations.tsx` 加 facet 与批量选择栏；`clientCore.ts` 加对应 API 方法。
4. **Conversations 批量**：selection token 由服务端生成，表示“当前 facet 命中的全部会话”；批量动作只接受 token 或显式 id 列表；running / resident 默认跳过并显示原因。
5. **sync 排除**：在 `session-synchronizer.service.ts` 和 provider 同步入口按 `isEphemeralProjectPath` + 配置 `SESSION_INDEX_IGNORE_EPHEMERAL_PATHS`（默认 true）跳过新转写的索引，且不创建 project 行；隔离/e2e 可设 false。已有“目录已不存在”行由手动清理处理。
6. **测试 HOME 隔离**：审计并修正本仓库 `scripts/acceptance-instance.mjs`、`scripts/mcp-smoke.mjs`、`scripts/isolated-instance.sh`、`e2e/**`、`playwright.config.ts` 中 spawn provider 的 env，确保临时项目不会写真实 `~/.codex` / `~/.claude`；新增 preflight 判据。配套 quay 任务在同一批次立案，id 写入 Evidence。
7. **验收**：在隔离实例（独立 DATABASE_PATH/HOME）seed 临时项目与会话，用 MCP 浏览器走完整流程；记录 before/after 计数、Hide 后刷新+sync 仍隐藏、Delete 后转写文件消失、job 日志与跳过项。

## AC

- [x] `/api/projects` 返回 `ephemeralKind` 与 `dirMissing`；`server/modules/projects/tests/project-maintenance.service.test.ts` 通过，断言 `/tmp`、`/var/tmp`、`.baseline-*`、`/data/.../worktrees`、真实项目的分类结果。
- [x] `hidden_by_user` 不被 `projectsDb.createProjectPath` 重置；`server/modules/database/tests/projects-ignore-flag.integration.test.ts` 通过：先 hide，再模拟一次会话 upsert/sync，项目仍不出现在 active 列表。
- [x] preview 接口按 project_path 去重并返回项目/会话/文件/字节数与 skipped；`server/modules/projects/tests/project-maintenance.routes.test.ts` 通过。
- [x] Hide job 只写隐藏标志、不删转写；Delete job 删除 `jsonl_path` 与 superseded 转写；同一 route test 覆盖隐藏与删除两条臂，且 starred/running 默认跳过。
- [x] 会话批量动作支持 selection token（当前 facet 全量）与显式 id 列表；running/resident 会话默认跳过；`server/modules/providers/tests/bulk-session-maintenance.test.ts` 通过。
- [x] Sidebar Projects 渲染默认折叠的 Temporary 分组并显示 `N · M missing on disk`；`src/modules/sidebar/tests/temporaryProjectsGroup.test.tsx` 通过。
- [x] 扫帚入口打开 Cleanup Center，未 preview 不出现可执行的永久删除；`src/modules/sidebar/tests/cleanupCenter.test.tsx` 通过。
- [x] Conversations facet（Untitled / Temporary / Older than 30d / provider / project）与“全选当前筛选结果”可用；`src/modules/sidebar/tests/recentConversationsBulk.test.tsx` 通过。
- [x] sync 排除臂：构造 `/tmp` 与 `/var/tmp` 转写，默认配置下 `synchronizeSessions()` 不创建 session/project 行；关闭配置后可以索引；`server/modules/providers/tests/session-synchronizer-exclusions.test.ts` 通过。
- [x] 本仓库 provider-spawning 入口的隔离 env preflight 判据通过：临时项目运行时 `HOME`、`CODEX_HOME`、`CLAUDE_CONFIG_DIR` 不指向真实用户主目录。
- [x] `npm run typecheck` exit 0；上述定向测试全绿；`server/shared/tests/architecture-ratchet.test.ts` 与 `server/shared/tests/server-import-cycle-budget.test.ts` 全绿；新增测试文件已登记 `scripts/suite-duration-baseline.tsv`；基线文件若有增长必须在同一提交以 RECORDED CHANGE 记录。
- [x] 浏览器验收到位：隔离实例中执行 Hide 后刷新页面并触发一次 sync，Temporary 计数不回升；执行 Delete 的小样本转写文件确实从磁盘消失。

## DoD

真实对象是**隔离的 Cloudpit 实例 + 真实浏览器**，不是单测：用独立 `DATABASE_PATH` / `HOME` / `CODEX_HOME` / `CLAUDE_CONFIG_DIR` 启动，seed 至少 2 个临时项目（一个目录存在、一个目录已删除）和 3 条会话（其中 1 条 Untitled、1 条 running 或 resident 标记）。通过侧栏扫帚打开 Cleanup Center，先 preview，确认计数与去重结果，再执行 Hide：刷新页面、触发一次 sync 后这些项目仍不出现在 active 列表，Temporary 计数不回升。随后对其中一个小样本执行 Delete（显式确认），确认 database 行、`jsonl_path` 与 superseded 转写都被删除，job 日志列出删除/跳过/失败项。把 before/after 计数、Cleanup Center 的 preview 与 job 结果、浏览器截图/DOM 读数贴进 Evidence。

配套 quay 任务的 id 与状态必须记录在 Evidence；同一批次未启动或未记录则本任务不算完成。若配套任务尚未落地，后来者必须能从 Evidence 直接看到剩余工作，而不是靠会话记忆。

## Evidence

**实现提交**：`d5c2fae0c`（功能）与 `c96dc5f9b`（sync 排除的作用域收窄 + ratchet 基线重录），worktree `/data/home/yale/work/claudecodeui-worktrees/gap-temporary-projects-cleanup-center`，分支 `task/gap-temporary-projects-cleanup-center`。

**配套 quay 任务**：`gap-suite-child-provider-home-isolation`（workspace `/data/home/yale/work/quay`，status `ready`（promotion-driver 机械晋升；立案时 `todo`），shape `execution`；2026-12-13 20:36 立案，commit `c9d252c33`）。职责：full-suite-runner 在 per-run `/tmp/quay-run-<id>/home` 下设置 `HOME` / `CODEX_HOME` / `CLAUDE_CONFIG_DIR` / `XDG_*`，只读播种 provider 凭据，默认 `QUAY_SUITE_HOME_MODE=isolated`，`inherit` 为逃生舱。本条是它的 claudecodeui 侧消费者（清理交互 + sync 排除 + 目标仓测试 env 审计）。剩余工作以该任务 body 为准，不依赖会话记忆；本次误建的重复任务 `gap-quay-suite-provider-home-isolation` 已置 `superseded`。本条完成不代表配套任务完成（它仍为 `ready`，未落地）。

**定向测试（2026-12-13，worktree 内 `npx tsx --tsconfig server/tsconfig.json --import ./scripts/undici-blocked-ports-preload.mjs --test <files>`）**：9/9 通过 —— `project-maintenance.service.test.ts`（AC1/AC3 分类 + preview：`/tmp`→tmp、`/var/tmp`→var-tmp、`.baseline-*`→baseline-worktree、`/data/.../*-worktrees`→null、真实项目 null；preview 去重后 1 个项目、2 个转写、150 B、starred 记 skipped）、`projects-ignore-flag.integration.test.ts`（hide 后 upsert 仍 hidden；active 列表 0；recent feed 0 条；archived 复活不重置 hidden）、`project-maintenance.routes.test.ts`（preview 去重 + skipped；hide job 不改转写；delete job 删行 + `jsonl_path` + superseded；starred/running 跳过）、`bulk-session-maintenance.test.ts`（selection token 命中 3 条；archive 完成 1、跳过 2，原因 running/resident；显式 id delete 删行与两份转写）、`session-synchronizer-exclusions.test.ts`（默认不索引 `/tmp` 与 `/var/tmp`；`SESSION_INDEX_IGNORE_EPHEMERAL_PATHS=false` 后可索引）、`provider-env-isolation.test.ts`（preflight PASS + 反向控制红）。回归批次 126/126（claude/cursor/opencode/dsh 同步、orphan prune、watcher、upsert broadcast、coalescing）。

**门读数**：`npm run typecheck` exit 0（root + server + scripts）。`architecture-ratchet.test.ts` 9/9 通过；baseline 以 RECORDED CHANGE（2026-12-13, gap-temporary-projects-cleanup-center）记录本次真实增长（migrations.ts 1430→1446、sessions.db.ts 1617→1757、provider.routes.ts 1296→1336、sessions.service.ts 1400→1540、`src/shared/api/clientCore.ts` 进入 census 818；lineBudget total 311609→312534，projects.db.ts 275 行进入 census）。`server-import-cycle-budget.test.ts` 16/16。`scripts/suite-duration-baseline.tsv` 追加 6 个新 server 测试行；`reseal-change-impact-pins.mjs --check` 报 rows=553 collected=613 covered=553 coverage=90.21%（floor 90%）。

**浏览器 / DoD 读数（真实 Chromium headless，1400×900，隔离实例）**：实例由 `scripts/isolated-instance.sh start` 用独立 state 目录启动（`SERVER_ENTRY=dist-server/server/index.js`，`DATABASE_PATH`/`HOME`/`CODEX_HOME`/`CLAUDE_CONFIG_DIR`/`XDG_*` 全部指向 `/tmp/cleanup-verify-IERcxy/state`，residentRestore=off，端口 12397），Vite dev 5199 代理到它。seed（better-sqlite3 新建 DB + `initializeDatabase` + `sessionsDb.createSession`）：3 个临时项目（`project-existing` 目录存在、`project-missing` 目录不存在、`project-resident` 目录存在），3 条会话（1 条 Untitled `verify-temp-1`、1 条具名 `verify-temp-2`、1 条 resident `verify-resident-1`），`temp-session.jsonl` + superseded `temp-session-old.jsonl` 落盘。

- before：`/api/projects` projects=3，temporary=3，missing=1；侧栏分组读数 `3 · 1 missing on disk`。
- Cleanup Center summary：`3 projects · 3 temporary · 1 missing on disk`；preview（默认勾选 missing-dir / ephemeral-path / empty-project）：`3 projects · 0 sessions · 3 transcripts (112 B)`，按 project_path 去重为 3（无重复项）。
- Hide job：`completed 3/3`，逐项 `project hidden` ×3；返回后 `temp-session.jsonl` 与 superseded 文件仍在（hide 不删转写）。
- 刷新页面：Temporary 分组 `absent`；触发一次真实 sync（页面内 `fetch /api/projects`，HTTP 200）再刷新：仍 `absent`，Temporary 计数未回升。
- Delete 小样本（显式 projectId，`mode:delete`）：job `completed 1/1`，`items:[{kind:project, action:deleted, deletedFromDisk:true}]`；随后 `liveExists=false`、`supersededExists=false`，`/api/projects` 该项目不再出现（projects=0）。
- 跳过项：对 resident 会话显式 delete job 返回 `completed 1/1`，`items:[{kind:session, action:skipped, reason:"resident"}]`，行未被删除。页面 `pageerror` 为空。
- 以上 DOM 读数来自 Chromium `textContent`（`temporary-projects-counts`、`cleanup-summary`、`cleanup-preview-result`、`cleanup-job`）与页面内 fetch；截图仅用于本地复核，未提交。

**A/B 修复轮（2026-12-13 21:07，fan-in suite 红 → 全绿）**：上一轮 suite 的 4 个红全部定位并修复：(1) lint 的真实错误是 `src/modules/sidebar/tests/recentConversationsBulk.test.tsx` 的 `import()` 类型注解触发 `consistent-type-imports`（改为 `import type * as SharedApiModule`）；(2) `sessions.service.test.ts` 的 exact-shape 期望补 `ephemeralKind: 'tmp'`（recent feed 现在携带分类器输出，既有行为变更）；(3) `migrations-ensure-columns.test.ts` 的迁移后形状 pin 补 `hidden_by_user` / `hidden_at` 两列；(4) `provider-runtime-contract.test.ts` 的 provider-test LOC 预算按 RECORDED CHANGE 98,643→98,882（本任务新增 3 个行为测试文件）。上述 4 个测试文件已补入 Touches。定向复验：3 个 server 测试 23/23 通过；`npx vitest run src/modules/sidebar/tests/recentConversationsBulk.test.tsx` 1/1 通过；`npm run typecheck` exit 0。

**复验命令**：`npx tsx --tsconfig server/tsconfig.json --import ./scripts/undici-blocked-ports-preload.mjs --test <targeted files>`；`npm run typecheck`；`npx vitest run src/modules/sidebar/tests/temporaryProjectsGroup.test.tsx src/modules/sidebar/tests/cleanupCenter.test.tsx src/modules/sidebar/tests/recentConversationsBulk.test.tsx`（4/4 通过）。

## ADR-007 暗轴

该轴仍暗,理由:本次为新增项目清理与批量会话功能，未改变模块分层/依赖方向；L_D/L_G 未单独测量，架构退出闸由 architecture-ratchet 与 server-import-cycle-budget 全绿覆盖。

## Touches

- tasks/gap-temporary-projects-cleanup-center.md
- server/modules/projects/services/project-maintenance.service.ts
- server/modules/projects/services/project-maintenance-job.service.ts
- server/modules/projects/project-maintenance.routes.ts
- server/modules/projects/tests/project-maintenance.service.test.ts
- server/modules/projects/tests/project-maintenance.routes.test.ts
- server/modules/projects/projects.routes.ts
- server/modules/projects/services/projects-with-sessions-fetch.service.ts
- server/modules/projects/services/project-delete.service.ts
- server/modules/providers/provider.routes.ts
- server/modules/providers/services/sessions/sessions.service.ts
- server/modules/providers/services/sessions/session-synchronizer.service.ts
- server/modules/providers/tests/session-synchronizer-exclusions.test.ts
- server/modules/providers/tests/bulk-session-maintenance.test.ts
- server/modules/providers/tests/provider-env-isolation.test.ts
- server/modules/providers/tests/sessions.service.test.ts
- server/modules/providers/tests/provider-runtime-contract.test.ts
- server/modules/database/repositories/sessions/projects.db.ts
- server/modules/database/repositories/sessions/sessions.db.ts
- server/modules/database/schema.ts
- server/modules/database/migrations.ts
- server/modules/database/tests/projects-ignore-flag.integration.test.ts
- server/modules/database/tests/migrations-ensure-columns.test.ts
- server/shared/utils/workspace.ts
- server/shared/types/projects.ts
- server/shared/tests/architecture-ratchet.baseline.json
- server/index.ts
- server/http-routes-wiring.ts
- src/shared/api/clientCore.ts
- src/shared/types/sidebar.ts
- src/modules/sidebar/SidebarHeader.tsx
- src/modules/sidebar/SidebarContent.tsx
- src/modules/sidebar/projects/SidebarProjectList.tsx
- src/modules/sidebar/projects/TemporaryProjectsGroup.tsx
- src/modules/sidebar/SidebarRecentConversations.tsx
- src/modules/sidebar/cleanup/CleanupCenter.tsx
- src/modules/sidebar/cleanup/useCleanupCandidates.ts
- src/modules/sidebar/tests/temporaryProjectsGroup.test.tsx
- src/modules/sidebar/tests/cleanupCenter.test.tsx
- src/modules/sidebar/tests/recentConversationsBulk.test.tsx
- src/modules/i18n/locales/en/sidebar.json
- src/modules/i18n/locales/zh-CN/sidebar.json
- scripts/suite-duration-baseline.tsv
- scripts/acceptance-instance.mjs
- scripts/mcp-smoke.mjs
- scripts/isolated-instance.sh
- scripts/provider-env-isolation-preflight.mjs
- playwright.config.ts

## Blocker

**2026-12-13T13:03:46.342Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: not ok - server/modules/providers/tests/sessions.service.test.ts:   AssertionError [ERR_ASSERTION]: Expected values to be strictly deep-equal: [baseline A/B: HARD RED (changed-assertion) — the task's red set is NOT a subset of the develop baseline red set: added=lint,server/modules/providers/tests/sessions.service.test.ts,server/modules/database/tests/migrations-ensure-columns.test.ts,lint,server/modules/providers/tests/sessions.service.test.ts,server/modules/database/tests/migrations-ensure-columns.test.ts changed=server/modules/providers/tests/provider-runtime-contract.test.ts,server/modules/providers/tests/provider-runtime-contract.test.ts]
- run_id：wk-prod-anchor
- session_id：6d61e86e-c7c5-452b-919f-fd308c17066b
