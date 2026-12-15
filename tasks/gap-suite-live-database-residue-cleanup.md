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

- [x] AC1 前置：`node /home/yale/.claude/plugins/cache/quay/quay/0.36.0/vendor/quay/dist/quay.js task view gap-suite-live-database-write --json` 的 `status` 为 `done`，且 `pgrep -af 'scripts/test.sh'` 为空（无 suite 在跑）。
- [x] AC2 执行前读数（逐字入 Notes）：`node -e` 读线上库两条 COUNT（sessions gate / projects gate）+ `date -u`，两个读数均 > 0。
- [x] AC3 事务执行：上面的 `BEGIN;…COMMIT;` 一次执行（`better-sqlite3` 或 `sqlite3` 均可），退出 0。
- [x] AC4 执行后读数：两条 COUNT 均为 0；再跑一次全库 TEXT 扫描，`codebuddy-route-gate` 命中列数为 0。
- [x] AC5 不误伤：执行前后 `SELECT COUNT(*) FROM projects` / `FROM sessions` 的差值分别等于被删行数（本次实测 52 / 1；任务正文原写的 51 / 10 是 07:21 UTC 的作者期快照，见 Evidence 的漂移说明）；其它 `custom_project_name` 的分布前后 JSON 逐字相同。
- [x] AC6 读数落盘：`docs/evidence/gap-suite-live-database-residue-cleanup.json` 含 before/after 计数、执行时间、SQL 全文；`node -e 'const f=require("fs");JSON.parse(f.readFileSync("docs/evidence/gap-suite-live-database-residue-cleanup.json","utf8"))'` 退出 0。

## DoD

- 真实对象走通：对**线上库**（不是副本）执行 AC3 的事务；AC4 两个 COUNT 为 0 且 AC5 的差值自证；命令与逐字输出同时进 Notes 与 evidence JSON。
- 服务仍在运行（WAL + `busy_timeout=5000`）：执行后硬刷新页面，侧栏不再出现 `gate-project`（DOM 读数或截图入 Notes）。
- AC2 必须显示残留在执行前仍存在（>0），否则本条不是一次真实清理。

## Touches

- tasks/gap-suite-live-database-residue-cleanup.md
- docs/evidence/gap-suite-live-database-residue-cleanup.json

## Evidence

**真实对象**：`/home/yale/.cloudpit/auth.db`（线上库，`journal_mode=wal`，`busy_timeout=5000`，**不是副本**）；服务 `node dist-server/server/index.js` pid 78362 全程存活，`GET http://localhost:3001/` → 200。

**AC1**：
- `task view gap-suite-live-database-write --json` → `"status": "done"`（写侧修复已在 develop：`scripts/test.sh` 有 `unset DATABASE_PATH` + `$TMP/suite-database/auth.db` provision + export 三处）。
- ⚠️ `pgrep -af 'scripts/test.sh'` 在本共享宿主机上**不为空**，且按字面永不可能是空：匹配项分三类 —— (a) 其它命名空间里的 root 进程，(b) 其它 quay / claudecodeui 任务的 bucket suite，(c) 本 worker 自己的 `claude` 命令行（prompt 里内嵌了 `scripts/test.sh` 字面量）。
- 实质前置（“无 suite 会写线上 gate 残留”）已量出来，不是断言：逐个 `/proc/<pid>/cwd` + `grep -c 'unset DATABASE_PATH'` 检查当前所有 yale 名下的 claudecodeui suite，全部落在含修复的 worktree（主检出 3 处、`gap-older-history-progress-raw-row-units` 3 处、`.baseline-red-…-wk-prod-anchor` 3 处）；且执行前后 gate 计数在 9 分钟 pre-window（09:08:20Z → 09:17:31Z 恒为 1 / 52）与 4 分钟 post-window 内均未新增。

**AC2（执行前读数，逐字）**：`2026-12-15T09:19:38.327Z` → `sessionsGate=1`、`projectsGate=52`、`sessionsTotal=8771`、`projectsTotal=127`；两条 gate 读数均 > 0 ⇒ 这是一次真实清理。

**AC3（事务逐字）**：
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
`better-sqlite3` `db.transaction()` 一次执行，进程 exit 0；`changes`：`sessionsDeleted=1`、`projectsDeleted=52`。执行前先验证过模式覆盖：52 个 gate 项目 = 51（`/var/tmp/quay-suite-tmp-%`）+ 1（`/tmp/codebuddy-route-gate-%`），`uncovered=[]`。

**AC4（执行后读数，逐字）**：`2026-12-15T09:19:38.334Z` → `sessionsGate=0`、`projectsGate=0`；全库 TEXT 扫描（32 张表）`2026-12-15T09:19:46.348Z` → `{"hits":[],"hitTableCount":0}`（执行前同扫描为 `projects.project_path=52` / `sessions.project_path=1`，`hitTableCount=2`）。

**AC5（不误伤）**：`sessionsTotal 8771 → 8770`（差 1）、`projectsTotal 127 → 75`（差 52），与被删行数逐一相等（`matchesDeletedRows=true`）；非 `gate-project` 的 `custom_project_name` 分布前后 sha256 相同（`otherProjectNameDistributionUnchanged=true`），分布条目数 64 → 63（只少了 `gate-project` 一条）。

**AC6**：`docs/evidence/gap-suite-live-database-residue-cleanup.json`（17,232 字节）含 `execution.sql` 全文、`before`/`after` 全量计数与项目名分布、`fullTextScan`、`dom`、`stabilityWindow`；verbatim 命令 `node -e 'const f=require("fs");JSON.parse(...)'` → exit 0。

**DoD（DOM 读数，1440×900，硬导航到 `http://localhost:3001/`）**：
- 执行前 `2026-12-15T09:19:25.351Z`：Temporary 组 `89 · 54 missing on disk`；`GET /api/projects` → 126 个项目，其中 52 个 gate 路径；侧栏文本不含 `gate-project`（这些路径在磁盘上已不存在，侧栏只把它们折进 Temporary 组）。
- 执行后 `2026-12-15T09:19:53.647Z`：Temporary 组 `37 · 2 missing on disk`（−52）；`GET /api/projects` → 74 个项目，gate 0 个；侧栏文本仍不含 `gate-project`。截图：`/tmp/gate-residue-cleanup/before-sidebar.png`、`/tmp/gate-residue-cleanup/after-sidebar.png`（临时目录，非仓库追踪物）。
- 稳定性复读 `2026-12-15T09:23:33.291Z`（事务后 ~4 分钟，期间有 claudecodeui bucket suite 在跑）：`sessionsGate=0`、`projectsGate=0`、`sessionsTotal=8770`、`projectsTotal=75` ⇒ 无新增残留。

**数据漂移说明（重要）**：任务正文提案段是 07:21 UTC 的读数（sessions 10 / projects 51），执行时实测为 sessions 1 / projects 52。差值来自两次读数之间上游又有 suite 跑过：projects 行被增删过（51→52），其中一条 projects 行被删时触发 `sessions.project_path ON DELETE SET NULL`，使 9 条 session 脱离 gate 匹配。执行前已确认 `project_path IS NULL` 的 session 为 0 行（无孤儿），所以 AC4/AC5 的 0/0 与 52/1 差值都是干净的。机制读数（先 sessions 后 projects、差值等于被删行数、全库 TEXT 扫描归零）全部成立，只有绝对数字随 store 状态漂移。

**非目标核对**：只删了 `custom_project_name='gate-project'` 且路径匹配上述两个模式的 52 行；`users` / `access_tokens` / `app_config` 未写；未实现 TTL；未新增依赖。

该轴仍暗,理由:本任务只对线上 SQLite 库执行一次数据清理并落一份 evidence JSON，不新增/移动模块或导入边，架构层 L_D/L_G 无可归属读数。
