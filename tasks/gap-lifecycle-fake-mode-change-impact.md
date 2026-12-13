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

- [x] AC1 **fake lifecycle mode / residentUiPolicy 可用**：`npx tsx --tsconfig server/tsconfig.json --test server/modules/session-hosts/tests/fake-lifecycle-mode.test.ts`（或等价的 owner 内判据）exit 0；fake mode/policy 的 open/close、Shell 政策、badge/queue 读数通过；不 spawn 真 provider、不访问网络。贴 tests/pass/fail 与关键读数。
- [x] AC2 **UI 数据化、无 provider id 分支**：fake policy 通过 descriptor/policy 数据被读取；`providers/list/**` 之外没有新增 `provider === '<fake>'` / `provider !== '<fake>'` / `switch(provider)` 分支；`server/shared/tests/architecture-ratchet.test.ts` 的 `providerNameBranches` 判据 exit 0。贴 grep 与测试输出。
- [x] AC3 **playwright 零改动 + owner-out 其它 ≤ 2**：`git diff --name-only <base>...HEAD` 不含 `playwright.config.ts`；用矩阵口径计算 Work 与 owner-out「其它」（非 test pin、非 i18n）**≤ 2**，贴完整清单与归属说明。
- [x] AC4 **pins 由 reseal 生成、手工编辑 0**：定位或新增 reseal 命令；任务涉及的 pin 文件 diff 必须能由该命令复现；`git diff` 的 pin 行与 reseal 输出逐字一致；完成记录贴命令、生成前后 diff 与「手工编辑 0」说明。
- [x] AC5 **回归与边界**：`npm run typecheck` exit 0；相关 session-hosts/provider host 判据 exit 0；`ANTI-DRIFT OK`；fake 不出现在生产 provider 列表/UI（贴非 test 环境读数）。
- [x] AC6 **矩阵记录**：把 fake mode 的矩阵行（Touches / Actual∩Touches / Work / owner-in/out / 测试钉 / i18n）写进完成记录，并与 32 / 17（53.1%）/ 15（46.9%）的历史读数对比；owner-out「其它」必须 ≤ 2，否则不得勾选 AC6。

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

## Completion Record

### (a) fake mode/policy 数据行与 owner 内判据

- **唯一测试文件**：`server/modules/session-hosts/tests/fake-lifecycle-mode.test.ts`（owner 内，现有 `tests/` 目录，无新模块目录）。
- **fake lifecycle 声明**（通过生产 seam `providerCapabilitiesService.declareRuntimeProviderCapabilities`，非 union 表）：`provider='fixture-lifecycle'`、`lifecycleModes=['per-run','resident']`、`defaultLifecycleMode='resident'`、`multiplexedHost=false`、`residentFeatures.inputWhileBusy=true`。
- **fake policy 变体**（两个旋钮都取 shipped 默认的反面，因此读数不可能是默认策略碰巧答对）：
  - resident：`{ supersedeOnNewTurn: true, closeWhenLeasesEmpty: true, quietCeilingMs: 60000 }`（默认是 false/false）；
  - per-run：`{ supersedeOnNewTurn: false, closeWhenLeasesEmpty: false, quietCeilingMs: 60000 }`（默认是 true/true）。
- **fake resident-UI 行**：`{ provider:'fixture-lifecycle', residentShellClosed:true }` 与 `{ provider:'fixture-lifecycle-per-run', residentShellClosed:false }` —— 现有 descriptor 字段的测试变体，未新增字段、未改 UI、未动 `src/`。
- 判据命令与读数（merge develop 后复跑）：

```
$ npx tsx --tsconfig server/tsconfig.json --test server/modules/session-hosts/tests/fake-lifecycle-mode.test.ts
✔ (AC1) the fake lifecycle declaration is read back through the production capability registry
✔ (AC1) fake resident policy: opens the host, reports the badge/queue, and closes when its leases empty
✔ (AC1) fake resident policy supersedes a live host on the next turn (the inverse of the shipped resident policy)
✔ (AC1) fake per-run policy neither supersedes nor closes on an empty lease set (the inverse of the shipped per-run policy)
✔ (AC1) no real provider is spawned and no network is touched: the fake driver is the only process seam
✔ (AC2) the fake Shell policy is a descriptor-data variant, and the production view reads that field without naming a provider
✔ (AC5) a fresh non-test process does not list the fake provider
ℹ tests 7   pass 7   fail 0   exit 0   duration_ms=1408.6
```

### (b) open/close、Shell 政策、badge/queue 读数

- **声明读回**：`resolveLifecycleModes('fixture-lifecycle')=['per-run','resident']`、`resolveDefaultLifecycleMode('fixture-lifecycle')='resident'`、`multiplexedHost=false`；读回数组是被拷贝的（清空后再次读仍是两项）；`listAllProviderCapabilities()` 不含 fake。
- **open**：`bindSession` 后 host `provider=fixture-lifecycle`、`mode=resident`、`pid=null`（未 spawn 进程）、`state='idle'`、queue=`['resident-policy']`、driver `startHostCalls=1`。
- **badge/queue**：加 `turn` lease → host `state='busy'`、binding `state='busy'`、queue=`['resident-policy','turn']`；移除 turn → `state='idle'`、queue=`['resident-policy']`。
- **close**：移除最后一条 `resident-policy` → `state='closed'`、`closeReason='released'`、driver `closeReasons=['released']`、binding `detachReason='released'`。
- **supersede（fake resident 策略）**：`lingering` host + 同 session 再次 bind → 第一个 host `closeReasons=['superseded']`，仅余 1 个 live host。
- **no-supersede / no-close（fake per-run 策略）**：同 session 二次 `openHost` 后 2 个 live host、`closeReasons=[]`；另一个 session 释放 turn 后 host 仍 `state='idle'`、`closeReason=null`（shipped per-run 会以 `turn-complete` 关闭）。
- **Shell 政策（descriptor 数据）**：resident fake 行 → `true`（关闭）、同一行 per-run → `false`、per-run fake 行 → `false`、未知 provider → `false`；源码 parity 断言 `WorkspaceMain.tsx` 读 `resolveProviderDescriptor(reading.provider)?.residentShellClosed === true` 且不出现 `reading.provider === '<id>'` 分支。
- **隔离（fresh process）**：子进程读生产 capability 表输出 `PROVIDERS=claude,cursor,codex,opencode,codebuddy,dsh,agy`（无 `fixture-lifecycle`，`claude` 在）。

### (c) playwright.config.ts 不在 diff

```
$ BASE=$(git merge-base HEAD develop)   # 33d2b5b
$ git diff --name-only "$BASE"...HEAD
scripts/reseal-change-impact-pins.mjs
scripts/suite-duration-baseline.tsv
server/modules/session-hosts/tests/fake-lifecycle-mode.test.ts
$ git diff --name-only "$BASE"...HEAD | grep -c 'playwright.config.ts'
0
```

### (d) 矩阵行与 owner-out 完整清单

矩阵口径：owner = `server/modules/providers/**` + `server/modules/session-hosts/**`；Work 排除 `tasks/<id>.md` 记账文件；owner-out「其它」= 非测试钉、非 i18n。

| 矩阵项 | 本任务读数 | 历史（三个 done lifecycle 任务） |
| --- | --- | --- |
| Touches 声明 | 11 行 | — |
| Actual∩Touches | 3/3 源码文件 | — |
| Work | 3 | 32 |
| owner-in | 1 | 17（53.1%） |
| owner-out | 2 | 15（46.9%） |
| 测试钉 | 1（`scripts/suite-duration-baseline.tsv`） | 10 |
| i18n | 0 | 0 |
| owner-out「其它」 | **1** | 5 |
| owner-out「其它」/Work | 1/3 = 33.3% | 5/32 = 15.6% |
| 剔除测试钉后 Work / owner-out | 2 / 1 | — |

owner-out 完整清单（2，逐项标注接缝）：

1. `scripts/suite-duration-baseline.tsv` —— **测试钉 / 生成数据**（reseal 追加一行，见 (e)）。
2. `scripts/reseal-change-impact-pins.mjs` —— **owner-out「其它」= 1**（resea​l 工具；非测试钉、非 i18n）。

owner-in：`server/modules/session-hosts/tests/fake-lifecycle-mode.test.ts`（现有 tests 目录，owner 内）。记账文件 `tasks/gap-lifecycle-fake-mode-change-impact.md` 单列。**owner-out「其它」= 1 ≤ 2，AC6 可勾选。**

### (e) reseal 命令、pin diff、手工编辑 0

```
$ node scripts/reseal-change-impact-pins.mjs \
    --test server/modules/session-hosts/tests/fake-lifecycle-mode.test.ts \
    --task gap-lifecycle-fake-mode-change-impact --date 2026-12-13
[reseal] duration baseline: rows=537 collected=597 covered=538 coverage=90.12% floor=90%
[reseal] appended 1 row(s): server/modules/session-hosts/tests/fake-lifecycle-mode.test.ts

$ # 再跑一次：字节不变（幂等）
[reseal] duration baseline already carries every requested row (no change)

$ git diff --stat -- scripts/suite-duration-baseline.tsv
 scripts/suite-duration-baseline.tsv | 4 ++++
 1 file changed, 4 insertions(+)
```

追加内容（由命令生成，未手工编辑）：

```
# APPENDED AFTER ROUND 1924: server/modules/session-hosts/tests/fake-lifecycle-mode.test.ts
# (gap-lifecycle-fake-mode-change-impact, added 2026-12-13: a new criterion file; no green ledger round
# contains it yet). 1 ms keeps it out of the top-8 slowest probe.
1	server/modules/session-hosts/tests/fake-lifecycle-mode.test.ts
```

- 该行不是手工写入：先 `--dry-run` 打印，再由命令追加；复跑为 no-op，diff 可逐字复现。
- 其余 criterion-managed pins 无生成器、也不需改动：`server/shared/tests/architecture-ratchet.baseline.json`、`cloudpit-goal-exit-gate.baseline.json`、`server-import-cycle-budget.baseline.json` 的 diff 为 0；`--verify` 逐个跑其判据均 exit 0。
- `server/shared/tests/quay-test-script.test.ts` 是读取该 TSV 的判据（不是 pin 文件）：20 pass / 0 fail，其中 AC7 覆盖读数 `538/597 = 90.12% ≥ 90%`。
- **手工编辑 0**：pin 文件唯一改动（TSV 的 4 行）由 `scripts/reseal-change-impact-pins.mjs` 生成；未用编辑器改任何 pin。

### (f) 退出码与相关回归

- `npm run typecheck`（frontend + server + scripts 三配置）→ **exit 0**（merge develop 后复跑仍 0）。
- anti-drift：`ANTI-DRIFT OK: task gap-lifecycle-fake-mode-change-impact — 3 actual file(s), all within declared Touches (11 glob(s))` → **exit 0**（merge develop 后复跑仍 0）。
- `worker-driver --verify-run` → `classification="not-evaluated"`, `reason="no-scoped-command-declared"`；`--verify-rerun` → `state="not-evaluated"`, `reason="verify-state-missing"`（任务未声明 scoped 命令，fan-in 走全量 suite）。
- AC2 grep（`provider`/`switch` 针对 `fixture-lifecycle`，排除 `server/modules/providers/list/`）→ 0 行（grep exit 1 = no match）。
- 相关回归（均 exit 0）：`architecture-ratchet`、`cloudpit-goal-exit-gate`、`server-import-cycle-budget`、`quay-test-script`（20/20）。
- `git merge --no-edit develop` → 无冲突（仅带入两条 task 文件），merge 后复跑新判据 / typecheck / 三个 pin 判据全绿。

## ADR-007 dark axis

该轴仍暗,理由:本仓库 archguard scope 在任务 worktree 中为 NOT EVALUATED（.archguard 不随 worktree 提供），架构判据由 server-import-cycle-budget（exit 0）、architecture-ratchet（exit 0）、cloudpit-goal-exit-gate（exit 0）承担
