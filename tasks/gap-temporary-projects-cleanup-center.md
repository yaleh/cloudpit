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

- [ ] `/api/projects` 返回 `ephemeralKind` 与 `dirMissing`；`server/modules/projects/tests/project-maintenance.service.test.ts` 通过，断言 `/tmp`、`/var/tmp`、`.baseline-*`、`/data/.../worktrees`、真实项目的分类结果。
- [ ] `hidden_by_user` 不被 `projectsDb.createProjectPath` 重置；`server/modules/database/tests/projects-ignore-flag.integration.test.ts` 通过：先 hide，再模拟一次会话 upsert/sync，项目仍不出现在 active 列表。
- [ ] preview 接口按 project_path 去重并返回项目/会话/文件/字节数与 skipped；`server/modules/projects/tests/project-maintenance.routes.test.ts` 通过。
- [ ] Hide job 只写隐藏标志、不删转写；Delete job 删除 `jsonl_path` 与 superseded 转写；同一 route test 覆盖隐藏与删除两条臂，且 starred/running 默认跳过。
- [ ] 会话批量动作支持 selection token（当前 facet 全量）与显式 id 列表；running/resident 会话默认跳过；`server/modules/providers/tests/bulk-session-maintenance.test.ts` 通过。
- [ ] Sidebar Projects 渲染默认折叠的 Temporary 分组并显示 `N · M missing on disk`；`src/modules/sidebar/tests/temporaryProjectsGroup.test.tsx` 通过。
- [ ] 扫帚入口打开 Cleanup Center，未 preview 不出现可执行的永久删除；`src/modules/sidebar/tests/cleanupCenter.test.tsx` 通过。
- [ ] Conversations facet（Untitled / Temporary / Older than 30d / provider / project）与“全选当前筛选结果”可用；`src/modules/sidebar/tests/recentConversationsBulk.test.tsx` 通过。
- [ ] sync 排除臂：构造 `/tmp` 与 `/var/tmp` 转写，默认配置下 `synchronizeSessions()` 不创建 session/project 行；关闭配置后可以索引；`server/modules/providers/tests/session-synchronizer-exclusions.test.ts` 通过。
- [ ] 本仓库 provider-spawning 入口的隔离 env preflight 判据通过：临时项目运行时 `HOME`、`CODEX_HOME`、`CLAUDE_CONFIG_DIR` 不指向真实用户主目录。
- [ ] `npm run typecheck` exit 0；上述定向测试全绿；`server/shared/tests/architecture-ratchet.test.ts` 与 `server/shared/tests/server-import-cycle-budget.test.ts` 全绿；新增测试文件已登记 `scripts/suite-duration-baseline.tsv`；基线文件若有增长必须在同一提交以 RECORDED CHANGE 记录。
- [ ] 浏览器验收到位：隔离实例中执行 Hide 后刷新页面并触发一次 sync，Temporary 计数不回升；执行 Delete 的小样本转写文件确实从磁盘消失。

## DoD

真实对象是**隔离的 Cloudpit 实例 + 真实浏览器**，不是单测：用独立 `DATABASE_PATH` / `HOME` / `CODEX_HOME` / `CLAUDE_CONFIG_DIR` 启动，seed 至少 2 个临时项目（一个目录存在、一个目录已删除）和 3 条会话（其中 1 条 Untitled、1 条 running 或 resident 标记）。通过侧栏扫帚打开 Cleanup Center，先 preview，确认计数与去重结果，再执行 Hide：刷新页面、触发一次 sync 后这些项目仍不出现在 active 列表，Temporary 计数不回升。随后对其中一个小样本执行 Delete（显式确认），确认 database 行、`jsonl_path` 与 superseded 转写都被删除，job 日志列出删除/跳过/失败项。把 before/after 计数、Cleanup Center 的 preview 与 job 结果、浏览器截图/DOM 读数贴进 Evidence。

配套 quay 任务的 id 与状态必须记录在 Evidence；同一批次未启动或未记录则本任务不算完成。若配套任务尚未落地，后来者必须能从 Evidence 直接看到剩余工作，而不是靠会话记忆。

## Touches

- tasks/gap-temporary-projects-cleanup-center.md
- server/modules/projects/services/project-maintenance.service.ts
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
- server/modules/database/repositories/sessions/projects.db.ts
- server/modules/database/repositories/sessions/sessions.db.ts
- server/modules/database/schema.ts
- server/modules/database/migrations.ts
- server/modules/database/tests/projects-ignore-flag.integration.test.ts
- server/shared/utils/workspace.ts
- server/shared/tests/architecture-ratchet.baseline.json
- server/index.ts
- src/shared/api/clientCore.ts
- src/modules/sidebar/SidebarHeader.tsx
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
- playwright.config.ts

## Evidence

- 配套 quay 任务：`gap-suite-child-provider-home-isolation`（workspace `/data/home/yale/work/quay`，status `ready`（promotion-driver 机械晋升；立案时 `todo`），shape `proposal`，8 AC；2026-12-13 20:36 立案，commit `c9d252c33`）。职责：full-suite-runner 在 per-run `/tmp/quay-run-<id>/home` 下设置 `HOME` / `CODEX_HOME` / `CLAUDE_CONFIG_DIR` / `XDG_*`，只读播种 provider 凭据，默认 `QUAY_SUITE_HOME_MODE=isolated`，`inherit` 为逃生舱。本条是它的 claudecodeui 侧消费者（清理交互 + sync 排除 + 目标仓测试 env 审计）。
- 同批关系：两任务均为 `todo` 立案，quay 侧任务已由 promotion 流程读取；本条 DoD 要求该 id 与状态留在 Evidence，落地时逐项复核。

