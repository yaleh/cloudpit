---
id: gap-lifecycle-fake-mode-change-impact
title: Lifecycle 变化影响预算：新增 fake lifecycle mode / residentUiPolicy 变体，验证
  playwright.config 零改动、owner-out 其它 ≤ 2、pins 由 reseal 生成
status: ready
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
---
## Proposal

<!-- dedup-ref --> 2026-12-13 只读检查：`task_get gap-lifecycle-fake-mode-change-impact` → no such task；`task_list prefix=gap-lifecycle-fake` → 0；磁盘无同名文件。相邻任务边界：`gap-ac443-codex-resident-ui-e2e`（done）已把 `residentShellClosed` 从 `WorkspaceMain` 的 provider 名分支搬进 `PROVIDER_DESCRIPTORS`；`gap-ac441-codex-resident-host-lifecycle`（done）拥有 host driver/contract 生命周期；`codebuddy-provider-m2-resident-acp`（done）拥有 resident ACP；`gap-fork-inherits-lifecycle-mode`（done）是窄 lifecycle-mode 变更的正例。本条不是重复实现，而是**用一个 fake lifecycle mode / residentUiPolicy 变体作为变更影响预算的承重实验**。

**矩阵证据（只读，2026-12-13）**：最近三个 done lifecycle 任务的 Work 文件 32 个，owner-in 17（53.1%），owner-out 15（46.9%）。owner-out 拆解：测试钉 10 · i18n 0 · 其它 5（`playwright.config.ts`、e2e support、`WorkspaceMain`/`WorkspaceHeader`、`src/shared/constants.ts` 的 `residentShellClosed`）。核心生命周期合同已在 `providers/**` + `session-hosts/**` 内；泄漏主要来自 UI 政策、e2e 配置与手工 pin。

**目标**：新增一个测试用 fake lifecycle mode / `residentUiPolicy` 变体（不改变生产 provider 行为），只允许：
- `server/modules/session-hosts/tests/`（新的 fake mode/policy 判据）
- provider/session-host owner 内的最小 policy 数据/测试 fixture
- 如确实需要，`src/shared/constants.ts` 的 descriptor/policy 行（数据，不是 provider 名分支）
不得修改 `playwright.config.ts`；owner-out「其它」≤ 2；所有 pin 变更由 reseal 命令生成，手工编辑 0。

**非目标**：不新增真实 provider 进程/网络；不改变现有 provider 的 resident 行为；不新增 provider 名分支；不做全量 suite；不放宽 pin 阈值。

## Plan

1. 定义 fake lifecycle mode / `residentUiPolicy` 变体：优先复用现有 `lifecycleModes` + `residentShellClosed` / session-host policy 形状；如缺少 UI policy 字段，加一个 typed data 字段（例如 `residentUiPolicy` 的测试变体），不写 provider 名分支。fake 只在 test fixture/测试 provider 上出现。
2. 判据：用现有 fake host/clock/scheduler/harness（`session-hosts/tests`、provider host tests）断言 fake mode 的打开/关闭、Shell 政策、badge/queue 读数；不 spawn 真 provider。
3. UI 数据化：让 fake policy 通过 descriptor/policy 数据被读取；不得在 `WorkspaceMain`/`WorkspaceHeader` 等视图里新增 provider 名条件。若现有 `residentShellClosed` 已足够，直接用它的测试变体，不改 UI。
4. e2e 约束：本任务优先用 owner 内 integration/unit 判据，不新增 e2e；若必须 e2e，资产走 test manifest，`playwright.config.ts` 不在 diff。
5. pins：定位现有 pin 生成路径；若没有，增加最小 `scripts/reseal-*.mjs`（Touches 列出），由它生成 `suite-duration-baseline.tsv`、`quay-test-script.test.ts`、`architecture-ratchet.baseline.json`、`cloudpit-goal-exit-gate.baseline.json`、`server-import-cycle-budget.baseline.json` 等需要的行；AC 要求手工编辑 0。
6. 用矩阵口径测量：owner = `server/modules/providers/**` + `server/modules/session-hosts/**`；owner-out「其它」= owner-out 非测试钉、非 i18n 文件；≤ 2。
7. 跑 scoped tests、typecheck、anti-drift。

## AC

- [ ] AC1 **fake lifecycle mode / residentUiPolicy 可用**：`npx tsx --tsconfig server/tsconfig.json --test server/modules/session-hosts/tests/fake-lifecycle-mode.test.ts`（或等价的 owner 内判据）exit 0；fake mode/policy 的 open/close、Shell 政策、badge/queue 读数通过；不 spawn 真 provider、不访问网络。贴 tests/pass/fail 与关键读数。
- [ ] AC2 **UI 数据化、无 provider id 分支**：fake policy 通过 descriptor/policy 数据被读取；`providers/list/**` 之外没有新增 `provider === '<fake>'` / `provider !== '<fake>'` / `switch(provider)` 分支；`server/shared/tests/architecture-ratchet.test.ts` 的 `providerNameBranches` 判据 exit 0。贴 grep 与测试输出。
- [ ] AC3 **playwright 零改动 + owner-out 其它 ≤ 2**：`git diff --name-only <base>...HEAD` 不含 `playwright.config.ts`；用矩阵口径计算 Work 与 owner-out「其它」（非 test pin、非 i18n）**≤ 2**，贴完整清单与归属说明。
- [ ] AC4 **pins 由 reseal 生成、手工编辑 0**：定位或新增 reseal 命令；任务涉及的 pin 文件 diff 必须能由该命令复现；`git diff` 的 pin 行与 reseal 输出逐字一致；完成记录贴命令、生成前后 diff 与「手工编辑 0」说明。
- [ ] AC5 **回归与边界**：`npm run typecheck` exit 0；相关 session-hosts/provider host 判据 exit 0；`ANTI-DRIFT OK`；fake 不出现在生产 provider 列表/UI（贴非 test 环境读数）。
- [ ] AC6 **矩阵记录**：把 fake mode 的矩阵行（Touches / Actual∩Touches / Work / owner-in/out / 测试钉 / i18n）写进完成记录，并与 32 / 17（53.1%）/ 15（46.9%）的历史读数对比；owner-out「其它」必须 ≤ 2，否则不得勾选 AC6。

## DoD

真实落地：fake lifecycle mode / `residentUiPolicy` 变体在 owner 内被真实加载一次并产生读数，且生产行为不变；贴出：

(a) fake mode/policy 的数据行/测试 fixture 与 owner 内判据的 tests/pass/fail；
(b) fake 的 open/close、Shell 政策、badge/queue 关键读数；
(c) `playwright.config.ts` 不在 diff 的证据；
(d) owner-out「其它」≤ 2 的完整文件清单与矩阵行；
(e) reseal 命令、pin diff 与手工编辑 0 的证据；
(f) typecheck 与 anti-drift 退出码。

若 owner-out「其它」> 2 或 `playwright.config.ts` 被修改，任务保持未完成并记录每个超出的文件与下一步；不得放宽阈值。

## Touches

- server/modules/session-hosts/tests/fake-lifecycle-mode.test.ts (new)
- server/modules/session-hosts/tests/lifecycle-mode.test.ts
- server/modules/providers/list/codex/host/codex-host-driver.contract.ts (existing host lifecycle contract/policy, if needed)
- src/shared/constants.ts (only if a typed residentUiPolicy data field is required; no provider-name branch)
- scripts/reseal-change-impact-pins.mjs (new, only if no existing reseal path; otherwise list the existing script)
- scripts/suite-duration-baseline.tsv (generated)
- server/shared/tests/quay-test-script.test.ts (generated pin)
- server/shared/tests/architecture-ratchet.baseline.json (generated)
- server/shared/tests/cloudpit-goal-exit-gate.baseline.json (generated)
- server/shared/tests/server-import-cycle-budget.baseline.json (generated)
- tasks/gap-lifecycle-fake-mode-change-impact.md
