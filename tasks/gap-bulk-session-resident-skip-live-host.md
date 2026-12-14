---
id: gap-bulk-session-resident-skip-live-host
title: 批量会话删除对 dead resident 行误报 skip：守卫改为 liveHostForSession + active
  run，选择阶段返回 protected 计数
status: ready
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
---
## Proposal

**现象（2026-12-14，live :3001 实测）**：Conversations 的 Temporary facet 选中 359 条会话后，第一次 Delete 删掉一部分，但重复操作变成 `delete: 0 done, 360 skipped`。服务端读数：

- `POST /api/providers/sessions/selection` body `{"ephemeralProjects":true}` → `count: 359`；recent 列表中 `ephemeralKind != null` 的也正好 359 条（`var-tmp 211` / `tmp 148`）。
- 这 359 条全部 `lifecycle_mode = 'resident'`；`/api/session-hosts?scope=active` 显示它们全部 `running: false`、`occupiedBy: null`，reason 是 `No resident host is running for this session; the last server stop or restart dropped it.`
- 用同一 token 发一次 archive 做只读确认：`completed: 0`、`skipped: 359`，359 条 reason 全是 `resident`。

**根因**：`bulkMaintainSessions` 在 `server/modules/providers/services/sessions/sessions.service.ts:564` 无条件跳过 `session.lifecycle_mode === 'resident'`，不检查当前是否真的有 live host。`lifecycle_mode` 是“存储偏好”，不是“现在有进程”。第一次删除把 per-run 临时会话删掉后，剩下的 resident 行在第二次选择中仍然被同一守卫全部跳过；这不是 token 过期、分页或批次上限问题。

**人的决定（2026-12-14）**：按上面的建议修——守卫只看 live 资源；选择阶段给 protected 计数；结果带 skip 原因；批量后刷新列表；补三臂测试。不自动关闭或删除 live host，不改变 archive 语义，不引入自动清理策略。

**方案**：
- `bulkMaintainSessions` 的保护条件改为：
  - `isSessionProcessing(sessionId)` ⇒ skip `running`；
  - `sessionHostManager.liveHostForSession(sessionId) !== null` ⇒ skip `live-host`；
  - `lifecycle_mode === 'resident'` **本身不再跳过**。dead resident（无 host、无占用）允许 archive/delete。
- `BulkSessionActionResult` 增加 `skippedByReason`（`running` / `liveHost` / `notFound` / `notOwner` 计数），UI 消息显示原因。
- `createSessionSelection` 用同一对判定返回 `protected: { running, liveHost }`；UI 在选择后显示 `N selected · M protected`，全部受保护时禁用 Delete 并说明原因。
- `runBulk` 成功后调用已有的 `onRetry()` 重新拉取 recent conversations（`reloadRecentConversations` 已接到这个 prop），避免已删行继续留在 DOM 里。
- 测试覆盖 dead resident 可删、live resident 跳过、active run 跳过，以及负控制（改回 `lifecycle_mode` 判定时 dead-resident 臂必须红）。

**非目标**：不关闭/杀死 live host；不添加自动 TTL；不改变 `deleteOrArchiveSessionById` 的单条语义；不把 `protected` 行偷偷从选择集合中移除。

<!-- dedup-ref -->
与 `gap-temporary-projects-cleanup-center`（done）同属清理功能，但本条修的是它的 bulk 守卫与选择反馈，不重做 Temporary 分组/清理中心。与 `resident-restore-window-project-priority`（done）相关但不重复：那条用 `isEphemeralProjectPath` 排序恢复候选；本条用 `liveHostForSession` 区分 live resident 与 dead resident 行。与 `gap-cloudcli-per-run-session-delete-ttl-interface`（done）相关但不重复：那条记录 MCP 面缺删除工具并明确不采纳自动 TTL；本条只修 HTTP 批量路径的跳过谓词。

## AC

- [x] `bulkMaintainSessions` 不再因 `lifecycle_mode === 'resident'` 跳过；`server/modules/providers/tests/bulk-session-maintenance.test.ts` 通过，覆盖三臂：dead resident（无 host）→ 成功 archive/delete；live resident（真实 `sessionHostManager.openHost` + passive driver）→ `skipped` reason `live-host`；active run（`isProcessing` 为真）→ `skipped` reason `running`。
- [x] `BulkSessionActionResult.skippedByReason` 返回至少 `running` / `liveHost` / `notFound` / `notOwner` 四个计数；同一测试断言精确计数。
- [x] `createSessionSelection` 返回 `protected: { running, liveHost }`，与 bulk 使用同一对判定；同一测试断言选择一个 dead resident + 一个 live resident + 一个 running 行时 protected 计数为 `{running:1, liveHost:1}`。
- [x] `SidebarRecentConversations.tsx` 在选择后显示 `N selected · M protected`；`M === N` 时 Delete 禁用并给出原因文案；bulk 结果消息包含 `skippedByReason` 的原因计数；`src/modules/sidebar/tests/recentConversationsBulk.test.tsx` 通过。
- [x] `runBulk` 成功后调用 `onRetry()` 重新拉取 recent conversations；同一 UI 测试断言该回调被调用。
- [x] 负控制：把 `bulkMaintainSessions` 的 live-host 判定改回 `session.lifecycle_mode === 'resident'` 时，dead-resident 臂必须红；恢复实现后同一测试全绿。
- [x] `server/modules/providers/tests/provider-runtime-contract.test.ts` 的 `PROVIDER_TEST_LOC_BUDGET` 按新增测试行重钉到最新实测值（当前 100,983，新增行后同步更新）；`provider test LOC ratchet` 测试通过。
- [x] `npm run typecheck` exit 0；上述定向测试全绿；`server/shared/tests/architecture-ratchet.test.ts` 与 `server/shared/tests/server-import-cycle-budget.test.ts` 全绿；`server/shared/tests/architecture-ratchet.baseline.json` 中 `sessions.service.ts` / `SidebarRecentConversations.tsx` 的行数按 RECORDED CHANGE 更新。
- [x] 浏览器/隔离实例验收到位：Temporary 选择 359 条 dead resident 时显示 `protected: 0` 且 Delete 真正删除；对 live resident 显示 protected 并在结果中计入 skip。

## DoD

真实对象是**隔离实例或临时 DATABASE_PATH + 真实 HTTP/UI**，不是只跑断言：

1. 在临时 DB 的临时项目下 seed 三条会话：
   - A：`resident`，无 host、无占用；
   - B：`resident`，用真实 `sessionHostManager.openHost`（passive driver）绑定一个 live host；
   - C：per-run，`isProcessing` 返回 true 的 active run。
2. 通过真实 `/sessions/selection` 与 `/sessions/bulk`（或浏览器 Cleanup UI）执行：selection 返回 `count: 3`、`protected: {running:1, liveHost:1}`；delete 返回 `completed: 1`（A）、`skipped: 2`，`skippedByReason` 精确为 `{running:1, liveHost:1, notFound:0, notOwner:0}`。
3. 关闭 B 的 host 后重跑：B 变成可删除；证明保护来自 live host，而不是存储的 resident 偏好。
4. 浏览器贴出 `N selected · M protected`、结果消息、以及刷新后列表确实少掉 A、保留 B/C 的读数；确认没有 live 进程被误杀。
5. 把 selection 的 359 条 dead resident 场景在隔离实例中复现一次：`protected: 0`，Delete 成功，刷新后 Temporary 计数下降；不再出现 `0 done, N skipped` 的 no-op。

## Touches

- tasks/gap-bulk-session-resident-skip-live-host.md
- server/modules/providers/services/sessions/sessions.service.ts
- server/modules/providers/tests/bulk-session-maintenance.test.ts
- server/modules/providers/tests/provider-runtime-contract.test.ts
- server/shared/tests/architecture-ratchet.baseline.json
- src/modules/sidebar/SidebarRecentConversations.tsx
- src/modules/sidebar/tests/recentConversationsBulk.test.tsx
- src/modules/i18n/locales/en/sidebar.json
- src/modules/i18n/locales/zh-CN/sidebar.json

## Dark axis (ADR-007)

该轴仍暗,理由:本任务只把 bulk 守卫从存储的 `lifecycle_mode === 'resident'` 改为 live host / active run 判定并补选择反馈，未新增模块目录或依赖环；architecture-ratchet 与 server-import-cycle-budget 实测 violations=0，无新的 L_D/L_G 读数。

## Blocker

**2026-12-14T03:07:45.322Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=merge-develop: Auto-merging server/shared/tests/architecture-ratchet.baseline.json
CONFLICT (content): Merge conflict in server/shared/tests/architecture-ratchet.baseline.json
Automatic merge failed; fix conflicts and then commit the result.
- run_id：wk-prod-anchor
- session_id：c22383c4-e780-416f-8882-d16ab7bdc8c3
