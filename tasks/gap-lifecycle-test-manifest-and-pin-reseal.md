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

- [ ] AC1 **manifest 注册**：provider/lifecycle e2e 资产由 test manifest 声明；`playwright.config.ts` 只读 manifest；新增一个 spec 时 `playwright.config.ts` 不在 diff；贴 manifest 条目与配置读取代码。
- [ ] AC2 **首个迁移样本**：`e2e/codex-resident-ui.spec.ts` + `e2e/support/codex-fake-app-server.mjs` 走 manifest 后行为不变；e2e tests/pass/fail 与迁移前一致；贴读数。
- [ ] AC3 **reseal 命令**：`node scripts/reseal-change-impact-pins.mjs`（或等价）生成 pin 文件；第二次运行 `git diff` 为空；pin diff 与命令输出逐字一致；贴命令、生成前后 diff。
- [ ] AC4 **手工编辑 0**：任务涉及的 pin 文件 diff 全部可由 reseal 命令复现；完成记录逐文件标注“生成”，手工编辑 = 0。
- [ ] AC5 **回归与边界**：相关 e2e、`quay-test-script`、`architecture-ratchet`、`cloudpit-goal-exit-gate`、`server-import-cycle-budget` 判据 exit 0；`npm run typecheck` exit 0；`ANTI-DRIFT OK`。
- [ ] AC6 **矩阵记录**：记录测试基础设施对 owner-out 的影响：新增 provider/lifecycle e2e 的 `playwright.config.ts` 编辑从 1 → 0；pin 手工编辑从 N → 0；与 lifecycle 轴 15 owner-out / 10 测试钉的读数对照（N 用本任务实测，不猜）。

## DoD

真实落地：manifest 与 reseal 命令被实际运行；codex lifecycle e2e 行为不变；新增一个 spec 不改 `playwright.config.ts`；pin diff 由命令生成；贴出：

(a) manifest 文件与 `playwright.config.ts` 读取点；
(b) 迁移前后 e2e tests/pass/fail；
(c) reseal 命令、第二次空 diff、pin 文件 diff 与生成输出一致的证据；
(d) 手工编辑 0 的逐文件说明；
(e) 相关 pin 判据与 typecheck/anti-drift 读数；
(f) 矩阵对照（配置编辑 1→0、pin 手工 N→0）。

若新增 spec 仍需改 `playwright.config.ts`，或 pin diff 不能由 reseal 复现，任务保持未完成并记录具体阻塞；不得放宽判据。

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
