---
id: gap-shared-instance-production-rollout-record
title: "Shared-instance: AC-562 production rollout record is forgeable and
  un-supplied — pin the deployed build SHA to the reviewed HEAD and record the
  human maintenance window"
status: needs-human
labels:
  - gap
  - shared-instance
  - operations
  - multi-user
  - migration
parent: null
children: []
extra:
  schema: execution
goal_ac: AC-562
---
## Proposal

AC-562（`npx tsx --tsconfig server/tsconfig.json --test server/modules/auth/tests/shared-instance-default-rollback.test.ts`）仍然为假，且现行判据既没有被满足，也没有真正测住 AC 文本。两个缺口都要在本任务闭合。

**1. 判据目前可被伪造记录满足（执行者能修）。** 2026-12-22 在 main checkout（HEAD `b1d032b67`）实测：

- 裸判据 → `tests 3 / pass 2 / fail 1`，exit 1；唯一红项是 `human-supplied production rollout evidence absent: docs/evidence/shared-instance-default-migration/rollout-exercise.json has productionRollout: null`。
- `SHARED_INSTANCE_ROLLOUT_REQUIRE_PRODUCTION=0` 形状臂 → `tests 3 / pass 3 / fail 0`，exit 0。
- 但把同一证据文件临时复制到 `/tmp`，塞入一条伪造 `productionRollout`（`build.serverBuildInfoGitSha` 与 `clientBuildInfoGitSha` 都是 `"0"*40`、`recordedBy: "forgery-probe"`、`maintenanceWindow: "none"`、`auth.db-wal`/`auth.db-shm` 的 `bytes: 0`、任意 64-hex sha256、所有 status 均 200），用 `SHARED_INSTANCE_ROLLOUT_EVIDENCE=<tmp>` 跑同一条判据 → `tests 3 / pass 3 / fail 0`，exit 0。生产臂只校验 40-hex 与 200，**没有**把部署的 build SHA 钉到 AC 文本要求的「build SHA == HEAD」；一条与本次 rollout 无关、甚至从未发生过的记录也能让 AC-562 看上去成立。

**2. 真实证据缺失，且生产 rollout 尚未发生（只能由人执行）。** 生产 `cloudpit-server.service`（yale user unit，`SERVER_PORT=3001`，drop-in `80-shared-instance.conf` 显式 `SHARED_INSTANCE=1`，WorkingDirectory = main checkout）active since `2026-12-21T15:32:24+08:00`、`NRestarts=0`；`GET /health` 200 → `buildSha c137fbd5924208e333e83d22b34a36dfc9196a84`、`builtAt 2026-12-21T07:32:12Z`（boot 时读入的 bundle 指纹）。同一 checkout 的 `dist-server/build-info.json` 与 `dist/build-info.json` 现在是 `9bb7cbf9998dc9482b5642b30f619f12b391ed66`（builtAt 08:06:27Z / 08:06:03Z，文件 mtime 16:06 +08:00），源码 HEAD 是 `b1d032b67`。三者互不相等：运行中的 production build 早于 checkout 的 build，更早于 reviewed HEAD。`~/.cloudpit/auth.db`（61,837,312 B）与 `auth.db-wal`（5,755,672 B）/`auth.db-shm`（32,768 B）在盘，但没有任何与 rollout 同时取到的备份清单（只有 2026-12-19 的 `auth.db.bak-2026-12-19T07-54-37-530Z`，无 WAL/SHM 记录）。

<!-- dedup-ref --> 去重与粒度：`grep -rl "^goal_ac: AC-562" tasks/*.md` 只命中 `gap-shared-instance-default-rollback-criterion`（done）。该任务 Re-scope 时把生产证据的所有权交给了 `gap-shared-instance-default-flip-rollout`（现 needs-human：因一轮 `static/lint` 的 baseline A/B 红被停派，与这条证据无关，且不声明 `goal_ac`），所以 AC-562 至今没有在飞载体。`task-granularity-advice --touches server/modules/auth/tests/shared-instance-default-rollback.test.ts --touches docs/evidence/shared-instance-default-migration/rollout-exercise.json --touches docs/operations/shared-instance.md --json` → `peers: []`、`mentions: []`。本任务单独承载判据收紧 + 真实记录，separate。

AC-562 的剩余红项属于「人类维护窗证据尚未提供」这一类测量：执行者不能代写、不能重启生产来自己制造读数，因此本任务立案即 `needs-human`。执行者在人恢复任务后先做判据收紧（AC1），人的维护窗读数到位后再写记录并跑绿判据（AC2/AC3）。判据收紧只把 AC 文本「build SHA == HEAD」真正测住，不放松任何东西：已提交证据仍是 `productionRollout: null`，裸判据仍 exit 1。

## AC

- [ ] AC1 判据收紧（执行者）：`server/modules/auth/tests/shared-instance-default-rollback.test.ts` 的生产臂新增并断言 `productionRollout.sourceHeadSha`（本次 review 并部署的源码 HEAD）与 `productionRollout.healthBuildSha`（重启后 `GET /health` 的 `buildSha`）：`sourceHeadSha` 为 40-hex 且 `git merge-base --is-ancestor <sourceHeadSha> HEAD` exit 0；`build.serverBuildInfoGitSha == build.clientBuildInfoGitSha == sourceHeadSha`；`healthBuildSha == sourceHeadSha`。验证：`SHARED_INSTANCE_ROLLOUT_REQUIRE_PRODUCTION=0 npx tsx --tsconfig server/tsconfig.json --test server/modules/auth/tests/shared-instance-default-rollback.test.ts` → `tests 3 / pass 3 / fail 0`，exit 0；临时副本（`SHARED_INSTANCE_ROLLOUT_EVIDENCE=<tmp>`）三组控制：`build.*` 与 `sourceHeadSha` 不一致 → exit 1 且失败信息具名字段；`healthBuildSha` 不与 `sourceHeadSha` 一致（「build-info 已重建但未重启」形态）→ exit 1；全部一致且 `sourceHeadSha` 为真实祖先 → exit 0；`git status --short docs/evidence/` 为空（合成记录只在临时目录）。判据头部注释同步说明这两个字段。
- [ ] AC2 生产维护窗读数由人提供：operator 在窗口内 `npm run build` 于 reviewed HEAD，`dist-server/build-info.json` 与 `dist/build-info.json` 的 `gitSha` 均等于它；`~/.cloudpit/auth.db` 连同 `-wal`/`-shm` 一起备份（逐文件 sha256 + 字节数，`auth.db` > 0，副本 `integrity_check=ok`）；重启 `cloudpit-server.service`（PGID：重启会终止同一 PGID 的子会话，须先公告）后 `GET /health` 200 且 `buildSha` == 该 HEAD；Owner/Writer/Reader 三个账号 login 200、WebSocket 握手、MCP 调用、OAuth consent 读取、Settings 读取全部实测。该证据只能由执行维护窗的人提供（待外部）。
- [ ] AC3 记录落地：`docs/evidence/shared-instance-default-migration/rollout-exercise.json` 的 `productionRollout` 写入 AC2 读数（`sourceHeadSha`/`healthBuildSha`/`backup.files`/`build`/`healthStatus`/`roles`/`websocket`/`mcp`/`oauthConsent`/`settings`/`recordedBy`/`maintenanceWindow`）；`docs/operations/shared-instance.md` 的 rollout 清单新增一条「记录 AC-562 生产证据」（文件路径、字段、判据命令）；裸判据 `npx tsx --tsconfig server/tsconfig.json --test server/modules/auth/tests/shared-instance-default-rollback.test.ts` → `tests 3 / pass 3 / fail 0`，exit 0（待外部）。

## DoD

AC-562 在真实生产维护窗证据上 exit 0，而且这个判据真的能区分真假：`productionRollout.healthBuildSha` 与两份 build-info 的 `gitSha` 都等于本次 review、部署到生产并在重启后真正在服务的 HEAD，`sourceHeadSha` 属于本仓库历史；`/health` 200 与三角色 login / WebSocket / MCP / OAuth consent / Settings 读数均为实测 200；`auth.db` 连同 `-wal`/`-shm` 的备份清单有 64-hex sha256、`auth.db` 字节 > 0。伪造记录与「build-info 已重建但未重启」两种形态都判红；`docs/evidence/` 中不含任何合成记录。本任务不改运行时授权代码（`gate.ts` / `rest-inventory*.ts` 不动），只动判据、证据记录与 runbook。

## Touches

- tasks/gap-shared-instance-production-rollout-record.md
- server/modules/auth/tests/shared-instance-default-rollback.test.ts
- docs/evidence/shared-instance-default-migration/rollout-exercise.json
- docs/operations/shared-instance.md

## 待外部（人）

缺的只有生产维护窗本身：reviewed HEAD 的 build 与重启（`cloudpit-server.service`，PGID 子会话会被终止）、`auth.db` + WAL + SHM 备份、Owner/Writer/Reader 的实测凭据与五个面的读数。执行者不重启生产、不代写记录、不提交合成记录；本任务立案时未尝试任何维护窗动作。
