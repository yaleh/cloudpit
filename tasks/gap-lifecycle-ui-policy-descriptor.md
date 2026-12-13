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

- [x] AC1 **policy 数据化**：resident Shell/badge/queue 决策由 typed descriptor/policy 数据提供；`WorkspaceMain`/`WorkspaceHeader` 等视图无新增 provider 名分支；贴字段与消费点清单。
- [x] AC2 **fake policy 承重**：用 fake `resident`/`per-run` policy 变体断言 Shell 开放/关闭、badge、queue 读数；不 spawn 真 provider；贴 tests/pass/fail 与关键读数。
- [x] AC3 **owner-out 其它 ≤2**：按矩阵口径（owner = `server/modules/providers/**` + `server/modules/session-hosts/**`）计算 Work 与 owner-out「其它」（非测试钉、非 i18n）；**≤2**，贴完整清单与 5 → ≤2 对照。
- [x] AC4 **playwright 零改动**：`git diff --name-only <base>...HEAD` 不含 `playwright.config.ts`；`providers/list/**` 外无新增 provider id 分支；`architecture-ratchet.test.ts` 的 `providerNameBranches` exit 0。
- [x] AC5 **回归与边界**：`npm run typecheck` exit 0；相关 session-hosts/provider host/workspace tabs 测试 exit 0；`ANTI-DRIFT OK`。
- [x] AC6 **矩阵记录**：记录 policy 化后的矩阵行（Work / owner-in/out / 测试钉 / i18n），与 32 / 17（53.1%）/ 15（46.9%）对比；owner-out「其它」必须 ≤2，否则不得勾选。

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
- server/modules/providers/list/agy/agy-shell.provider.ts
- server/modules/providers/tests/agy-resident-only-frontend.test.ts
- server/modules/providers/tests/codebuddy-frontend.test.ts
- server/modules/providers/tests/dsh-frontend.test.ts
- tasks/gap-lifecycle-ui-policy-descriptor.md

## Completion Record

### (a) policy 字段 / descriptor 行与消费点

**typed 数据**（`src/shared/constants.ts`）：

```ts
export type ResidentUiPolicy = {
  shell: 'closed' | 'open';      // 是否关闭 resident 会话的 Shell 标签
  notice: 'shown' | 'hidden';    // 关闭时是否画常驻提示（badge/状态栏）
};
// ProviderDescriptor 每行：residentUiPolicy: ResidentUiPolicy;
```

逐行取值（7 个 provider）：claude `{shell:'closed',notice:'shown'}`、cursor/codex/opencode `{shell:'open',notice:'hidden'}`、agy/codebuddy/dsh `{shell:'closed',notice:'shown'}`。旧 `residentShellClosed: boolean` 字段删除，由 `residentUiPolicy.shell` 取代。

**消费点**（`src/modules/project-workspace/WorkspaceMain.tsx`）：

- `resolveResidentUiPolicy(reading, selectedSessionId)`：无会话/别会话/非 resident → `OPEN_RESIDENT_UI_POLICY = {shell:'open',notice:'hidden'}`；否则 `resolveProviderDescriptor(reading.provider)?.residentUiPolicy`。
- `isShellClosedToSession` = `resolveResidentUiPolicy(...).shell === 'closed'`（guard effect 与 Shell 视图门）。
- 常驻提示（`#resident-shell-notice`，badge/状态栏）门 = `shellClosed && residentUiPolicy.notice === 'shown'`。
- `WorkspaceHeader` 不改也不新增 provider 名条件（`isResidentSession` 仍是布尔透传）。

**队列/忙时输入**：由 session-host 的 typed `LifecyclePolicy`（`supersedeOnNewTurn` / `closeWhenLeasesEmpty` / `quietCeilingMs`）与宿主 lease 队列提供，本任务不改语义；fake 判据同时断言 badge（`state`）与 queue（`leaseKinds`）。

### (b) fake policy 的 Shell/badge/queue 读数

```
$ npx tsx --tsconfig server/tsconfig.json --test server/modules/session-hosts/tests/fake-lifecycle-mode.test.ts
✔ (AC1) fake resident policy: opens the host, reports the badge/queue, and closes when its leases empty
✔ (AC1) fake resident policy supersedes a live host on the next turn (the inverse of the shipped resident policy)
✔ (AC1) fake per-run policy neither supersedes nor closes on an empty lease set (the inverse of the shipped per-run policy)
✔ (AC2) the fake Shell policy is a descriptor-data variant, and the production view reads that field without naming a provider
ℹ tests 7   pass 7   fail 0   duration_ms 4177.9
```

- **Shell**：resident fake 行 → `shell:'closed'`（关闭）、同 per-run 模式 → open；per-run fake 行 + resident 模式 → open（field 决定，不是 id）；未知 provider → open。
- **badge/notice**：resident fake 行 + resident → `notice:'shown'`；per-run → hidden；per-run 行/未知 → hidden。
- **queue**：`bindSession` 后 `leaseKinds=['resident-policy']`、`state='idle'`；加 turn lease → `state='busy'`、`leaseKinds=['resident-policy','turn']`；释放 turn → 回到 idle；释放最后 lease → `state='closed'`、`closeReason='released'`。
- **不 spawn 真 provider**：fake driver `startHostCalls=1`、`host.pid=null`；fresh 子进程 `PROVIDERS=claude,cursor,codex,opencode,codebuddy,dsh,agy`（无 `fixture-lifecycle`）。
- 源码 parity：`resolveProviderDescriptor(reading.provider)?.residentUiPolicy ?? OPEN_RESIDENT_UI_POLICY`、`residentUiPolicy.shell === 'closed'`、`residentUiPolicy.notice === 'shown'`；`reading.provider === '<id>'` 分支 0 处。

### (c) playwright 零改动 / 无新增 provider id 分支

```
$ BASE=5953b8388dff438045bd215b5deaedc6680dcb65   # merge-base HEAD develop
$ git diff --name-only "$BASE"...HEAD | grep -c 'playwright.config.ts'
0
$ git diff --name-only "$BASE"...HEAD | grep -E '\.(ts|tsx)$' | grep -v -E '\.test\.|\.spec\.' \
    | xargs grep -nE "(===|!==) *'(claude|codex|cursor|opencode)'|'(claude|codex|cursor|opencode)' *(===|!==)"
NO_NEW_BRANCHES   # grep exit 1（无匹配）
```

`architecture-ratchet.test.ts`：6 tests / 6 pass / exit 0（`providerNameBranches` 维度不超基线；`src/shared/constants.ts` 798 行 < 800，oversize 维度不新增）。

### (d) owner-out「其它」≤2 与矩阵对照

Work（排除 `tasks/<id>.md`）= 8：

owner-in（`server/modules/providers/**` + `server/modules/session-hosts/**`）= 5：
1. `server/modules/providers/list/agy/agy-shell.provider.ts`
2. `server/modules/providers/tests/agy-resident-only-frontend.test.ts`
3. `server/modules/providers/tests/codebuddy-frontend.test.ts`
4. `server/modules/providers/tests/dsh-frontend.test.ts`
5. `server/modules/session-hosts/tests/fake-lifecycle-mode.test.ts`

owner-out = 3：
- 测试钉 1：`src/shared/tests/codebuddy-descriptor.test.tsx`
- i18n 0
- **其它 2**：`src/modules/project-workspace/WorkspaceMain.tsx`、`src/shared/constants.ts`

| 矩阵项 | 本任务 | 历史（三个 done lifecycle 任务） |
| --- | --- | --- |
| Work | 8 | 32 |
| owner-in | 5（62.5%） | 17（53.1%） |
| owner-out | 3（37.5%） | 15（46.9%） |
| 测试钉 | 1 | 10 |
| i18n | 0 | 0 |
| **owner-out「其它」** | **2** | 5 |
| owner-out「其它」/Work | 2/8 = 25.0% | 5/32 = 15.6% |

**owner-out「其它」= 2 ≤ 2，AC3/AC6 可勾选。** 两个其它文件都是 policy 数据接缝本身（`constants.ts` 的 typed policy；`WorkspaceMain.tsx` 的读取点），没有新的 UI/provider 条件。

### (e) 退出码

- `npm run typecheck`（frontend + server + scripts）→ **exit 0**。
- `npx tsx --tsconfig server/tsconfig.json --test server/modules/session-hosts/tests/*.test.ts` → **106 pass / 0 fail / 1 skip / exit 0**（含 `fake-lifecycle-mode`、`lifecycle-mode`）。
- provider 前端判据 `agy-resident-only-frontend` + `codebuddy-frontend` + `dsh-frontend` → **16 pass / 0 fail / exit 0**。
- `npx vitest run src/shared/tests/codebuddy-descriptor.test.tsx src/modules/project-workspace/tests/workspaceTabsResponsive.test.tsx` → **30 pass / 0 fail / exit 0**。
- `server-import-cycle-budget.test.ts` → 16 pass / exit 0；`frontend-import-cycle-budget.test.ts` → 15 pass / exit 0。
- `npx oxlint`（改动的 8 个文件）→ **exit 0**（仅 `WorkspaceMain.tsx` 两条既有 react-refresh warning）。
- `anti-drift-touches-check --task gap-lifecycle-ui-policy-descriptor --worktree <WT> --merge-target develop` → **exit 0**（8 actual file(s)，全部落在声明的 12 条 Touches 内）。

## ADR-007 dark axis

该轴仍暗,理由:archguard scope 在任务 worktree 中为 NOT EVALUATED（`.archguard` 不随 worktree 提供），架构判据由 architecture-ratchet（exit 0）、server-import-cycle-budget（exit 0）与 frontend-import-cycle-budget（exit 0）承担。
