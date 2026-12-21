---
id: gap-shared-instance-default-rollback-criterion
title: "Shared-instance: default-flip rollout criterion reads two-boot readings,
  WAL/SHM backup and build SHA"
status: ready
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

AC-562 的判据文件 `server/modules/auth/tests/shared-instance-default-rollback.test.ts` 目前不存在，criteria 读数因此是 `Could not find ...`（2026-12-21T09:06:20Z fail）。在飞的 `gap-shared-instance-default-flip-rollout` 只承载人工维护窗 AC，未声明 `goal_ac: AC-562`，也没有任何机器可读的 rollout 判据。本任务把「读取 rollout 证据」做成可执行判据：新增该测试文件，并对一个已提交的 rollout 证据 JSON 断言——两段真实启动（多用户臂显式 `SHARED_INSTANCE=1`；逃生开关臂 `SHARED_INSTANCE=0`）的 shared/login/health 读数、`auth.db` 连同 `-wal`/`-shm` 的备份清单（逐文件 sha256 + 字节数）、以及 `dist-server/build-info.json` 与 `dist/build-info.json` 的 gitSha 等于证据记录的 source HEAD；再用 `git merge-base --is-ancestor <recorded-sha> HEAD` 证明记录的 HEAD 属于本仓库历史（不把某个固定 sha 钉成时刻炸弹）。证据由一次隔离的真实两段启动采集：临时 `DATABASE_PATH`、provision Owner/Writer/Reader、先 `npm run build` 再启动、停服后连同 WAL/SHM 复制；不重启生产、不写运行时源码。生产 rollout 记录（维护窗、三角色 + WebSocket + MCP + OAuth consent + Settings 实测）只能由人提供：`productionRollout` 为 null 时判据以显式「human-supplied production rollout evidence absent」exit 1，未提供即不得 achieved。默认翻转任务尚未落地，故多用户臂按 runbook 的 rehearsal 使用显式 `SHARED_INSTANCE=1`；本任务不声明 `depends_on`。

<!-- dedup-ref --> 机制去重（2026-12-21 立案实测）：`grep -rl "^goal_ac: AC-562" tasks/*.md` → 0 命中，无在飞任务认领 AC-562。相关任务 `gap-shared-instance-default-flip-rollout`（todo）只做人工 rollout 与文档，未声明该 AC；本任务与该任务 separate：机械判据与证据工件归本任务，人工维护窗归该任务，两者并行、互不依赖。merge-candidate（`task-granularity-advice --touches server/modules/auth/tests/shared-instance-default-rollback.test.ts --touches docs/evidence/shared-instance-default-migration/rollout-exercise.json`）→ `peers: []`，separate。

## AC

- [ ] AC1 `SHARED_INSTANCE_ROLLOUT_REQUIRE_PRODUCTION=0 npx tsx --tsconfig server/tsconfig.json --test server/modules/auth/tests/shared-instance-default-rollback.test.ts` exit 0：证据形状用例断言 `docs/evidence/shared-instance-default-migration/rollout-exercise.json` 的 `source.headSha` 为 40 位十六进制、两段 `build.*BuildInfoGitSha` 均等于它、记录 sha 经 `git merge-base --is-ancestor` 属于 HEAD 历史、`backup.files` 恰含 `auth.db`/`auth.db-wal`/`auth.db-shm` 且各有 64 位 sha256 与 `auth.db` 字节数 > 0、`boots.multiUser`（health 200 / session 401 / login POST 401 / auth status 200）与 `boots.singleUserEscapeHatch`（health 200 / session 302 / login POST 404 / auth status 200）逐项相等。
- [ ] AC2 `npx tsx --tsconfig server/tsconfig.json --test server/modules/auth/tests/shared-instance-default-rollback.test.ts` 对已提交证据（`productionRollout: null`）exit 1，且 stderr 含 `human-supplied production rollout evidence absent`；`SHARED_INSTANCE_ROLLOUT_EVIDENCE=<临时副本>`（补一条合成 `productionRollout` 记录，仅临时目录、不提交）时 exit 0——fail-closed 与放行两条分支都被真实走过。
- [ ] AC3 生产 rollout 证据（人工维护窗：备份、build、重启、Owner/Writer/Reader + WebSocket + MCP + OAuth consent + Settings 读数）由人写入 `productionRollout`；未提供前判据保持红色、本任务不得标 done。（待外部）

## DoD

AC-562 从「测试文件不存在」变成一条真实证据判据：它解析已提交的 rollout 证据，钉住两段启动的 shared/login/health 读数、含 WAL/SHM 的备份清单和 build SHA == 记录的 source HEAD，并在没有人类提供的生产 rollout 记录时拒绝通过。剩余唯一门槛是生产维护窗本身；本任务不改任何运行时源码，也不代写生产证据。

## Touches

- tasks/gap-shared-instance-default-rollback-criterion.md
- server/modules/auth/tests/shared-instance-default-rollback.test.ts (new)
- docs/evidence/shared-instance-default-migration/rollout-exercise.json (new)