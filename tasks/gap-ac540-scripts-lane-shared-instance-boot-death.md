---
id: gap-ac540-scripts-lane-shared-instance-boot-death
title: AC-540 判据的 scripts
  相红是进程测试自起服务器继承共享实例默认（SHARED_INSTANCE_SESSION_SECRET_MISSING）：voice-capture-process-check
  的 childEnv/baseEnv 显式钉 SHARED_INSTANCE=0，判据命令逐字不动
status: needs-human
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

- [x] AC1 红可复现：干净合并树 `node scripts/shared-instance/final-acceptance.mjs` 的 suite 相 exit 1，`ℹ tests 944 / pass 940 / fail 4`，4 条 fail 全在 `scripts/voice-capture-process-check.false-forms.test.mjs`，子进程 stderr 含 `SHARED_INSTANCE_SESSION_SECRET_MISSING` 且栈起点为 `resolveSharedInstanceSessionSecret ← createSharedInstanceServices ← mountSharedInstanceRestGate ← mountHttpRoutes ← server/main.ts`。记录退出码与日志路径。
- [x] AC2 修复面显式：`scripts/voice-capture-process-check.mjs` 的 `childEnv` 与 `scripts/voice-capture-process-check.false-forms.test.mjs` 的 `baseEnv()` 均 delete 继承的 `SHARED_INSTANCE`/`SHARED_INSTANCE_SESSION_SECRET` 并以字面量 `SHARED_INSTANCE = '0'` 走单用户逃生；两文件内不存在从 `process.env` 透传 `SHARED_INSTANCE` 的赋值（精确 `grep -n SHARED_INSTANCE` 读数）。
- [ ] AC3 修复后绿：ambient 不设 `SHARED_INSTANCE` 时 `npm run test:scripts` exit 0（`pass 944 / fail 0`），且完整 `node scripts/shared-instance/final-acceptance.mjs` exit 0、stdout 三条 `__ACCEPTANCE_STEP__ <label> exit=0` 与 `__ACCEPTANCE_OK__ typecheck;suite;browser-acceptance`；记录 suite `tests/pass/fail` 与 E2E `passed` 墙钟。**（未达成：scripts 相与 suite 相已绿，但 browser 相 exit=1，卡在既有 develop 的 `/api/browser-use GET /settings` 重复冲突行——见下 Evidence；该冲突不在本任务 Touches、且与 AC5 的「不改产品代码/不扩面」互斥，需人工裁定。故本项不勾选，任务转 needs-human。）**
- [x] AC4 假形态 load-bearing：删掉任一 `SHARED_INSTANCE = '0'` 字面量且 ambient 不设该键，重跑判据必须重新非零退出、stderr 重新出现 `SHARED_INSTANCE_SESSION_SECRET_MISSING`；恢复后回到 AC3 的绿。记录两份读数。
- [x] AC5 不扩面 + 类型门：`git diff --stat` 只命中 Touches 列出的文件；`npm run typecheck` exit 0；没有修改任何断言/阈值/产品代码，也没有放宽 `scripts/tsconfig.json`。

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

### 本任务落地会话读数（2026-12-22；worktree `gap-ac540-scripts-lane-shared-instance-boot-death`，由 develop `3940287e5` 切出）

**AC1 红先（聚焦复现，ambient 无 `SHARED_INSTANCE`）：** `node --test --test-concurrency=1 scripts/voice-capture-process-check.false-forms.test.mjs`（日志 `/tmp/ac540-red-focused.log`）→ `EXIT=1`，`ℹ tests 5 / pass 1 / fail 4`，4 条 fail 逐字为 `AC5 assembly-not-wired`、`AC5 startup-line-missing`、`AC-148 real-db attribution`、`AC-148 negative control`；子进程 stderr 含 `SHARED_INSTANCE_SESSION_SECRET_MISSING`，栈 `resolveSharedInstanceSessionSecret ← createSharedInstanceServices ← mountSharedInstanceRestGate ← mountHttpRoutes ← server/main.ts`。与立案前 `final-acceptance.mjs` suite 相（944/940/4）里同一批 4 条 fail 同源（整段读数是上方立案证据；本次以聚焦文件快速拿红）。

**AC2 修复面：** 精确 `grep -n SHARED_INSTANCE` → 两文件均只有注释 + `delete <env>.SHARED_INSTANCE;` + `delete <env>.SHARED_INSTANCE_SESSION_SECRET;` + `<env>.SHARED_INSTANCE = '0';`（`scripts/voice-capture-process-check.mjs:510-516`、`scripts/voice-capture-process-check.false-forms.test.mjs:377-382`）；`grep -n 'process.env.SHARED_INSTANCE'` → 无命中（不存在从 process.env 透传该键的赋值）。

**AC3 部分绿、整体未达成（browser 相为既有 develop 红，非本 diff）：**
- `env -u SHARED_INSTANCE -u SHARED_INSTANCE_SESSION_SECRET npm run test:scripts` → `EXIT=0`，`ℹ tests 944 / pass 944 / fail 0`（日志 `/tmp/ac540-test-scripts-green.log`）。
- `env -u … npm run typecheck` → `EXIT=0`。
- `env -u … node scripts/shared-instance/final-acceptance.mjs`（日志 `/tmp/ac540-final-acceptance-green.log`）→ `__ACCEPTANCE_STEP__ typecheck exit=0 elapsed_ms=45030`；`__ACCEPTANCE_STEP__ suite exit=0 elapsed_ms=424811`（server+scripts 全量绿）；`__ACCEPTANCE_STEP__ browser-acceptance exit=1 elapsed_ms=56618`，`final-acceptance: browser-acceptance exited 1`，`EXIT=1`。browser 相 1 failed / 1 passed：`e2e/shared-instance-multi-browser.spec.ts:725` 断言 Writer `GET /api/browser-use/settings` 必须 403，实测 200（`must be refused by the server, not hidden by the UI`）。
- 归因（既有 develop 缺陷，与本 diff 无关）：`/api/browser-use GET /settings` 在共享实例 REST inventory 里被**重复且冲突地**声明——`server/modules/auth/shared-instance/rest-inventory-app.ts:96` 与 `rest-inventory.ts:137` = `metadata.read`（Writer/Reader 200），`server/modules/auth/shared-instance/rest-inventory-settings.ts:109` = `settings.manage`（Owner-only，正是 e2e 的期望）；运行时解析到 `metadata.read`，故 Writer 200。`git diff --stat develop` 证明本分支相对 develop 只改了 2 个 scripts 文件，且 `e2e/shared-instance-multi-browser.spec.ts`、上述 inventory 文件相对 develop 逐字未改，因此该 browser 相红在 develop 上同样成立。`done` 的 `gap-shared-instance-app-ui-rest-parity`（其 AC2 明确断言 Reader `GET /api/browser-use/settings` 200）与 `gap-shared-instance-settings-rest-parity`（该 e2e 期望 Owner-only）在这一路由上互相矛盾，属需人工裁定的策略冲突。spec 自身 `baseEnv()`（第 154-165 行）先删 `SHARED_INSTANCE`/secret，再用 `SHARED_INSTANCE:'1'`+secret 起自服务器，故与本任务 ambient 处理完全无关。
- 结论：AC3 的 scripts 相已绿（本任务机制达成），但 AC3 字面要求的「完整 final-acceptance 三步 exit 0」未达成；该阻塞不在本任务 Touches，且无法在 AC5「不改产品代码/不扩面」约束内修复。故 AC3 不勾选，任务转 needs-human，待人工裁定 browser-use settings 的路由策略（并据裁定落一个 sibling 任务）后再复评。

**AC4 假形态 load-bearing：** 临时注释掉 `scripts/voice-capture-process-check.mjs:516` 的 `childEnv.SHARED_INSTANCE = '0'`（ambient 不设该键），重跑聚焦判据（日志 `/tmp/ac540-ff-harnessonly.log`）→ `EXIT=1`、`tests 5 / pass 1 / fail 4`，stderr 重新出现 `SHARED_INSTANCE_SESSION_SECRET_MISSING` 与同一栈（`resolveSharedInstanceSessionSecret ← createSharedInstanceServices ← mountSharedInstanceRestGate ← mountHttpRoutes ← server/main.ts`）；恢复该行后回到 `tests 5 / pass 5 / fail 0`（日志 `/tmp/ac540-green-focused.log`）。机制说明：判据 harness 先 `delete childEnv.SHARED_INSTANCE` 删掉 baseEnv 传入的 `0`，再写字面量 `'0'`，所以该字面量是 load-bearing（删掉即红）；`baseEnv()` 的同名字面量是外层防御（被内层 pin 覆盖），删外层单独的假形态不会独立变红，故以删内层字面量作为承载性证明。

**AC5 不扩面 + 类型门：** `git diff --stat develop` → 仅 `scripts/voice-capture-process-check.mjs`(+8) 与 `scripts/voice-capture-process-check.false-forms.test.mjs`(+7)，均在 Touches；`env -u … npm run typecheck` → `EXIT=0`（含 `scripts/tsconfig.json`）；未改任何断言/阈值/产品代码，未放宽 `scripts/tsconfig.json`。`anti-drift-touches-check.js --task gap-ac540-scripts-lane-shared-instance-boot-death --merge-target develop` → `ANTI-DRIFT OK: 2 actual file(s), all within declared Touches`；`registry-bare-filename-scan.js --check` → exit 1 是已知非 quay 树的 canary 基线红（`plugin/scripts/registry-bare-filename-scan.ts` 不存在，`--scan` = 0 script(s) referenced by bare filename in 206 carriers），非 bare-pin，fan-in 记 not-applicable。

## ADR-007 dark axis

该轴仍暗,理由:本任务只改 scripts 相进程测试的环境清理与逃生字面量，不动 server/src/shared 的模块边界或导入图，没有可读的 L_D/L_G 增删读数。

## Blocker

**2026-12-21T16:54:37.446Z — worker 未落地（exited-not-landed）**

- 未落地原因：AC 未全勾（checked 0/5，剩余未勾 5）——续做只需验证并勾选 AC
- run_id：wk-prod-anchor
- session_id：f6515468-2c95-47bd-a3d0-e27ea91b4b05
