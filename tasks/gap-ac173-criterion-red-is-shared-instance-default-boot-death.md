---
id: gap-ac173-criterion-red-is-shared-instance-default-boot-death
title: AC-173 判据红是共享 e2e webServer
  在多用户默认翻转后启动即死（SHARED_INSTANCE_SESSION_SECRET_MISSING，exit 1）：给 config 的共享对显式钉
  SHARED_INSTANCE=0 并加静态钉子，判据命令与断言逐字不动
status: ready
labels:
  - gap
  - e2e
  - harness
  - shared-instance
  - auth
parent: null
children: []
extra:
  schema: execution
goal_ac: AC-173
---
## Proposal

AC-173 台账尾 2026-12-21T15:21:53.647Z 记 verdict=fail，reason 逐字为 `Process from config.webServer was not able to start. Exit code: 1`（同轮 stdout 还有 `[e2e] RESIDENT_RUN_IS_TURN=` 空值、client-root key 3b5c48afbe0a554e reused=1）；该轮 data dir 的 `test-results/.last-run.json` = `{"status":"failed","failedTests":[]}` ⇒ 一条断言都没跑，红在引导阶段。

同一轮四个 data dir（/data/home/yale/.cache/quay-e2e-tmp/quay-e2e-ueKkym、-D0QLaH、-gqAgDR、-T9hOCm，2026-12-21T15:20:29Z–15:21:53Z）的 `server.stderr.log` 尾部逐字相同：进程在 `resolveSharedInstanceSessionSecret` ← `createSharedInstanceServices` ← `mountSharedInstanceRestGate` ← `mountHttpRoutes` ← `server/main.ts` 抛 `SHARED_INSTANCE_SESSION_SECRET_MISSING` 后退出（Node.js v24.21.0，exit 1）。

机制：f1b3e67b4「feat(auth): make multi-user the shared-instance default」把 `server/modules/auth/shared-instance/mode.ts` 的解析改成 未设/空白/未知 ⇒ ENABLED（multi-user）；`gap-shared-instance-multiuser-default-flip`（done）的 AC5 只把 suite 入口（`scripts/test.sh`、`scripts/server-suite.sh` 导出 `SHARED_INSTANCE=0`）与两个自起服务器的 e2e（`e2e/mcp-settings.spec.ts`、`e2e/shared-instance-multi-browser.spec.ts` 的单用户臂）钉住，而 `playwright.config.ts` 的共享 `webServer` 对**没有点名** `SHARED_INSTANCE`。Playwright 把 `webServer.env` 合到 `process.env` 上，gate 的环境里没有该键 ⇒ 这个一次性服务器按新默认起成 multi-user，既缺 secret 又（新库）无 active Owner，在 `/health` 之前就退出，整轮判据死在引导。

本树 A/B（2026-12-21T15:2xZ，同一个已构建 bundle server-index.443c0bde…，同一临时 HOME/DATABASE_PATH/端口）：`SHARED_INSTANCE=0` ⇒ `/health` 200 且进程存活；同命令去掉该键 ⇒ exit 1、端口从未监听、stderr 带 `SHARED_INSTANCE_SESSION_SECRET_MISSING`。

为什么先前 done 的 AC-173 任务不算「修过又坏」：它们各自修的是 55s 运行预算/boot 天花板、徽标读数源、fixture workspace 缺失、beforeAll 60s 墙、净检出 WIP 崩——那些读数今天仍成立；本轮红是它们之后由默认翻转引入的**新**引导死，不是旧断言回归。因此按规则补一个新任务让判据重新为真，而不是把旧任务重开。

范围：只动 e2e 工装共享对的模式声明和一个静态钉子；`e2e/resident-running-view.spec.ts` 一个字不改；自起 shared-instance 服务器的 spec 里的 `'1'`/secret 逐字不动。

## AC

- [x] AC1 红先（应用修复前的净检出上逐字复现）：`npx playwright test e2e/resident-running-view.spec.ts` 非零退出，stderr 带 `Process from config.webServer was not able to start. Exit code: 1`；该轮 `<dataDir>/server.stderr.log` 带 `SHARED_INSTANCE_SESSION_SECRET_MISSING`，`<dataDir>/test-results/.last-run.json` 的 failedTests 为空。记录 data-dir 与日志路径。
- [x] AC2 `playwright.config.ts` 的共享 server `webServer.env` 显式写 `SHARED_INSTANCE: '0'`（字面值，不是省略），并附注释说明 Playwright 的 env 会合到 process.env、省略会继承 ambient 或新默认（与同文件 `RESIDENT_RUN_IS_TURN` 的既有写法同款）；该文件里没有任何读 `process.env` 的 `SHARED_INSTANCE` 赋值。自起服务器的 spec（settings-sidebar-reachability / shared-instance-* / mcp-settings）里的 '1'/'0' 与 secret 逐字不动。
- [x] AC3 修复后判据在合并树为绿：`npx playwright test e2e/resident-running-view.spec.ts` exit 0、spec 自报 3 passed（用例与断言逐字未改）；该轮 `<dataDir>/server.stderr.log` 不含 `SHARED_INSTANCE_SESSION_SECRET_MISSING`。
- [x] AC4 同族交叉读数：`npx playwright test e2e/resident-status-bar.spec.ts` 亦 exit 0（它同样只用共享对、不自起服务器），证明修的是共享对类而不是这一条 spec。
- [x] AC5 静态钉子（假形态必须红）：新增 server 测试（建议 `server/modules/auth/tests/e2e-shared-server-single-user.test.ts`）读取 `playwright.config.ts`，以 `DATABASE_PATH: path.join(dataDir, 'auth.db')` 为锚定位共享 server 的 `webServer` env 块（不要裸 grep `SHARED_INSTANCE`——文件注释里也出现 shared-instance 字样），断言该块把 `SHARED_INSTANCE` 赋为单用户逃生值且不来自 `process.env`；用一份删掉该键的内存副本作假形态，reader 必须报 absent。`scripts/suite-duration-baseline.tsv` 为新测试文件补一行（保持 `quay-test-script` 的 ≥90% 覆盖钉），`npm run typecheck` exit 0。
- [x] AC6 变更集不扩面：`git diff --stat` 只命中 Touches 列出的文件；`node scripts/provider-env-isolation-preflight.mjs` exit 0（该 preflight 也读 `playwright.config.ts`）。

## DoD

合并树上 AC-173 的判据命令通过（3 passed），共享 e2e server 无论 ambient `SHARED_INSTANCE` 是什么都在单用户逃生模式下启动；删掉那条显式键会让新静态钉子变红；没有修改任何 spec 文件、浏览器断言或自起 shared-instance 臂。

## Touches

- tasks/gap-ac173-criterion-red-is-shared-instance-default-boot-death.md
- playwright.config.ts
- server/modules/auth/tests/e2e-shared-server-single-user.test.ts (new)
- scripts/suite-duration-baseline.tsv

## Evidence

（本次归档前实测；绿臂是执行者的 DoD，不在此记绿）
- 台账读数：AC-173 evidence at 2026-12-21T15:21:53.647Z，verdict=fail，reason `Process from config.webServer was not able to start. Exit code: 1`。
- 四个 data dir 的 server.stderr.log 尾部一致：`Error: [ERROR] SHARED_INSTANCE_SESSION_SECRET_MISSING: shared-instance mode requires an explicit SHARED_INSTANCE_SESSION_SECRET.`，栈 `resolveSharedInstanceSessionSecret ← createSharedInstanceServices ← mountSharedInstanceRestGate ← mountHttpRoutes ← server/main.ts`。
- A/B（2026-12-21T15:2xZ）：bundle `server/node_modules/.cache/quay-e2e-build/server-index.443c0bde4c74da1c4ee6b45f593c602aea1963a776f92476c05c99b673cbf15f.mjs`，临时 HOME/DATABASE_PATH，port 45173：`SHARED_INSTANCE=0` ⇒ `/health` 200、进程仍存活；unset ⇒ 无 /health、进程已退出、stderr 含上述 code。
- 代码/历史：f1b3e67b4 改 `server/modules/auth/shared-instance/mode.ts` 默认；`playwright.config.ts` 的 `webServer.env`（SERVER_PORT/DATABASE_PATH/HOME/... 起）无 `SHARED_INSTANCE` 键。
- 本机 E2E 产物：/data/home/yale/.cache/quay-e2e-tmp/quay-e2e-{ueKkym,D0QLaH,gqAgDR,T9hOCm}/server.stderr.log。

### 执行读数（worker, 2026-12-21）

- AC1（修复前净检出，`task/gap-ac173…` 分支未改）：`npx playwright test e2e/resident-running-view.spec.ts` → exit 1，stderr 逐字 `Error: Process from config.webServer was not able to start. Exit code: 1`；data-dir `/home/yale/.cache/quay-e2e-tmp/quay-e2e-EFdchj`，`server.stderr.log` 尾部 `code: 'SHARED_INSTANCE_SESSION_SECRET_MISSING'`（`resolveSharedInstanceSessionSecret ← createSharedInstanceServices ← mountSharedInstanceRestGate ← mountHttpRoutes ← server/main.ts`），`test-results/.last-run.json` = `{"status":"failed","failedTests":[]}`。
- AC2：`playwright.config.ts:4719` 写入字面量 `SHARED_INSTANCE: '0'`；文件内 `SHARED_INSTANCE:` 赋值只有这一处，其余三处均为注释（`SHARED_INSTANCE=1` 自起臂说明）。无 `process.env.SHARED_INSTANCE` 读取。
- AC3：修复后（修复提交树）`npx playwright test e2e/resident-running-view.spec.ts` → exit 0，`3 passed (38.8s)`；data-dir `/home/yale/.cache/quay-e2e-tmp/quay-e2e-QFfu6X`，`server.stderr.log`（4285 bytes）不含 `SHARED_INSTANCE_SESSION_SECRET_MISSING`，`.last-run.json` = `{"status":"passed","failedTests":[]}`。**并入 develop 后在合并树上复跑同一命令 → exit 0，`3 passed (37.6s)`；data-dir `/home/yale/.cache/quay-e2e-tmp/quay-e2e-YdpL2l`，`server.stderr.log` 同样不含该 code，`.last-run.json` = passed。** spec 与断言未改。
- AC4：`npx playwright test e2e/resident-status-bar.spec.ts` → exit 0，`4 passed (34.3s)`；data-dir `/home/yale/.cache/quay-e2e-tmp/quay-e2e-p7r2CL`。
- AC5：新测试 `npx tsx --tsconfig server/tsconfig.json --test server/modules/auth/tests/e2e-shared-server-single-user.test.ts` → exit 0，3/3 pass（锚定 reader 1 条 + 删键假形态 1 条 + 全文件无 process.env 读取 1 条），wall 2573ms（tsx startup included），`scripts/suite-duration-baseline.tsv` 已补 `2573<TAB>server/modules/auth/tests/e2e-shared-server-single-user.test.ts`；`npm run typecheck` exit 0（含 pretypecheck tree-hygiene-clean）；`npx oxlint` 三文件 exit 0。
- AC6：`git diff --stat` = playwright.config.ts (+15) / scripts/suite-duration-baseline.tsv (+5) / 新测试文件（commit 后计入），均在 Touches；`node scripts/provider-env-isolation-preflight.mjs` → `PASS`，exit 0。
- fan-in 前置读数：`registry-bare-filename-scan --check` exit 1，报 `known-sample supervisor-bus-identity.sh not found … (carrier plugin/scripts/quay-deliver.ts drifted or scanner broken)`——这是本仓（非 quay 源码树）的既有 canary 缺失，develop 净检出同样红，机械 fan-in 记 `not-applicable`，未造 carrier 文件。`anti-drift-touches-check` → OK（4 actual files，均在 Touches）。`worker-driver --verify-run` → `no-scoped-command-declared`（not-evaluated），fan-in 直达全量 suite。

## ADR-007 dark axis

该轴仍暗,理由:本任务只改 e2e 工装的环境声明与一个静态测试，不新增生产模块/包/跨目录依赖边，不运行 ArchGuard 图分析，L_D/L_G 无本任务产生的读数。
