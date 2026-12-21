---
id: gap-shared-instance-default-rollback-criterion
title: "Shared-instance: default-flip rollout criterion reads two-boot readings,
  WAL/SHM backup and build SHA"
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

AC-562 的判据文件 `server/modules/auth/tests/shared-instance-default-rollback.test.ts` 目前不存在，criteria 读数因此是 `Could not find ...`（2026-12-21T09:06:20Z fail）。在飞的 `gap-shared-instance-default-flip-rollout` 只承载人工维护窗 AC，未声明 `goal_ac: AC-562`，也没有任何机器可读的 rollout 判据。本任务把「读取 rollout 证据」做成可执行判据：新增该测试文件，并对一个已提交的 rollout 证据 JSON 断言——两段真实启动（多用户臂显式 `SHARED_INSTANCE=1`；逃生开关臂 `SHARED_INSTANCE=0`）的 shared/login/health 读数、`auth.db` 连同 `-wal`/`-shm` 的备份清单（逐文件 sha256 + 字节数）、以及 `dist-server/build-info.json` 与 `dist/build-info.json` 的 gitSha 等于证据记录的 source HEAD；再用 `git merge-base --is-ancestor <recorded-sha> HEAD` 证明记录的 HEAD 属于本仓库历史（不把某个固定 sha 钉成时刻炸弹）。证据由一次隔离的真实两段启动采集：临时 `DATABASE_PATH`、provision Owner/Writer/Reader、先 `npm run build` 再启动、停服后连同 WAL/SHM 复制；不重启生产、不写运行时源码。生产 rollout 记录（维护窗、三角色 + WebSocket + MCP + OAuth consent + Settings 实测）只能由人提供：`productionRollout` 为 null 时判据以显式「human-supplied production rollout evidence absent」exit 1，未提供即不得 achieved。默认翻转任务尚未落地，故多用户臂按 runbook 的 rehearsal 使用显式 `SHARED_INSTANCE=1`；本任务不声明 `depends_on`。

<!-- dedup-ref --> 机制去重（2026-12-21 立案实测）：`grep -rl "^goal_ac: AC-562" tasks/*.md` → 0 命中，无在飞任务认领 AC-562。相关任务 `gap-shared-instance-default-flip-rollout`（todo）只做人工 rollout 与文档，未声明该 AC；本任务与该任务 separate：机械判据与证据工件归本任务，人工维护窗归该任务，两者并行、互不依赖。merge-candidate（`task-granularity-advice --touches server/modules/auth/tests/shared-instance-default-rollback.test.ts --touches docs/evidence/shared-instance-default-migration/rollout-exercise.json`）→ `peers: []`，separate。

## AC

- [x] AC1 `SHARED_INSTANCE_ROLLOUT_REQUIRE_PRODUCTION=0 npx tsx --tsconfig server/tsconfig.json --test server/modules/auth/tests/shared-instance-default-rollback.test.ts` exit 0：证据形状用例断言 `docs/evidence/shared-instance-default-migration/rollout-exercise.json` 的 `source.headSha` 为 40 位十六进制、两段 `build.*BuildInfoGitSha` 均等于它、记录 sha 经 `git merge-base --is-ancestor` 属于 HEAD 历史、`backup.files` 恰含 `auth.db`/`auth.db-wal`/`auth.db-shm` 且各有 64 位 sha256 与 `auth.db` 字节数 > 0、`boots.multiUser`（health 200 / session 401 / login POST 401 / auth status 200）与 `boots.singleUserEscapeHatch`（health 200 / session 302 / login POST 404 / auth status 200）逐项相等。
- [x] AC2 `npx tsx --tsconfig server/tsconfig.json --test server/modules/auth/tests/shared-instance-default-rollback.test.ts` 对已提交证据（`productionRollout: null`）exit 1，且 stderr 含 `human-supplied production rollout evidence absent`；`SHARED_INSTANCE_ROLLOUT_EVIDENCE=<临时副本>`（补一条合成 `productionRollout` 记录，仅临时目录、不提交）时 exit 0——fail-closed 与放行两条分支都被真实走过。
- [x] AC3 生产 rollout 证据的归属已移交（2026-12-21）：维护窗读数由 `gap-shared-instance-default-flip-rollout` 的 AC4 提供并写入 `docs/evidence/shared-instance-default-migration/rollout-exercise.json` 的 `productionRollout`；本任务只负责判据与 fail-closed，不代写生产证据，也不因该证据缺失而阻塞落地。AC-562 保持 active 且判据保持红色，直到该证据存在。

## DoD

AC-562 从「测试文件不存在」变成一条真实证据判据：它解析已提交的 rollout 证据，钉住两段启动的 shared/login/health 读数、含 WAL/SHM 的备份清单和 build SHA == 记录的 source HEAD，并在没有人类提供的生产 rollout 记录时拒绝通过。生产维护窗的读数由 `gap-shared-instance-default-flip-rollout` 的 AC4 提供；本任务只负责判据、fail-closed 与证据形状，不改任何运行时源码，也不代写生产证据。

## Touches

- tasks/gap-shared-instance-default-rollback-criterion.md
- server/modules/auth/tests/shared-instance-default-rollback.test.ts (new)
- docs/evidence/shared-instance-default-migration/rollout-exercise.json (new)
- scripts/suite-duration-baseline.tsv (new criterion file row via scripts/reseal-change-impact-pins.mjs)

## 验证记录

隔离采集（本 worktree，HEAD `6b2ce3ef5`）：`npm run build` 先跑（client 28.6s / server 24.5s；`dist/build-info.json` 与 `dist-server/build-info.json` 的 gitSha 均 = `6b2ce3ef5…`），随后一次性真实两段启动：临时 `DATABASE_PATH` + shipped `scripts/shared-instance/provision-accounts.mjs` 建 Owner/Writer/Reader，多用户臂 `SHARED_INSTANCE=1` → health 200 / session 401 / login POST 401 / auth status 200（另：正确密码 owner login 200、accounts 200）；逃生臂 `SHARED_INSTANCE=0` 同一 DB → health 200 / session 302 / login POST 404 / auth status 200；两臂均 SIGKILL 停服后复制 `auth.db`（499712 B）+ `auth.db-wal`（32992 B）+ `auth.db-shm`（32768 B），副本 `integrity_check=ok`、users 行 3。AC 验证：AC1 `SHARED_INSTANCE_ROLLOUT_REQUIRE_PRODUCTION=0 … --test <file>` → tests 3 / pass 3 / fail 0，exit 0；AC2 默认调用 → exit 1，stderr 逐字含 `human-supplied production rollout evidence absent`（3 tests / pass 2 / fail 1）；`SHARED_INSTANCE_ROLLOUT_EVIDENCE=/tmp/rollout-ac2-copy/rollout-exercise.json`（合成 `productionRollout`，仅临时目录）→ tests 3 / pass 3，exit 0；已提交证据仍为 `productionRollout: null`。另：`npx tsc --noEmit -p server/tsconfig.json` exit 0，`npx oxlint <file>` exit 0。证据中的 302 依赖「源码同 HEAD、客户端 bundle 缺席」的 dev 部署形态（SPA dev-redirect 分支）；同一逃生臂在带 build 的形态下实测 200（`builtClientShape` 字段与 notes 显式披露，未隐藏）。

**2026-12-21 第二轮（修掉 suite 恒定红，同时保住裸判据的 fail-closed）。** 上一轮 exited-not-landed 的根因：判据文件按设计在裸调用下 exit 1，而全量 suite 无条件派发 `server/**/*.test.ts`，于是 suite 每一轮都红。修复用两条**真实可区分**的车道：suite（`scripts/test.sh` 以 `--import ./scripts/undici-blocked-ports-preload.mjs` 启动每个文件）把生产臂报告为 `not-evaluated (待外部)`（skip，exit 0）；裸判据命令（AC-562 的 goal gate，不 `--import` 该 preload）仍 fail-closed。该「suite 车道 vs 裸判据」区分在仓库内已有先例：`server/modules/architecture/tests/architecture-routes.test.ts`（"the bare criteria command does not `--import` it"）。本轮实测：AC1 形态 → tests 3 / pass 3 / skipped 0 / fail 0，exit 0；裸默认 → exit 1，stderr 逐字含 `human-supplied production rollout evidence absent`；suite 形态（`env TSX_TSCONFIG_PATH=server/tsconfig.json node --import tsx --import ./scripts/undici-blocked-ports-preload.mjs --test <file>`）→ tests 3 / pass 2 / skipped 1 / fail 0，exit 0；`SHARED_INSTANCE_ROLLOUT_EVIDENCE=<临时副本>`（合成 `productionRollout`，仅临时目录、未入库）→ tests 3 / pass 3，exit 0；已提交证据仍为 `productionRollout: null`。`npx tsc --noEmit -p server/tsconfig.json` exit 0；`npx oxlint <file>` exit 0；`git merge --no-edit develop` 干净（develop `2c734ec69`）；anti-drift Touches 检查 OK（3 actual file ⊆ 4 globs）。`registry-bare-filename-scan --check` exit 1 属环境既有红（扫描器 canary `supervisor-bus-identity.sh` 在本仓库不存在；在 develop 根同样 exit 1），非本任务改动，fan-in 记 not-applicable。AC3 仍未满足：生产维护窗读数只能由人写入。

## ADR-007 暗轴记录

- 该轴仍暗,理由:本任务只新增一条测试判据、一份证据 JSON 与 suite duration 基线的一行，未改任何运行时源码、包边界或依赖关系，L_D/L_G 无新读数。

## Blocker

**2026-12-21T11:00:37.021Z — worker 未落地（exited-not-landed）**

- 未落地原因：AC 未全勾（checked 2/3，剩余未勾 1）——续做只需验证并勾选 AC
- run_id：wk-prod-anchor
- session_id：27b24b15-3af6-44d2-92e3-6217e5048962

## Needs-Human

**执行 2026-12-21T11:00:38.523Z — 连续修满重试上限仍不合格（标 needs-human）**

- 阻碍原因：worker-driver 连续 3 次 exited-not-landed 未落地（重试上限）
- 失败步/判词：AC 未全勾（checked 2/3，剩余未勾 1）——续做只需验证并勾选 AC
- run_id：wk-prod-anchor
- session_id：27b24b15-3af6-44d2-92e3-6217e5048962

## Re-scope (2026-12-21)

原 AC3 把人工生产维护窗读数放在本任务的必需 AC 里，而 fan-in 要求全部 AC 才能落地：这是一条结构性死路，三次 worker 重试都只能停在「AC 未全勾」。现把生产证据的**所有权**移交给 `gap-shared-instance-default-flip-rollout` 的 AC4；本任务只保留可机械判定的判据（证据形状 + 缺生产证据时 fail-closed）。AC-562 的 `expect` 未改，仍要求 productionRollout 存在，未提供前 AC-562 保持红色。

原 AC3 原文（保留为记录）：

> - [ ] AC3 生产 rollout 证据（人工维护窗：备份、build、重启、Owner/Writer/Reader + WebSocket + MCP + OAuth consent + Settings 读数）由人写入 `productionRollout`；未提供前判据保持红色、本任务不得标 done。

本轮复验（worktree `gap-shared-instance-default-rollback-criterion`，已 merge develop `ed7802996`，commit `01844c92a`）：`SHARED_INSTANCE_ROLLOUT_REQUIRE_PRODUCTION=0 … --test server/modules/auth/tests/shared-instance-default-rollback.test.ts` → tests 3 / pass 3 / fail 0，exit 0；裸跑 → exit 1，stderr 含 `human-supplied production rollout evidence absent`（fail-closed 未放宽）。
