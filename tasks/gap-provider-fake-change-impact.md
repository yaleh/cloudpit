---
id: gap-provider-fake-change-impact
title: Provider 变化影响预算：新增 fake provider（descriptor 行 + 最小 adapter + fixture），验证
  providers/list 外无 provider id 分支、owner-out ≤ 10
status: ready
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
---
## Proposal

<!-- dedup-ref --> 2026-12-13 只读检查：`task_get gap-provider-fake-change-impact` → no such task；`task_list prefix=gap-provider-fake` → 0；磁盘无同名文件。相邻任务边界：`gap-provider-capability-facets-replace-name-branches`（done）已把 provider 名字分支收进 `IProvider*` / `PROVIDER_DESCRIPTORS`；`gap-module-standards-inheritance-polymorphism-reuse`（done）写下「providers/list 之外不新增 provider id 分支」规则；provider M0–M6 任务负责各 provider 的真实 adapter。本条不是重复实现，而是**用一个 fake provider 作为变更影响预算的承重实验**：如果新增一个假 provider 仍要在 shared settings/UI/i18n/测试钉里改超过 10 个 owner-out 文件，说明 seam 仍未封装好。

**矩阵证据（只读，2026-12-13）**：最近三个 done provider 集成任务的 Work 文件 119 个，owner-out 116（97.5%）；剔除测试钉仍 93/96 ≈ 96.9%。owner-out 拆解：测试钉 23 · i18n 38 · 其它 55（shared constants、provider capabilities、settings、chat/settings UI、ports）。这说明 provider 的集成腿仍主要落在 provider 包外。

**目标**：新增一个测试用 `fake` provider（不暴露给生产 UI），只允许：
- `server/modules/providers/list/fake/`（最小 adapter + fake capabilities/fixtures）
- 一行 descriptor/registry 注册（`PROVIDER_DESCRIPTORS` 或 provider package manifest）
- provider 作用域的 i18n（如有）
- 参数化 contract test 的 fixture
不得在 `providers/list/**` 之外新增 `provider === 'fake'` / `provider !== 'fake'` / `switch(provider)` 分支；不得新增 shared settings/UI 条件。

**非目标**：不改现有 provider 行为；不新增真实网络/CLI 调用；不把 fake provider 暴露给生产 session 列表；不做全量 suite；不重跑/改本矩阵之外的任务。

## Plan

1. 定义 fake provider：id `fake`（或 `fixture`，取不与现有 provider 冲突的 id），最小 `IProvider` 实现：`capabilities`（lifecycleModes per-run、无 resident）、`models`（静态 fixture）、`sessions`（空历史/fixture）、`shell`（no-op）、`auth`（none）。`runtime`/`hostDriver` 不声明。
2. 注册：只允许一个注册点。优先用 test fixture 注册表（生产 `PROVIDER_DESCRIPTORS` 不出现 fake，或加 `testOnly: true` 且 UI/session 列表过滤）；registry 通过 package manifest/registry row 发现。AC 要求「新增 provider 的注册点只有一个」。
3. fixture：`server/modules/providers/tests/fixtures/fake-provider/` 或 provider 包内 fixture；参数化 contract test 遍历 `PROVIDER_DESCRIPTORS`/registry，包含 fake；断言 fake 的 session/history/capabilities。
4. 变更影响测量：用矩阵口径计算 fake provider 任务的实际归属 diff；owner = `server/modules/providers/list/fake/`；owner-out Work 文件 ≤ 10；列出 owner-out 完整清单，逐项标注属于 descriptor/registry/i18n/test 接缝，还是新增 shared settings/UI 条件（后者不允许）。
5. 隔离：确保生产构建不含 fake 的 UI 入口/session 列表；测试通过后 fake 只在 test fixture 中可用。
6. 跑 scoped tests、typecheck、anti-drift。

## AC

- [x] AC1 **fake provider 可用**：`npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/fake-provider.contract.test.ts` exit 0；fake 的 capabilities/models/sessions/shell fixture 断言通过；不发起真实网络/CLI；生产 `PROVIDER_DESCRIPTORS`/session 列表在非 test 环境不出现 fake（贴出读数）。
- [x] AC2 **无 provider id 分支**：在 `providers/list/**` 之外执行 `grep -RInE "provider *[!=]== *['\"]fake['\"]|switch *\\(.*provider.*\\)" src server --include=*.ts --include=*.tsx | grep -v 'server/modules/providers/list/'` 输出 0；`server/shared/tests/architecture-ratchet.test.ts` 的 `providerNameBranches` 判据 exit 0；没有新增 shared settings/UI 条件（贴命令与逐字输出）。
- [x] AC3 **owner-out ≤ 10**：用矩阵口径计算 fake provider 任务的 Actual∩Touches、Work、owner-in/out（owner = `server/modules/providers/list/fake/`）；**owner-out Work 文件 ≤ 10**，并贴出完整清单；清单中不得出现 shared settings/UI 的新条件分支（descriptor/registry/i18n/test fixture 属允许接缝，需逐项标注）。原始 range 与 Touches 外交集不计入归属，按矩阵方法说明。
- [x] AC4 **参数化 contract test**：现有 descriptor/capability/model-catalog contract test 改为遍历 provider（或新增一个参数化 test），fake 作为 fixture 自动覆盖；新增 fake 不需要改 sibling provider 的专属断言；贴 tests/pass/fail。
- [x] AC5 **隔离与回归**：`npm run typecheck` exit 0；fake 不出现在生产 session 列表/设置 UI（贴一个非 test 环境读数）；相关 provider 测试（至少 descriptor/capability/model catalog）exit 0；anti-drift Touches 通过。
- [x] AC6 **矩阵记录**：把 fake provider 的矩阵行（Touches / Actual∩Touches / Work / owner-in/out / 测试钉 / i18n）写进完成记录，并与 119 / 116（97.5%）/ 93/96（96.9%）的历史读数对比；owner-out 必须 ≤ 10，否则不得勾选 AC6。

## DoD

真实落地：fake provider 作为 test fixture 被 registry/contract test 真正加载一次，且生产环境不可见；贴出：

(a) fake provider 的 descriptor/registry 行与 adapter 文件；
(b) contract test 的 tests/pass/fail 与 fake capabilities/session 读数；
(c) `providers/list/**` 外 provider id 分支 grep 为 0 的逐字输出；
(d) owner-out 完整文件清单（≤10）与矩阵行；
(e) 非 test 环境 fake 不可见的读数；
(f) typecheck 与 anti-drift 退出码。

若 owner-out > 10，任务保持未完成并记录每个超出的文件属于哪类接缝、需要什么下一步；不得放宽阈值。

## Touches

- server/modules/providers/list/fake/ (new)
- server/modules/providers/tests/fake-provider.contract.test.ts (new)
- server/modules/providers/tests/fixtures/fake-provider/ (new)
- src/shared/constants.ts (only if a descriptor row is required; keep one row)
- server/modules/providers/provider.registry.ts (only if a registry row is required)
- server/shared/tests/architecture-ratchet.baseline.json (only if the ratchet baseline must move; prefer zero)
- server/shared/tests/cloudpit-goal-exit-gate.test.ts (recorded-change: add modules/providers/list/fake to GATE_DIRECTORY_PIN)
- server/shared/tests/cloudpit-goal-exit-gate.baseline.json (recorded-change: add modules/providers/list/fake to moduleDirectories in the same reviewed change)
- scripts/suite-duration-baseline.tsv (append the new server test file's dispatch row; baseline coverage must stay >= 90%)
- tasks/gap-provider-fake-change-impact.md

## Completion Record

### (a) descriptor/registry 行与 adapter 文件

- **descriptor fixture 行**：`server/modules/providers/list/fake/fake.fixtures.ts` → `FAKE_PROVIDER_DESCRIPTOR`（`id:'fake'`、`displayName:'Fake'`、`testOnly:true`）。行随 fixture 走：生产 `src/shared/constants.ts::PROVIDER_DESCRIPTORS` 不新增行、`LLMProvider` 不扩，因此生产 UI/settings 的类型面不变。
- **唯一注册点**：`server/modules/providers/tests/fixtures/fake-provider/index.ts::installFakeProviderFixture()` → `providerRegistry.registerTestProvider(createFakeProvider())`，并在同一处调用 `providerCapabilitiesService.declareRuntimeProviderCapabilities({provider:'fake', lifecycleModes:['per-run'], defaultLifecycleMode:'per-run', multiplexedHost:false})`。
- **adapter**：`server/modules/providers/list/fake/fake.provider.ts`（`FakeProvider` / `createFakeProvider()`），barrel `server/modules/providers/list/fake/index.ts`。
- **registry 接缝**：`server/modules/providers/provider.registry.ts::registerTestProvider()` —— 拒绝已存在的 id（`PROVIDER_ALREADY_REGISTERED`），返回撤销函数；registry **不 import** fixture 包，生产构建无该边。

### (b) contract test tests/pass/fail 与 fake 读数

命令（AC1 原文）与读数：

```
$ npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/fake-provider.contract.test.ts
✔ (AC1) the fixture is loaded by the SAME registry the product resolves against
✔ (AC1) fake capabilities: per-run only, declared through the capability matrix
✔ (AC1) fake models/sessions/shell answer from static fixtures
✔ (AC1) the fake runtime fails closed instead of accepting a dispatch
✔ (AC4) parameterized facet contract covers every registered provider, fixture included
✔ (AC5) a fresh non-test process does not list the fixture
ℹ tests 6   pass 6   fail 0   exit 0
```

- **capabilities**：`lifecycleModes=['per-run']`、`defaultLifecycleMode='per-run'`、`multiplexedHost=false`、`residentFeatures=undefined`；`resolveLifecycleModes('fake')=['per-run']`。
- **models**：`OPTIONS=[fake-standard, fake-fast]`、`DEFAULT='fake-standard'`（DEFAULT 命中 OPTIONS）；`getCurrentActiveModel()={model:'fake-standard'}`。
- **sessions**：`transcriptFileBacked=false`；`fetchHistory('fixture-session')` → `total=2, messages=2, hasMore=false`；`offset:1, limit:1` → 1 条、`startIndex=1`；`normalizeMessage(fixture row)` → `kind:'text'` 的规范化消息，未知行 → `[]`。
- **shell**：`launchCommand({})='fake'`、`resumeSessionId:'abc-123'` → `fake --resume "abc-123"`、`initialCommand` 原样返回。
- **无真实网络/CLI**：所有 facet 读静态 fixture；`runtime.run` 以 `FAKE_PROVIDER_NO_RUNTIME` 失败封口，`abort()` 返回 false。

### (c) AC2 grep 逐字输出

```
$ cd <worktree> && grep -RInE "provider *[!=]== *['\"]fake['\"]|switch *\\(.*provider.*\\)" src server --include=*.ts --include=*.tsx | grep -v 'server/modules/providers/list/'
$ echo ${PIPESTATUS[0]}
1
```

`1` 是 grep「无匹配」的退出码 —— 输出 0 行。`architecture-ratchet.test.ts`：6 pass / 0 fail，exit 0，`providerNameBranches` 维度绿（打印 `可下调基线` 的均为下降读数）。新增 shared settings/UI 条件：0（改动清单不含 `src/`、settings、i18n）。

### (d) 矩阵行与 owner-out 完整清单

矩阵口径：**Work** = 本任务实际改动的源码/数据文件（排除 `tasks/<id>.md` 记账文件，单列）；**owner** = `server/modules/providers/list/fake/`；与 Touches 之外的交集不计入归属（本任务该交集为 0）。

| 矩阵项 | 读数 |
| --- | --- |
| Touches 声明 | 10 行（3 个 new 包/文件 + registry + 2 个条件行 + 3 个 recorded-change/数据文件 + task 文件） |
| Actual∩Touches | 9/9 个源码/数据文件 |
| Work | 9 |
| owner-in | 3（`fake.fixtures.ts` / `fake.provider.ts` / `index.ts`） |
| owner-out | **6** |
| 测试钉 | 2 |
| 架构/派发数据引脚 | 2 |
| i18n | 0 |
| 新增 shared settings/UI 条件 | 0 |
| owner-out / Work | 6/9 = 66.7% |
| 剔除测试钉（7 / 4） | 57.1% |

owner-out 完整清单（6，≤ 10，逐项标注接缝）：

1. `server/modules/providers/tests/fake-provider.contract.test.ts` —— **测试钉**（参数化 contract test，AC4 的 fixture 覆盖入口）。
2. `server/modules/providers/tests/fixtures/fake-provider/index.ts` —— **test fixture / 唯一注册点**（`installFakeProviderFixture`）。
3. `server/modules/providers/provider.registry.ts` —— **registry 接缝**（generic `registerTestProvider`；非 provider-id 分支）。
4. `server/shared/tests/cloudpit-goal-exit-gate.test.ts` —— **架构记录变更引脚**（`GATE_DIRECTORY_PIN` 增加 `modules/providers/list/fake`，与 JSON 同批）。
5. `server/shared/tests/cloudpit-goal-exit-gate.baseline.json` —— **架构记录变更基线**（`moduleDirectories` 增加同一目录，与 source pin 同批）。
6. `scripts/suite-duration-baseline.tsv` —— **suite 派发数据引脚**（新 server 测试文件的 dispatch row，保持 AC7 覆盖率 ≥ 90%）。

记账文件 `tasks/gap-provider-fake-change-impact.md` 单独列出；若把它也计入 Work，则 Work=10、owner-out=7，仍远低于 10。

历史对比：119 Work / 116 owner-out（97.5%）、剔除测试钉 93/96（96.9%）；本任务 9 / 6（66.7%）、剔除测试钉 7 / 4（57.1%）。**owner-out=6 ≤ 10，AC6 可勾选。**

### (e) 非 test 环境 fake 不可见

```
$ cd <worktree> && TSX_TSCONFIG_PATH=server/tsconfig.json node --import tsx -e "import('./server/modules/providers/provider.registry.ts').then((m)=>{console.log('IDS='+m.providerRegistry.listProviders().map((p)=>p.id).sort().join(','));process.exit(0)})"
IDS=agy,claude,codebuddy,codex,cursor,dsh,opencode
```

新进程从未调用 fixture 注册点，`listProviders()` 只有 7 个 union provider，无 `fake`。同一读数已固化在 `(AC5)` 用例中（子进程读真实 registry，断言 `claude` 在、fixture 不在）。

### (f) 退出码与相关回归

- `npm run typecheck`（frontend + server + scripts 三配置）→ **exit 0**（merge develop 后复跑仍 0）。
- `anti-drift-touches-check.js --task gap-provider-fake-change-impact --worktree <wt> --merge-target develop` → `ANTI-DRIFT OK: ... all within declared Touches`，**exit 0**（新增 3 个 recorded-change/数据文件已写入 `## Touches`）。
- `worker-driver --verify-run` → `classification="not-evaluated"`, `reason="no-scoped-command-declared"`（任务未声明 scoped 命令；fan-in 直接全量 suite）。
- **recorded-change 修复（2026-12-13，前一轮 exited-not-landed 的两个 suite 红）**：
  - `server/shared/tests/cloudpit-goal-exit-gate.test.ts` → **3 pass / 0 fail，exit 0**。`GATE_DIRECTORY_PIN` 与 `cloudpit-goal-exit-gate.baseline.json.moduleDirectories` 同批加入 `modules/providers/list/fake`；读数 `directory arm: measured=128 frozen=129 ... missing=["modules/database/repositories"]`、`directory pin: pin=129 baselineOutsidePin=[]`、`utils arm: measured=116 frozen=116`。
  - `server/shared/tests/quay-test-script.test.ts` → **20 pass / 0 fail，exit 0**。新 server 测试文件补进 `scripts/suite-duration-baseline.tsv`（追加 row，注释记录 `__PERFILE__ duration_ms=1552`），AC7 覆盖率恢复 ≥ 90%（537/597 → 538/597，阈值 537.3）。
- 相关回归（均 exit 0）：`provider-capability-truth-drift` + `provider-shell-facet` + `provider-capabilities-cancel-queued` = 15 pass / 0 fail；`provider-models.service` = 34 / 0；`architecture-ratchet` = 6 / 0；`server-import-cycle-budget` = 16 / 0（含新目录 leaf 规则：`server/modules/providers/list/fake` 只向 `shared/**` 出边）；`providers-websocket-cycle` = 1 / 0。
- `git merge --no-edit develop` → 无冲突（仅带入 task 文件改动），merge 后复跑 contract / typecheck / ratchet / cycle-budget / 两个 suite 引脚测试全绿。

## ADR-007 dark axis

该轴仍暗,理由:本仓库 archguard scope 在任务 worktree 中为 NOT EVALUATED（.archguard 不随 worktree 提供），架构判据由 server-import-cycle-budget 承担并 exit 0（16/16）

## Blocker

**2026-12-13T04:16:27.674Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: not ok - server/shared/tests/cloudpit-goal-exit-gate.test.ts:   AssertionError [ERR_ASSERTION]: a directory outside the frozen baseline is a NEW module directory: modules/providers/list/fake. This is a recorded-change ratchet: add it to cloudpit-goal-exit-gate.baseline.json.moduleDirectories AND to GATE_DIRECTORY_PIN in the same reviewed change. [baseline A/B: HARD RED (task-introduced-red) — the task's red set is NOT a subset of the develop baseline red set: added=server/shared/tests/quay-test-script.test.ts,server/shared/tests/cloudpit-goal-exit-gate.test.ts,server/shared/tests/quay-test-script.test.ts,server/shared/tests/cloudpit-goal-exit-gate.test.ts changed=-]
- run_id：wk-prod-anchor
- session_id：fe850425-abcc-4407-b488-8f26513e9e06
- **已解决（2026-12-13 续做轮）**：两红均按 recorded-change 契约修复并单文件复跑绿：gate pin+baseline 同批登记 `modules/providers/list/fake`；新测试文件补进 duration baseline。详见完成记录 (f)。
