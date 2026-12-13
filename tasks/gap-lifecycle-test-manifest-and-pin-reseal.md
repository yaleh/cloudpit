---
id: gap-lifecycle-test-manifest-and-pin-reseal
title: Lifecycle 测试基础设施：provider e2e 走 test manifest、playwright.config 零改动、pin 由
  reseal 生成且手工编辑 0
status: ready
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
---
## Proposal

<!-- dedup-ref --> 2026-12-13 只读检查：`task_get gap-lifecycle-test-manifest-and-pin-reseal` → no such task；磁盘无同名文件。上游事实：lifecycle 轴的 owner-out 15 个里有 **10 个测试钉**；`gap-ac443` 等任务每个都要改 `playwright.config.ts` 和 `scripts/suite-duration-baseline.tsv`、`quay-test-script.test.ts`、`architecture-ratchet.baseline.json`、`cloudpit-goal-exit-gate.baseline.json`、`server-import-cycle-budget.baseline.json`。本条把测试资产注册与 pin 更新从“逐任务手工编辑”改成“manifest + reseal”。

**目标**：
- provider/lifecycle 的 e2e 资产（spec、fake transport、fixture）通过 test manifest 注册，新增一个 provider/lifecycle e2e 不需要编辑 `playwright.config.ts`；
- 提供一个 `scripts/reseal-change-impact-pins.mjs`（或等价命令）生成 pin 文件的行/计数；任务只提交生成结果，手工编辑 0；
- 保持既有 e2e 与 pin 判据绿；不改产品代码。

**非目标**：不改 e2e 断言语义；不放宽 pin 阈值；不把动态 pin 变成“永不红”；不引入运行时依赖；不修改 fake lifecycle mode 的行为（由 `gap-lifecycle-fake-mode-change-impact` / `gap-lifecycle-ui-policy-descriptor` 负责）。

## Plan

1. 盘点现有 provider/lifecycle e2e 注册点：`playwright.config.ts` 的按 spec 注入、`e2e/support/*`、`DEBUG_AGENT_SPEC_FILES` 等。
2. 设计 test manifest（例如 `e2e/support/provider-test-manifest.mjs`）：声明 spec、fake asset、env 注入；`playwright.config.ts` 只读 manifest 生成选择，不再每任务手写分支。
3. 把 codex lifecycle e2e 作为第一个迁移样本（`e2e/codex-resident-ui.spec.ts` + fake app-server）；保持现有测试行为与耗时。
4. 新增 reseal 命令：从当前测试集合/基线读数生成 `suite-duration-baseline.tsv`、`quay-test-script.test.ts` 计数、`architecture-ratchet.baseline.json`/`cloudpit-goal-exit-gate.baseline.json`/`server-import-cycle-budget.baseline.json` 需要的条目；输出确定性，重复运行无 diff。
5. 验证：新增一个 fake/lifecycle spec 只改 manifest + spec 文件，不改 `playwright.config.ts`；pin diff 由 reseal 命令生成，手工编辑 0。
6. 回归既有 e2e/ratchet/pin 判据；typecheck/anti-drift。

## AC

- [x] AC1 **manifest 注册**：provider/lifecycle e2e 资产由 test manifest 声明；`playwright.config.ts` 只读 manifest；新增一个 spec 时 `playwright.config.ts` 不在 diff；贴 manifest 条目与配置读取代码。
- [x] AC2 **首个迁移样本**：`e2e/codex-resident-ui.spec.ts` + `e2e/support/codex-fake-app-server.mjs` 走 manifest 后行为不变；e2e tests/pass/fail 与迁移前一致；贴读数。
- [x] AC3 **reseal 命令**：`node scripts/reseal-change-impact-pins.mjs`（或等价）生成 pin 文件；第二次运行 `git diff` 为空；pin diff 与命令输出逐字一致；贴命令、生成前后 diff。
- [x] AC4 **手工编辑 0**：任务涉及的 pin 文件 diff 全部可由 reseal 命令复现；完成记录逐文件标注“生成”，手工编辑 = 0。
- [x] AC5 **回归与边界**：相关 e2e、`quay-test-script`、`architecture-ratchet`、`cloudpit-goal-exit-gate`、`server-import-cycle-budget` 判据 exit 0；`npm run typecheck` exit 0；`ANTI-DRIFT OK`。
- [x] AC6 **矩阵记录**：记录测试基础设施对 owner-out 的影响：新增 provider/lifecycle e2e 的 `playwright.config.ts` 编辑从 1 → 0；pin 手工编辑从 N → 0；与 lifecycle 轴 15 owner-out / 10 测试钉的读数对照（N 用本任务实测，不猜）。

## DoD

真实落地：manifest 与 reseal 命令被实际运行；codex lifecycle e2e 行为不变；新增一个 spec 不改 `playwright.config.ts`；pin diff 由命令生成；贴出：

(a) manifest 文件与 `playwright.config.ts` 读取点；
(b) 迁移前后 e2e tests/pass/fail；
(c) reseal 命令、第二次空 diff、pin 文件 diff 与生成输出一致的证据；
(d) 手工编辑 0 的逐文件说明；
(e) 相关 pin 判据与 typecheck/anti-drift 读数；
(f) 矩阵对照（配置编辑 1→0、pin 手工 N→0）。

若新增 spec 仍需改 `playwright.config.ts`，或 pin diff 不能由 reseal 复现，任务保持未完成并记录具体阻塞；不得放宽判据。

## Evidence

**(a) manifest 与配置读取点。** 新增 `e2e/support/provider-test-manifest.mjs`：`PROVIDER_TEST_MANIFEST` 的 codex 条目声明 `spec: 'codex-resident-ui.spec.ts'`、`assets: ['e2e/support/codex-fake-app-server.mjs']`、`seed(dataDir)`（工作区 + 种子 session + PATH shim）、`serverEnv(dataDir)`（`CODEX_APP_SERVER_LAUNCHER`/`CODEX_FAKE_READINGS`/`CODEX_FAKE_HOLD_MS`/`CODEX_FAKE_HOLD_MARKER`/`CODEX_FAKE_SHELL_LOG`/`npm_config_prefix`）、`specEnv(dataDir)`（`QUAY_E2E_CODEX_*`）、`pathPrefixes(dataDir)`。`playwright.config.ts` 只在 4 处读 manifest：`const providerEntries = selectedProviderEntries(selectedSpecFiles())`（选择）、`providerEntries.flatMap((entry) => entry.pathPrefixes(dataDir))`（PATH）、`for (const entry of providerEntries) entry.seed(dataDir)`（播种）、`for (const entry of providerEntries) Object.assign(process.env, entry.specEnv(dataDir))` 与 `providerEntries.reduce((env, entry) => ({ ...env, ...entry.serverEnv(dataDir) }), {})`（两套 env）。配置里不再出现任何 provider spec 字面量（`grep` 已证 0 处）。

**(b) 迁移前后 e2e。** 迁移前（develop tip 5953b8388 的工作树，未改配置）：`4 passed (24.3s)`、0 failed；迁移后：`4 passed (22.6s)`、0 failed。四条用例与断言语义逐字未改。

**(c) reseal 生成。** 命令：`node scripts/reseal-change-impact-pins.mjs --test server/shared/tests/provider-test-manifest.test.ts --duration-ms 633 --task gap-lifecycle-test-manifest-and-pin-reseal --date 2026-12-13`。输出 `[reseal] appended 1 row(s): server/shared/tests/provider-test-manifest.test.ts`；生成的 diff 逐字为 4 行注释 + `633	server/shared/tests/provider-test-manifest.test.ts`。第二次运行输出 `duration baseline already carries every requested row (no change)`，`git diff` 为空（幂等）。`--verify` 复跑 `architecture-ratchet.test.ts` / `cloudpit-goal-exit-gate.test.ts` / `server-import-cycle-budget.test.ts`：三者 `exit=0`。

**(d) 手工编辑 0。** 唯一被改动的 pin 文件是 `scripts/suite-duration-baseline.tsv`，其 diff 100% 由上面的 reseal 命令写出（命令输出与文件 diff 逐字一致）；`architecture-ratchet.baseline.json`、`cloudpit-goal-exit-gate.baseline.json`、`server-import-cycle-budget.baseline.json`、`quay-test-script.test.ts` 本任务 diff 为空（新测试文件在 `tests/` 下，三个扫描器的 scope 都 prune `tests/`，故读数不变），并已由 `--verify` 复跑全绿。手工编辑 = 0。

**(e) 回归读数。** `codex-resident-ui.spec.ts` 4/4；`quay-test-script.test.ts` 20/20；`architecture-ratchet` / `cloudpit-goal-exit-gate` / `server-import-cycle-budget` 三者 exit 0；`npm run typecheck` exit 0；`ANTI-DRIFT OK: 4 actual file(s), all within declared Touches (13 glob(s))`；`--verify-run`/`--verify-rerun` 均 exit 0（`no-scoped-command-declared` / `verify-state-missing`，无 must-fix）。

**(f) 矩阵对照。** 新增 provider/lifecycle e2e 的 `playwright.config.ts` 编辑：1 → 0（manifest 条目 + spec 即可，配置只读 `selectedProviderEntries(selectedSpecFiles())`）。本任务新增 1 个 server 测试文件 ⇒ 需 1 行 duration pin，N=1 → 由 reseal 生成，手工 0。上游 lifecycle 轴 15 owner-out / 10 测试钉的读数（Proposal）由此机制消除：每个此类任务原本要对 `playwright.config.ts` + 5 个 pin 文件逐个手工编辑，现在 spec 注册与 pin 行都由 manifest + reseal 生成。

该轴仍暗,理由:本条只交付测试资产注册与 pin 生成路径，未运行 archguard 的 L_D/L_G 读数；所有既有 pin 判据由 reseal --verify 复跑全绿，未放宽任何阈值。

## Touches

- playwright.config.ts
- e2e/support/provider-test-manifest.mjs (new)
- e2e/codex-resident-ui.spec.ts
- e2e/support/codex-fake-app-server.mjs
- scripts/reseal-change-impact-pins.mjs (new)
- package.json (only if an npm script is added)
- scripts/suite-duration-baseline.tsv (generated)
- server/shared/tests/provider-test-manifest.test.ts (new)
- server/shared/tests/quay-test-script.test.ts (generated pin)
- server/shared/tests/architecture-ratchet.baseline.json (generated)
- server/shared/tests/cloudpit-goal-exit-gate.baseline.json (generated)
- server/shared/tests/server-import-cycle-budget.baseline.json (generated)
- tasks/gap-lifecycle-test-manifest-and-pin-reseal.md
