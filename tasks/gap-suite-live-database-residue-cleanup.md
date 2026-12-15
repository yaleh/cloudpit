---
id: gap-suite-live-database-residue-cleanup
title: 清理线上 auth.db 的 gate-project 残留（sessions 10 / projects 51；先止血后事务清理，先
  sessions 后 projects）
status: ready
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
depends_on:
  - gap-suite-live-database-write
---
## Proposal

**残留读数（2026-12-15 07:21 UTC，只读查询）**：线上 `~/.cloudpit/auth.db` 中
- `sessions` 10 行 `project_path LIKE '%/codebuddy-route-gate-%/home/work/gate-project'`，全部 `provider='codebuddy'`、`transcript_name='Untitled Session'`、`created_at` 06:02:28–07:18:36 UTC；
- `projects` 51 行 `custom_project_name='gate-project'`，路径全部是 `/var/tmp/quay-suite-tmp-*/codebuddy-route-gate-*/home/work/gate-project` 或 `/tmp/codebuddy-route-gate-*/home/work/gate-project`。

每轮全量 suite 新增一对（约 6–7 分钟一次），直到 `gap-suite-live-database-write` 落地。

**全库扫描（只读）**：除 `projects.project_path`、`sessions.project_path` 外，没有任何 TEXT 列含 `codebuddy-route-gate`；`scheduled_messages`、`session_drafts`、`session_edit_fork_sources`、`session_turn_supersessions` 对这些 session id 均为 0 行；`projects` 的 FK 子表只有 `sessions.project_path`（`ON DELETE SET NULL`）。

**执行（等 `gap-suite-live-database-write` 落地后，确认无 `scripts/test.sh` 在跑）**：在 `~/.cloudpit/auth.db` 上按**先 sessions 后 projects** 的事务执行：

```sql
BEGIN;
DELETE FROM sessions
 WHERE project_path LIKE '%/codebuddy-route-gate-%/home/work/gate-project';
DELETE FROM projects
 WHERE custom_project_name = 'gate-project'
   AND (project_path LIKE '/var/tmp/quay-suite-tmp-%'
        OR project_path LIKE '/tmp/codebuddy-route-gate-%');
COMMIT;
```

顺序不可换：先删 projects 会把 `sessions.project_path` 置 NULL，sessions 的 DELETE 就再也匹配不到，留下孤儿行。

**非目标**：不删任何非 `gate-project` 的临时项目（那是 `gap-temporary-projects-cleanup-center` 的范围）；不实现自动 TTL；不碰 `users` / `access_tokens`。

<!-- dedup-ref -->
相关但不重复：`gap-temporary-projects-cleanup-center`（done）提供清理中心 UI；`gap-observer-token-residue-on-live-auth-db`（done）清理 observer 用户。本任务是本泄漏产生的具体残留，以 `depends_on gap-suite-live-database-write` 保证先止血再清。

## AC

- [ ] AC1 前置：`node /home/yale/.claude/plugins/cache/quay/quay/0.36.0/vendor/quay/dist/quay.js task view gap-suite-live-database-write --json` 的 `status` 为 `done`，且 `pgrep -af 'scripts/test.sh'` 为空（无 suite 在跑）。
- [ ] AC2 执行前读数（逐字入 Notes）：`node -e` 读线上库两条 COUNT（sessions gate / projects gate）+ `date -u`，两个读数均 > 0。
- [ ] AC3 事务执行：上面的 `BEGIN;…COMMIT;` 一次执行（`better-sqlite3` 或 `sqlite3` 均可），退出 0。
- [ ] AC4 执行后读数：两条 COUNT 均为 0；再跑一次全库 TEXT 扫描，`codebuddy-route-gate` 命中列数为 0。
- [ ] AC5 不误伤：执行前后 `SELECT COUNT(*) FROM projects` / `FROM sessions` 的差值分别等于被删的 51 / 10；其它 `custom_project_name` 的分布前后 JSON 逐字相同。
- [ ] AC6 读数落盘：`docs/evidence/gap-suite-live-database-residue-cleanup.json` 含 before/after 计数、执行时间、SQL 全文；`node -e 'const f=require("fs");JSON.parse(f.readFileSync("docs/evidence/gap-suite-live-database-residue-cleanup.json","utf8"))'` 退出 0。

## DoD

- 真实对象走通：对**线上库**（不是副本）执行 AC3 的事务；AC4 两个 COUNT 为 0 且 AC5 的差值自证；命令与逐字输出同时进 Notes 与 evidence JSON。
- 服务仍在运行（WAL + `busy_timeout=5000`）：执行后硬刷新页面，侧栏不再出现 `gate-project`（DOM 读数或截图入 Notes）。
- AC2 必须显示残留在执行前仍存在（>0），否则本条不是一次真实清理。

## Touches

- tasks/gap-suite-live-database-residue-cleanup.md
- docs/evidence/gap-suite-live-database-residue-cleanup.json
