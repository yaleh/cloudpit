---
id: gap-sqlite-wal-busy-timeout-and-online-backup
title: Make the SQLite connection wait, use WAL, and back up online
status: ready
labels:
  - gap
  - defect
parent: null
children: []
extra:
  schema: execution
---
## Proposal

`database is locked` 在近期日志出现 293 次（含 `[ui-last-opened]` 的尽力写入）。实测：`auth.db` 当前只由服务端进程持有（lsof / `/proc/*/fd` 扫描），因此不是外部长期占用，而是**连接没有任何并发保护**：

- `server/modules/database/core/index.ts` 的 `getConnection()` 只 `new Database(dbPath)`：没有 `busy_timeout`（默认 0 ⇒ 一有并发立即 `SQLITE_BUSY`）、没有 `journal_mode=WAL`（默认 rollback journal ⇒ 写提交需要独占锁，读者会阻塞写者）、没有 `synchronous`。
- 次要连接同样无保护：`server/modules/cli/asset-migration-store.ts` 的只读连接（:130）与写连接（:199）。
- `backup()`（:176）用 `fs.copyFileSync` 直接拷活库：WAL 下会漏掉 `-wal` 中已提交的数据，在线拷贝也可能截断/撕裂。

后果：并发只读（手工 CLI、迁移读取、工具打开同一库）与写操作相遇时，写路径立即失败；`ui-last-opened` 等尽力写入丢记录；一旦开了 WAL 而备份仍用文件拷贝，还会产出旧快照。

修复分三步：连接 PRAGMA（WAL + busy_timeout + synchronous）、所有第二连接同设 busy_timeout、备份改用 SQLite 在线备份（`db.backup`）或 `VACUUM INTO`，并明确 restore 必须在服务停止时进行。

<!-- dedup-ref --> 既往 `gap-cloudpit-v30-env-data-settings-removal`（done）只是从日志里引用过 `database is locked`，`gap-session-filter-realdata-criterion-determinism`（done）的 journal_mode 是测试夹具，二者都不是本机制；本任务按「连接并发保护 + 在线备份」单独立项。

## Plan

1. 在 `core/index.ts` 的连接创建处设置并回读：`journal_mode=WAL`、`busy_timeout=5000`、`synchronous=NORMAL`；打印实际 journal mode（文件系统不支持时要可见）。保持 `app_config` eager 建表与 0600 权限逻辑不变。
2. `asset-migration-store.ts` 的只读/写连接同样设置 `busy_timeout`；只读路径在 WAL 下不阻塞写者。
3. `backup()` 的 SQLite 分支改用 better-sqlite3 的在线备份 API（或 `VACUUM INTO`）；JSON 文件仍用文件拷贝。`restore()` 覆盖活库前要求服务已停止（守卫/文档）。
4. 判据：
   - 单元读数：经 core 打开临时库后回读 `wal` / `5000` / `1`；
   - 并发：连接 A 持有写事务时，连接 B 的写在 `busy_timeout` 内等待并成功；把 `busy_timeout=0` 的副本必须红（`database is locked`）；
   - 备份：WAL 下写一行后备份，读备份必须看到该行；把实现改回 `fs.copyFileSync` 的副本必须红；
   - 迁移/既有测试仍绿。

## AC

- [x] `server/modules/database/core/index.ts` 的连接设置 `journal_mode=WAL`、`busy_timeout=5000`、`synchronous=NORMAL`，并在启动日志回读实际 journal mode；临时库上单元读数命中 `wal` 与 `5000`。
- [x] `server/modules/cli/asset-migration-store.ts` 的只读连接与写连接都设置 `busy_timeout`；`grep -n "new Database" server/modules/cli/asset-migration-store.ts` 的每处都有保护（或复用连接工厂）。
- [x] 并发判据：连接 A 开写事务并保持，连接 B 的写在同一 `busy_timeout` 内成功且不抛 `database is locked`；把 B 的 `busy_timeout` 设为 0 的临时副本必须红，逐字打印两侧读数。
- [x] 备份判据：WAL 模式下提交一行后调用 `backup()`，从备份库读回该行；把备份实现改回 `fs.copyFileSync` 的临时副本必须红（漏行/撕裂缝）。
- [x] `npm run typecheck` exit 0；新增/受影响的 database 与 asset-migration 测试全绿；`architecture-ratchet` / `server-import-cycle-budget` 不升（新文件不引入新目录/SCC）。
- [x] anti-drift：`node /home/yale/.claude/plugins/cache/quay/quay/0.35.0/scripts/dist/anti-drift-touches-check.js --task gap-sqlite-wal-busy-timeout-and-online-backup --worktree <wt> --merge-target develop` → `ANTI-DRIFT OK`。

## DoD

隔离实例上：并发读者 + 持续写入运行 30s，日志零 `database is locked`；写入一行后在线备份，从备份打开读到该行；服务停止后 restore 可用。证据含 PRAGMA 回读、并发等待时长、备份读回与 restore 演练。

## ADR-007 暗轴记录

该轴仍暗,理由:本任务是数据库连接并发与备份机制，不触碰 L_D/L_G 的模型或数据语义。

## Touches

- server/modules/database/core/index.ts
- server/modules/cli/asset-migration-store.ts
- server/modules/cli/index.ts
- server/modules/database/tests/connection-pragmas-and-backup.test.ts (new)
- server/modules/cli/tests/asset-migration.service.test.ts
- server/shared/tests/quay-test-script.test.ts
- scripts/suite-duration-baseline.tsv
- server/shared/tests/architecture-ratchet.baseline.json
- tasks/gap-sqlite-wal-busy-timeout-and-online-backup.md

## Blocker

**2026-12-14T02:44:02.600Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: not ok - server/shared/tests/architecture-ratchet.test.ts:   AssertionError [ERR_ASSERTION]: ratchet: oversizeFiles src/modules/chat-composer/hooks/useChatComposerState.ts 1482→1494 — 基线内读数不得上调（此基线只允许下降） [baseline A/B: HARD RED (changed-assertion) — the task's red set is NOT a subset of the develop baseline red set: added=lint,src/modules/chat/tests/turnRowGranularity.test.tsx,lint,src/modules/chat/tests/turnRowGranularity.test.tsx changed=server/shared/tests/architecture-ratchet.test.ts,src/modules/chat/tests/editAsNewFallbackWire.test.tsx]
- run_id：wk-prod-anchor
- session_id：ae55608c-c488-4dd8-b5b8-a61d01d57603
