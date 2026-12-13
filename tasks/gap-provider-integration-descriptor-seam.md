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

- [ ] AC1 **codebuddy settings/model-catalog 切片搬进 provider 包**：`server/modules/settings/codebuddy-models.*` 的 provider 专属逻辑由 provider 包实现，settings 路由经 registry 分发；相关 settings/model-catalog 测试 exit 0；贴出迁移前后文件清单。
- [ ] AC2 **无 provider id 分支**：`providers/list/**` 之外 `provider === 'codebuddy'` / `switch(provider)` 新增 = 0；`server/shared/tests/architecture-ratchet.test.ts` 的 `providerNameBranches` 判据 exit 0；贴 grep 与测试输出。
- [ ] AC3 **owner-out 语义文件 ≤10**：按矩阵口径（owner = `server/modules/providers/list/<provider>/`）计算本任务切片的 Work 与 owner-out；**owner-out 语义文件（非测试钉、非 i18n）≤10**，贴完整清单与 55 的对照；不得新增 shared settings/UI 条件。
- [ ] AC4 **参数化 contract test**：provider descriptor/capability/model-catalog contract test 遍历 registry（含 codebuddy 切片与 fake provider）；新增 provider 不需要改 sibling 专属断言；贴 tests/pass/fail。
- [ ] AC5 **回归与边界**：`npm run typecheck` exit 0；codebuddy settings/model catalog、provider capabilities、architecture-ratchet 相关测试 exit 0；`ANTI-DRIFT OK`。
- [ ] AC6 **矩阵记录**：把切片矩阵行（Touches / Actual∩Touches / Work / owner-in/out / 测试钉 / i18n）写入完成记录，与 119 / 116（97.5%）/ 93/96（96.9%）对比；owner-out 语义文件必须 ≤10，否则不得勾选。

## DoD

真实落地：codebuddy 的 settings/model-catalog 切片由 provider 包实现并在真实 settings 路由上跑通；贴出：

(a) provider port/descriptor 行与 codebuddy 包内实现文件；
(b) settings 路由不再出现 provider 名分支的 code/grep 读数；
(c) 相关 contract/settings/model-catalog 测试的 tests/pass/fail；
(d) owner-out 语义文件清单（≤10）与矩阵对照；
(e) 参数化 contract test 覆盖 fake provider 的读数；
(f) typecheck 与 anti-drift 退出码。

若 owner-out 语义文件 >10，任务保持未完成并记录每个超出的文件属于哪类接缝与下一步；不得放宽阈值。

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
- src/shared/tests/codebuddy-descriptor.test.tsx
- server/modules/settings/tests/codebuddy-models-json.test.ts
- server/modules/providers/tests/codebuddy-model-catalog.test.ts
- tasks/gap-provider-integration-descriptor-seam.md
