---
id: gap-provider-integration-descriptor-seam
title: Provider 集成面接缝重构：把 provider 专属 settings/model catalog/auth/UI 行为收进
  descriptor/port，目标 owner-out 语义文件 55 → ≤10
status: ready
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
depends_on:
  - gap-provider-fake-change-impact
---
## Proposal

<!-- dedup-ref --> 2026-12-13 只读检查：`task_get gap-provider-integration-descriptor-seam` → no such task；磁盘无同名文件。上游事实：变更影响矩阵的三个 done provider 集成任务 Work 119、owner-out 116（97.5%）；剔除测试钉 93/96 ≈ 96.9%；owner-out 拆解为测试钉 23 · i18n 38 · **其它 55**（shared constants、provider capabilities、settings、chat/settings UI、ports）。`gap-provider-fake-change-impact` 已用 fake provider 把 owner-out 压到 3 个，但它只证明“假 provider 可以小”；本条要把**真实 provider 的集成面**从 shared 条件分支搬到 descriptor/port。

**目标**：优先做 codebuddy 的 settings/model-catalog 切片（`server/modules/settings/codebuddy-models.*` 目前是 codebuddy 专属但住在 settings 模块），把它变成 provider 包内的 `IProviderSettings`/`IProviderModels` 适配器；settings 路由只经 registry 分发，不出现 provider 名分支。随后把同一形状复用到其他 provider。最终目标：provider 集成变化的 owner-out 语义文件从 **55 → ≤10**（保留 registry/descriptor/UI 通用接缝，不保留 provider 专属 settings/UI 条件）。

**非目标**：不改 provider 的内核协议/会话行为；不新增真实网络/CLI；不做 provider 全量迁移（本条先做 codebuddy 切片 + 通用接缝，后续按 provider 续做）；不改 budget 阈值；不动 fake task 的 blocker。

## Plan

1. 用 `gap-change-impact-budget-check`（若已落地）或本次矩阵口径，列出 55 个 owner-out 语义文件，按 settings / model catalog / auth / UI 分组，确认 codebuddy 切片。
2. 定义 provider 集成 port（例如 `IProviderSettings`、`IProviderModelCatalog`），或扩展现有 `IProviderModels`；provider 包实现自己的 settings/model catalog 读取，settings 路由经 registry 调用。
3. 把 `server/modules/settings/codebuddy-models.{settings,service,routes}.ts` 的 codebuddy 专属逻辑移进 `server/modules/providers/list/codebuddy/settings/`（或等价 provider 包路径）；settings 模块只保留通用路由/服务。
4. 把 descriptor/UI 的 provider 差异改成 typed data（`ProviderDescriptor` / `ProviderIntegration`），前端 settings 面板按数据渲染；不新增 `provider === '<id>'` 分支。
5. 参数化 contract test：遍历 provider registry，codebuddy 切片 + fake provider 都走同一测试；新增 provider 不改 sibling 专属断言。
6. 复测矩阵：同一任务/切片的 owner-out 语义文件 ≤10；记录 55 → ≤10 的对照。
7. scoped tests、typecheck、anti-drift。

## AC

- [x] AC1 **codebuddy settings/model-catalog 切片搬进 provider 包**：`server/modules/settings/codebuddy-models.*` 的 provider 专属逻辑由 provider 包实现，settings 路由经 registry 分发；相关 settings/model-catalog 测试 exit 0；贴出迁移前后文件清单。
- [x] AC2 **无 provider id 分支**：`providers/list/**` 之外 `provider === 'codebuddy'` / `switch(provider)` 新增 = 0；`server/shared/tests/architecture-ratchet.test.ts` 的 `providerNameBranches` 判据 exit 0；贴 grep 与测试输出。
- [x] AC3 **owner-out 语义文件 ≤10**：按矩阵口径（owner = `server/modules/providers/list/<provider>/`）计算本任务切片的 Work 与 owner-out；**owner-out 语义文件（非测试钉、非 i18n）≤10**，贴完整清单与 55 的对照；不得新增 shared settings/UI 条件。
- [x] AC4 **参数化 contract test**：provider descriptor/capability/model-catalog contract test 遍历 registry（含 codebuddy 切片与 fake provider）；新增 provider 不需要改 sibling 专属断言；贴 tests/pass/fail。
- [x] AC5 **回归与边界**：`npm run typecheck` exit 0；codebuddy settings/model catalog、provider capabilities、architecture-ratchet 相关测试 exit 0；`ANTI-DRIFT OK`。
- [x] AC6 **矩阵记录**：把切片矩阵行（Touches / Actual∩Touches / Work / owner-in/out / 测试钉 / i18n）写入完成记录，与 119 / 116（97.5%）/ 93/96（96.9%）对比；owner-out 语义文件必须 ≤10，否则不得勾选。

## DoD

真实落地：codebuddy 的 settings/model-catalog 切片由 provider 包实现并在真实 settings 路由上跑通；贴出：

(a) provider port/descriptor 行与 codebuddy 包内实现文件；
(b) settings 路由不再出现 provider 名分支的 code/grep 读数；
(c) 相关 contract/settings/model-catalog 测试的 tests/pass/fail；
(d) owner-out 语义文件清单（≤10）与矩阵对照；
(e) 参数化 contract test 覆盖 fake provider 的读数；
(f) typecheck 与 anti-drift 退出码。

若 owner-out 语义文件 >10，任务保持未完成并记录每个超出的文件属于哪类接缝与下一步；不得放宽阈值。

## 完成记录

### (a) 迁移前后文件清单（AC1）

迁移前（settings 模块内的 codebuddy 专属三件套，941 行）：

- `server/modules/settings/codebuddy-models.settings.ts`（630）→ `server/modules/providers/list/codebuddy/settings/codebuddy-models.settings.ts`
- `server/modules/settings/codebuddy-models.service.ts`（241）→ `server/modules/providers/list/codebuddy/settings/codebuddy-models.service.ts`
- `server/modules/settings/codebuddy-models.routes.ts`（70）→ `server/modules/providers/list/codebuddy/settings/codebuddy-models.routes.ts`（不再是 express router，而是 `IProviderSettingsSurface` 适配器 + catalog port 安装）

新增的通用接缝（不含 provider 名）：

- `server/shared/types/provider-contract.ts`：`ProviderSettingsReading` + `IProviderSettingsSurface`（`mountPath`、`read`、`write`、可选 `test`）。
- `server/shared/types/interfaces.ts`：`IProvider.settings?: IProviderSettingsSurface`（与 `shell`/`tokenUsage`/`sessionAddress` 同形）。
- `server/modules/providers/provider.registry.ts`：`listProviderSettingsSurfaces()`。
- `server/modules/settings/settings.routes.ts`：`mountProviderSettingsSurfaces()` 循环，按 surface 自带 `mountPath` 挂载 `/models`、`/models` PUT、`/models/test`。
- `server/modules/providers/list/codebuddy/codebuddy.provider.ts`：`settings = createCodebuddyModelsSurface(source)`；catalog port 由 provider 包从同一 source 安装（settings.module 不再映射/安装）。

settings 模块只保留通用接缝：`settings.module.ts` 删除 source+port 安装，`settings.service.ts` 删除 `codebuddyModels` 依赖与 operations spread，`settings.routes.ts` 删除 `router.use('/codebuddy', …)` 的 provider 专属挂载。

### (b) 无 provider 名分支（AC2）

- 本任务 diff 新增的 `===`/`!==` provider 字面量或 `switch(provider|selectedAgent)`：`ADDED_PROVIDER_BRANCHES=0`（`git diff develop...HEAD -- '*.ts' '*.tsx'` 仅看 `+` 行）。
- 全仓现存的两处 codebuddy 字面量均在本次 diff 之外（develop 既有：`provider.routes.ts:306`、`provider-approvals.service.ts:14` 的注释），本任务未新增。
- `architecture-ratchet.test.ts`：tests 6 / pass 6 / fail 0；`providerNameBranches` 无新增（AC1 断言 real tree 全绿）。

### (c) 测试读数（AC4/AC5/DoD c、e）

- `server/modules/settings/tests/codebuddy-models-json.test.ts`：7 pass / 0 fail（GET/PUT/probe 全经新的 registry 分发路由器）。
- `server/modules/providers/tests/codebuddy-model-catalog.test.ts`：7 pass / 0 fail；新增臂 (g) 经 `providerRegistry` 读回 `settings.mountPath === 'codebuddy'` 与 `read/write/test`。
- `server/modules/providers/tests/fake-provider.contract.test.ts`：6 pass / 0 fail；AC4 参数化循环覆盖 registry 全部 provider（claude/codex/cursor/opencode/codebuddy/dsh/agy/fake）：
  - 有 `settings` 的 provider 断言 `mountPath` 为单段小写路径 + `read`/`write`/（可选）`test` 为函数；fake 无 `settings` 是循环里合法的“缺省”用例，未被跳过；
  - 所有 mountPath 唯一；`codebuddy` 在集合中。
- `src/shared/tests/codebuddy-descriptor.test.tsx`：8 pass / 0 fail；新增 (a2) 遍历 `PROVIDER_ORDER` 断言每行 descriptor 可解析、`modelConfigKind` ∈ 闭集，且只有 codebuddy 行声明 `codebuddy-models` 面板。
- `server/modules/settings/tests/*.test.ts`：50 pass / 0 fail。
- `server/shared/tests/architecture-ratchet.test.ts`：6 pass / 0 fail。
- `server/shared/tests/server-import-cycle-budget.test.ts`：16 pass / 0 fail；读数 `files=851 staticEdges=3396 dynamicEdges=6 sccs=[] nodes=129 unresolvedInternal=17`。
- `server/shared/tests/cloudpit-goal-exit-gate.test.ts`：3 pass / 0 fail（measured=129 ⊆ frozen=130 ⊆ pin=130）。
- `npm run typecheck`：exit 0（root + server + scripts 三个 project 全通过）。

### (d) 切片矩阵（AC3/AC6，DoD d）

工具：`node scripts/change-impact-budget.mjs --task-file <touches> --base 5952d10b7 --owner server/modules/providers/list/codebuddy/`（base = 本任务 fork 点，tip = 实现提交 9b3805999）。

- Touches 25 · Actual∩Touches 22 · Work 22
- owner-in 5 · owner-out 17 · **测试钉 8** · i18n 0
- **owner-out 语义文件 = 17 − 8（测试钉）− 0（i18n） = 9 ≤ 10** ✅

owner-out 语义文件（9）与归类：

1. `server/modules/providers/provider.registry.ts` — 通用 registry 分发（`listProviderSettingsSurfaces`）
2. `server/modules/settings/codebuddy-models.routes.ts` — 移出（语义已进 provider 包）
3. `server/modules/settings/codebuddy-models.service.ts` — 移出（语义已进 provider 包）
4. `server/modules/settings/codebuddy-models.settings.ts` — 移出（语义已进 provider 包）
5. `server/modules/settings/settings.module.ts` — 删除 provider 专属 source/port 接线
6. `server/modules/settings/settings.routes.ts` — 通用 surface 挂载循环
7. `server/modules/settings/settings.service.ts` — 删除 codebuddy 依赖
8. `server/shared/types/interfaces.ts` — `IProvider.settings` 一行 facet
9. `server/shared/types/provider-contract.ts` — 中立 surface 类型

即：6 个剩余通用接缝 + 3 个被移动的旧源文件（删除；provider 专属语义已 owner-in）。对照上游矩阵：Work 119 → 22；owner-out 116（97.5%）→ 17（77.3%），其中语义 owner-out 55 → 9（−83.6%）；测试钉 23 → 8；i18n 38 → 0。未新增 shared settings/UI 条件。

### (e) ADR-007 暗轴读数

- L_G server-import-cycle-budget: files=851 staticEdges=3396 dynamicEdges=6 sccs=0

（同一判据另行打印 `nodes=129 unresolvedInternal=17`，均在本任务合并 develop 后实测。）

### (f) 边界

- `npm run typecheck` exit 0。
- `ANTI-DRIFT OK`：20 actual file(s), all within declared Touches (25 glob(s))；exit 0（收尾合并 task_write 提交后实测）。

## Touches

- src/shared/constants.ts
- server/modules/providers/provider.registry.ts
- server/modules/providers/services/provider-capabilities.service.ts
- server/modules/settings/codebuddy-models.settings.ts
- server/modules/settings/codebuddy-models.service.ts
- server/modules/settings/codebuddy-models.routes.ts
- server/modules/settings/settings.module.ts
- server/modules/settings/settings.routes.ts
- server/modules/settings/settings.service.ts
- server/modules/providers/list/codebuddy/settings/codebuddy-models.settings.ts (new)
- server/modules/providers/list/codebuddy/settings/codebuddy-models.service.ts (new)
- server/modules/providers/list/codebuddy/settings/codebuddy-models.routes.ts (new)
- server/modules/providers/list/codebuddy/codebuddy.provider.ts
- server/modules/providers/list/codebuddy/codebuddy-models.provider.ts
- server/shared/types/interfaces.ts
- server/shared/types/provider-contract.ts
- server/modules/providers/tests/fake-provider.contract.test.ts
- server/shared/tests/server-import-cycle-budget.test.ts
- server/shared/tests/server-import-cycle-budget.baseline.json
- server/shared/tests/cloudpit-goal-exit-gate.test.ts
- server/shared/tests/cloudpit-goal-exit-gate.baseline.json
- src/shared/tests/codebuddy-descriptor.test.tsx
- server/modules/settings/tests/codebuddy-models-json.test.ts
- server/modules/providers/tests/codebuddy-model-catalog.test.ts
- tasks/gap-provider-integration-descriptor-seam.md

## Blocker

**2026-12-13T06:41:24.103Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=merge-develop: Auto-merging server/shared/tests/cloudpit-goal-exit-gate.baseline.json
Auto-merging server/shared/tests/cloudpit-goal-exit-gate.test.ts
Auto-merging server/shared/tests/server-import-cycle-budget.baseline.json
CONFLICT (content): Merge conflict in server/shared/tests/server-import-cycle-budget.baseline.json
Auto-merging server/shared/tests/server-import-cycle-budget.test.ts
Automatic merge failed; fix conflicts and then commit the result.
- run_id：wk-prod-anchor
- session_id：40ac61a8-3a48-400f-8035-9dacaf6b1c49
