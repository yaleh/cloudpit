---
id: gap-lifecycle-ui-policy-descriptor
title: Lifecycle UI 政策数据化：resident Shell/badge/queue 策略进 descriptor/session-host
  policy，目标 owner-out 其它 ≤2
status: ready
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
depends_on:
  - gap-lifecycle-fake-mode-change-impact
---
## Proposal

<!-- dedup-ref --> 2026-12-13 只读检查：`task_get gap-lifecycle-ui-policy-descriptor` → no such task；磁盘无同名文件。上游事实：lifecycle 轴 Work 32、owner-in 17（53.1%）、owner-out 15（46.9%）；owner-out 拆解为测试钉 10 · i18n 0 · **其它 5**（`playwright.config.ts`、e2e support、`WorkspaceMain`/`WorkspaceHeader`、`src/shared/constants.ts` 的 `residentShellClosed`）。`gap-ac443` 已把 `residentShellClosed` 搬进 `PROVIDER_DESCRIPTORS`；本条把其余 resident UI 政策全部数据化，消灭视图里的 provider 名条件。

**目标**：把 resident 的 Shell 政策、badge/状态栏、忙时输入/队列等 UI 决策集中为 typed descriptor/session-host policy 数据；`WorkspaceMain`/`WorkspaceHeader` 只读数据，不写 provider 名分支。目标：lifecycle 变化的 owner-out「其它」≤2（保留 registry/descriptor 数据接缝，不保留 UI/provider 条件）。

**非目标**：不改 host 协议/lease/queue 语义；不新增真实 provider/e2e；不改 `playwright.config.ts`（测试基础设施由 `gap-lifecycle-test-manifest-and-pin-reseal` 处理）；不改 budget 阈值；不动 fake task 的 blocker。

## Plan

1. 盘点 lifecycle UI 决策点：resident Shell 是否关闭、badge/状态栏文案、忙时输入/队列展示、`residentShellClosed` 的消费点。
2. 定义 typed policy 数据（`residentUiPolicy` 或扩展现有 `ProviderDescriptor` 字段），覆盖上述决策；provider 包/descriptor 行提供值，不写 provider 名。
3. 改 `WorkspaceMain`/`WorkspaceHeader` 等视图只读 policy 数据；去掉 provider 名条件。
4. 用 `gap-lifecycle-fake-mode-change-impact` 的 fake policy 变体做承重：fake `resident`/`per-run` 值分别断言 Shell/badge/queue 行为；不 spawn 真 provider。
5. 复测矩阵：owner-out「其它」≤2；记录 5 → ≤2 的对照；`playwright.config.ts` 不在 diff。
6. scoped tests、typecheck、anti-drift。

## AC

- [ ] AC1 **policy 数据化**：resident Shell/badge/queue 决策由 typed descriptor/policy 数据提供；`WorkspaceMain`/`WorkspaceHeader` 等视图无新增 provider 名分支；贴字段与消费点清单。
- [ ] AC2 **fake policy 承重**：用 fake `resident`/`per-run` policy 变体断言 Shell 开放/关闭、badge、queue 读数；不 spawn 真 provider；贴 tests/pass/fail 与关键读数。
- [ ] AC3 **owner-out 其它 ≤2**：按矩阵口径（owner = `server/modules/providers/**` + `server/modules/session-hosts/**`）计算 Work 与 owner-out「其它」（非测试钉、非 i18n）；**≤2**，贴完整清单与 5 → ≤2 对照。
- [ ] AC4 **playwright 零改动**：`git diff --name-only <base>...HEAD` 不含 `playwright.config.ts`；`providers/list/**` 外无新增 provider id 分支；`architecture-ratchet.test.ts` 的 `providerNameBranches` exit 0。
- [ ] AC5 **回归与边界**：`npm run typecheck` exit 0；相关 session-hosts/provider host/workspace tabs 测试 exit 0；`ANTI-DRIFT OK`。
- [ ] AC6 **矩阵记录**：记录 policy 化后的矩阵行（Work / owner-in/out / 测试钉 / i18n），与 32 / 17（53.1%）/ 15（46.9%）对比；owner-out「其它」必须 ≤2，否则不得勾选。

## DoD

真实落地：resident UI 决策在真实视图上由 policy 数据驱动，fake resident/per-run 变体产生可区分读数；贴出：

(a) policy 字段/descriptor 行与消费点；
(b) fake policy 的 Shell/badge/queue 读数与 tests/pass/fail；
(c) `playwright.config.ts` 不在 diff、无 provider id 分支的证据；
(d) owner-out「其它」≤2 的完整清单与矩阵对照；
(e) typecheck 与 anti-drift 退出码。

若 owner-out「其它」>2 或视图出现 provider 名分支，任务保持未完成并记录超出的文件与下一步；不得放宽阈值。

## Touches

- src/shared/constants.ts
- src/modules/project-workspace/WorkspaceMain.tsx
- src/modules/project-workspace/WorkspaceHeader.tsx
- src/modules/project-workspace/tests/workspaceTabsResponsive.test.tsx
- src/shared/tests/codebuddy-descriptor.test.tsx
- server/modules/session-hosts/tests/fake-lifecycle-mode.test.ts
- server/modules/session-hosts/tests/lifecycle-mode.test.ts
- tasks/gap-lifecycle-ui-policy-descriptor.md
