---
id: gap-ac540-scripts-lane-shared-instance-boot-death
title: AC-540 判据的 scripts
  相红是进程测试自起服务器继承共享实例默认（SHARED_INSTANCE_SESSION_SECRET_MISSING）：voice-capture-process-check
  的 childEnv/baseEnv 显式钉 SHARED_INSTANCE=0，判据命令逐字不动
status: ready
labels: []
parent: null
children: []
extra: {}
---
## Proposal

AC-540 的判据 `node scripts/shared-instance/final-acceptance.mjs`（GOAL-067 / MU-12）在干净树 `ff6afc43e` + 本任务合并树上直跑，2026-12-21T15:46Z 读数：`__ACCEPTANCE_STEP__ typecheck exit=0 elapsed_ms=47751`，`__ACCEPTANCE_STEP__ suite exit=1 elapsed_ms=675894`，browser 步未执行，`EXIT=1`。server 相 `# tests 717 / # pass 717 / # fail 0` 全绿；scripts 相 `ℹ tests 944 / ℹ pass 940 / ℹ fail 4`，4 条 fail 全在 `scripts/voice-capture-process-check.false-forms.test.mjs`：

- `✖ AC5 assembly-not-wired: green before the mutation, red on capture.lines after` — `the UNMUTATED copy exited 2 (attempts=3)`
- `✖ AC5 startup-line-missing: green before the mutation, red on startup.text.count after` — 同上
- `✖ AC-148 real-db attribution: a foreign one-shot writer is not charged to the criterion` — `the criterion exited 2 (attempts=3)`
- `✖ AC-148 negative control: a child that inherits the real database reds on OWNERSHIP, not timing` — `the UNMUTATED copy exited 2 (attempts=3)`

四条子进程 stderr 逐字相同：`voice-capture-process-check: could not make the measurement happen — the service never printed "Cloudpit Server - Ready" within 40000 ms for VOICE_CAPTURE=text`，尾部 `Error: [ERROR] SHARED_INSTANCE_SESSION_SECRET_MISSING: shared-instance mode requires an explicit SHARED_INSTANCE_SESSION_SECRET.`，栈 `resolveSharedInstanceSessionSecret ← createSharedInstanceServices ← mountSharedInstanceRestGate ← mountHttpRoutes ← server/main.ts`（Node.js v24.21.0，exit 2）。

根因（读数，不是推断）：`f1b3e67b4`「feat(auth): make multi-user the shared-instance default」把未设 `SHARED_INSTANCE` 解析成 multi-user（`server/modules/auth/shared-instance/mode.ts` → `{ enabled: true, source: 'default' }`）。该 flip 的 AC5 只钉了 `scripts/test.sh` 与 `scripts/server-suite.sh` 的 `export SHARED_INSTANCE=0`，漏了 `package.json` 的 `test:scripts`（`node --test "scripts/**/*.test.mjs"`，无该 export）。`scripts/voice-capture-process-check.mjs` 的 `childEnv`（第 497–512 行）把 `process.env` 全量拷给子服务器、只清 `NO_COLOR`；`scripts/voice-capture-process-check.false-forms.test.mjs` 的 `baseEnv()`（第 355–376 行）同样透传 `process.env`、只删 `DATABASE_PATH/NO_COLOR/NODE_TEST_CONTEXT`——两者都不删也不设 `SHARED_INSTANCE`，于是自起服务器按新默认起成 multi-user，缺 secret 在绑定端口前退出，`/health` 从未监听，4 条用例死在引导。

A/B（同一合并树、同一 `node --test` 命令）：`SHARED_INSTANCE=0 node --test scripts/voice-capture-process-check.false-forms.test.mjs` ⇒ `ℹ tests 5 / ℹ pass 5 / ℹ fail 0`，exit 0；不带该键（即 `npm run test:scripts` / 判据 scripts 相）⇒ 上述 4 fail、exit 1。机制确定。

同族但不同文件（不重叠、不互相覆盖）：`gap-ac173-criterion-red-is-shared-instance-default-boot-death`（done）修 `playwright.config.ts` 共享 e2e webServer；`gap-ac182-criterion-red-is-shared-instance-default-boot-death`（ready）修 server 相 `activity-heartbeat.process.test.ts` 的 `bootServer`。本任务只改 scripts 相的 voice-capture 进程工装。

## Plan

1. 红先：在干净合并树上跑 `node scripts/shared-instance/final-acceptance.mjs`，记录 suite 相 `ℹ tests 944 / pass 940 / fail 4`、四条 fail 名与子进程 stderr 的 `SHARED_INSTANCE_SESSION_SECRET_MISSING` 栈。
2. 修复面收窄：`scripts/voice-capture-process-check.mjs` 的 `childEnv` 先 `delete childEnv.SHARED_INSTANCE; delete childEnv.SHARED_INSTANCE_SESSION_SECRET;`（清 ambient 继承），再写死字面量 `childEnv.SHARED_INSTANCE = '0'`；`scripts/voice-capture-process-check.false-forms.test.mjs` 的 `baseEnv()` 做同样两删一写。判据命令、断言、`STARTUP_TIMEOUT_MS`/阈值逐字不动。
3. 绿：`SHARED_INSTANCE` 不设的情况下跑 `npm run test:scripts`（或至少 `node --test scripts/voice-capture-process-check.false-forms.test.mjs`）⇒ exit 0、`tests 5 / pass 5 / fail 0`；再跑完整 `node scripts/shared-instance/final-acceptance.mjs` ⇒ 三步 `exit=0`、`__ACCEPTANCE_OK__`，记录 suite tests/pass/fail 与 e2e passed。
4. 假形态：临时删掉 `childEnv.SHARED_INSTANCE = '0'` 这一行且 ambient 不设该键，同一判据必须重新在引导处红（stderr 含 `SHARED_INSTANCE_SESSION_SECRET_MISSING`）；恢复后回到绿。
5. 不扩面：`git diff --stat` 只命中 Touches；`npm run typecheck` exit 0；不改任何产品代码、不改断言、不放宽 `scripts/tsconfig.json`。

## AC

- [ ] AC1 红可复现：干净合并树 `node scripts/shared-instance/final-acceptance.mjs` 的 suite 相 exit 1，`ℹ tests 944 / pass 940 / fail 4`，4 条 fail 全在 `scripts/voice-capture-process-check.false-forms.test.mjs`，子进程 stderr 含 `SHARED_INSTANCE_SESSION_SECRET_MISSING` 且栈起点为 `resolveSharedInstanceSessionSecret ← createSharedInstanceServices ← mountSharedInstanceRestGate ← mountHttpRoutes ← server/main.ts`。记录退出码与日志路径。
- [ ] AC2 修复面显式：`scripts/voice-capture-process-check.mjs` 的 `childEnv` 与 `scripts/voice-capture-process-check.false-forms.test.mjs` 的 `baseEnv()` 均 delete 继承的 `SHARED_INSTANCE`/`SHARED_INSTANCE_SESSION_SECRET` 并以字面量 `SHARED_INSTANCE = '0'` 走单用户逃生；两文件内不存在从 `process.env` 透传 `SHARED_INSTANCE` 的赋值（精确 `grep -n SHARED_INSTANCE` 读数）。
- [ ] AC3 修复后绿：ambient 不设 `SHARED_INSTANCE` 时 `npm run test:scripts` exit 0（`pass 944 / fail 0`），且完整 `node scripts/shared-instance/final-acceptance.mjs` exit 0、stdout 三条 `__ACCEPTANCE_STEP__ <label> exit=0` 与 `__ACCEPTANCE_OK__ typecheck;suite;browser-acceptance`；记录 suite `tests/pass/fail` 与 E2E `passed` 墙钟。
- [ ] AC4 假形态 load-bearing：删掉任一 `SHARED_INSTANCE = '0'` 字面量且 ambient 不设该键，重跑判据必须重新非零退出、stderr 重新出现 `SHARED_INSTANCE_SESSION_SECRET_MISSING`；恢复后回到 AC3 的绿。记录两份读数。
- [ ] AC5 不扩面 + 类型门：`git diff --stat` 只命中 Touches 列出的文件；`npm run typecheck` exit 0；没有修改任何断言/阈值/产品代码，也没有放宽 `scripts/tsconfig.json`。

## DoD

AC-540 的判据命令在合并树上自洽地通过：typecheck → 全量 suite → 三浏览器 E2E 三步 exit 0，且 scripts 相不再依赖 ambient 是否设了 `SHARED_INSTANCE`（自起服务器显式单用户逃生）；删掉任一显式键会让判据重新在引导处红（假形态已实测）；没有修改任何断言、阈值或产品代码。

## Touches

- tasks/gap-ac540-scripts-lane-shared-instance-boot-death.md (self)
- scripts/voice-capture-process-check.mjs
- scripts/voice-capture-process-check.false-forms.test.mjs

## Evidence

（立案前实测，2026-12-21T15:46–15:53Z）
- 判据：`node scripts/shared-instance/final-acceptance.mjs`（worktree `gap-ac540-final-acceptance-docs-wip-typecheck`，HEAD 合并 develop `ff6afc43e`）→ `__ACCEPTANCE_STEP__ typecheck exit=0 elapsed_ms=47751`；`__ACCEPTANCE_STEP__ suite exit=1 elapsed_ms=675894`；`EXIT=1`。日志 `/tmp/ac540-worktree.log`。
- server 相：`# tests 717 / # pass 717 / # fail 0`；scripts 相：`ℹ tests 944 / ℹ pass 940 / ℹ fail 4`。
- 4 条 fail：`AC5 assembly-not-wired`、`AC5 startup-line-missing`、`AC-148 real-db attribution`、`AC-148 negative control`；子进程 stderr 尾 `Error: [ERROR] SHARED_INSTANCE_SESSION_SECRET_MISSING …`，栈 `resolveSharedInstanceSessionSecret ← createSharedInstanceServices ← mountSharedInstanceRestGate ← mountHttpRoutes ← server/main.ts`。
- A/B：`SHARED_INSTANCE=0 node --test scripts/voice-capture-process-check.false-forms.test.mjs` ⇒ `ℹ tests 5 / pass 5 / fail 0`，exit 0（日志 `/tmp/vc-with0.log`）；不带该键 ⇒ 4 fail、exit 1。
- 代码：`scripts/voice-capture-process-check.mjs:497-512` 的 `childEnv` 全量拷贝 `process.env`、只清 `NO_COLOR`；`scripts/voice-capture-process-check.false-forms.test.mjs:355-376` 的 `baseEnv()` 只删 `DATABASE_PATH/NO_COLOR/NODE_TEST_CONTEXT`；`package.json` 的 `test:scripts` 无 `SHARED_INSTANCE=0` export（flip `f1b3e67b4` 的 AC5 只钉了 `scripts/test.sh`、`scripts/server-suite.sh`）。

## ADR-007 dark axis

该轴仍暗,理由:本任务只改 scripts 相进程测试的环境清理与逃生字面量，不动 server/src/shared 的模块边界或导入图，没有可读的 L_D/L_G 增删读数。
