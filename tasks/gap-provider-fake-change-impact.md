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

- [ ] AC1 **fake provider 可用**：`npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/fake-provider.contract.test.ts` exit 0；fake 的 capabilities/models/sessions/shell fixture 断言通过；不发起真实网络/CLI；生产 `PROVIDER_DESCRIPTORS`/session 列表在非 test 环境不出现 fake（贴出读数）。
- [ ] AC2 **无 provider id 分支**：在 `providers/list/**` 之外执行 `grep -RInE "provider *[!=]== *['\"]fake['\"]|switch *\\(.*provider.*\\)" src server --include=*.ts --include=*.tsx | grep -v 'server/modules/providers/list/'` 输出 0；`server/shared/tests/architecture-ratchet.test.ts` 的 `providerNameBranches` 判据 exit 0；没有新增 shared settings/UI 条件（贴命令与逐字输出）。
- [ ] AC3 **owner-out ≤ 10**：用矩阵口径计算 fake provider 任务的 Actual∩Touches、Work、owner-in/out（owner = `server/modules/providers/list/fake/`）；**owner-out Work 文件 ≤ 10**，并贴出完整清单；清单中不得出现 shared settings/UI 的新条件分支（descriptor/registry/i18n/test fixture 属允许接缝，需逐项标注）。原始 range 与 Touches 外交集不计入归属，按矩阵方法说明。
- [ ] AC4 **参数化 contract test**：现有 descriptor/capability/model-catalog contract test 改为遍历 provider（或新增一个参数化 test），fake 作为 fixture 自动覆盖；新增 fake 不需要改 sibling provider 的专属断言；贴 tests/pass/fail。
- [ ] AC5 **隔离与回归**：`npm run typecheck` exit 0；fake 不出现在生产 session 列表/设置 UI（贴一个非 test 环境读数）；相关 provider 测试（至少 descriptor/capability/model catalog）exit 0；anti-drift Touches 通过。
- [ ] AC6 **矩阵记录**：把 fake provider 的矩阵行（Touches / Actual∩Touches / Work / owner-in/out / 测试钉 / i18n）写进完成记录，并与 119 / 116（97.5%）/ 93/96（96.9%）的历史读数对比；owner-out 必须 ≤ 10，否则不得勾选 AC6。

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
- tasks/gap-provider-fake-change-impact.md
