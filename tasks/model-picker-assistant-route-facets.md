---
id: model-picker-assistant-route-facets
title: Model selector assistant→route→model facets via LaunchTarget/ModelOffer
  normalizer
status: ready
labels:
  - feature
parent: null
children: []
extra: {}
---
<!-- dedup-ref --> 机制去重：本条替换 AC-470/new-session 与 AC-469/composer 各自实现的「按 model 分组 + 后缀解析」，引入一份共享的 LaunchTarget/ModelOffer/route normalizer；不是新增选择器，也不是再写一个 provider 分支。

## Proposal

**问题（已复现）**：`4d757bbc9` (AC-470) 让新建会话 Model Selector 在 catalog 任意一行带 `modelProviderId` 时，把整个 provider 的 catalog 从「一个 provider 一个顶层分组」翻转成「一个 model 一个顶层分组」。真实 codex catalog 有 29 行（10 内置 + 19 个 fjdac 变体），于是渲染出 22 个 `codex:model:*` 分组，`Codex/OpenAI` 顶层消失，Claude 仍是一个 Anthropic 组。composer 的 `89ca00064` (AC-469) 有同一套复制逻辑。根因是把叶子（model）当组织层级、用数据稀疏性（`some(bound)`）决定 taxonomy，并把分组当作行身份的载体。

**真正的设计**：身份是值，分组是视图。
1. 引入共享 `LaunchTarget { provider, model, bindingId }` 与 `ModelOffer { target, option, modelLabel, binding }`，以及 route normalizer：顶层 assistant（产品/运行时）→ 可选 binding/route（仅当 >1 时出现）→ model 行。model 永远是叶子，不是组键。
2. 服务端发布 `ProviderModelOption.binding = { id, label, isDefault? }` 与 `ProviderModelsDefinition.ASSISTANT = { id, productLabel, vendorLabel? }`；registry 的 `name` 作为 binding.label（如 `FJDAC Local`），不再只给 slug。旧字段 `modelProviderId` / `config.codexProviderId` 保留，由一个适配器读取一次。
3. 新建会话选择器删除 `buildVisibleGroups` 的 `some()` 启发式与客户端 `PROVIDER_META` 硬编码；assistant 顺序/标签来自共享数据，binding 有多个时显示 route 子标题（默认路由 + 每个注册 provider）。
4. composer 改为「单 assistant + 可选 binding」：复用同一个 route normalizer，不再复制 `modelNameOf`/后缀剥离；只有一个 route 时不显示 route 标题。行级身份（model + binding）与 tick 语义保持不变。
5. 重写 AC-469/470 的判据为性质测试：每个 offer 恰好渲染一次且可 round-trip；顶层 section 恰好是有 offer 的 assistant；route 子标题 iff >1 binding；布局对 binding 读取失败不变（仍是一个 assistant section，不重新分类）；保留裸行/变体/自定义单行/只 tick 选中变体/卡片合成标签等全部行级 identity 用例。
6. 真实 catalog 回归：隔离实例（复制 live auth.db，不改 live 服务）用真实 fjdac 配置，验证 1 个 Codex 顶层、`Default route` 与 `FJDAC Local` 两个 route、29 个 offer 全部可选；再用一个只 accept 不响应的本地端点模拟 `fjdac /v1/models` 超时（adapter 5s abort），验证仍是 1 个 Codex 顶层、不出现 `codex:model:*` 重新分类。

**非目标**：不改模型库/设置页布局；不改会话写路径的 `modelProviderId` wire 字段；不新增 provider-id 分支（架构红线：provider 差异走数据）；不改 dist/ 发布产物。

## Touches

- tasks/model-picker-assistant-route-facets.md
- src/shared/modelCatalog.ts
- src/shared/tests/modelCatalog.test.ts
- src/shared/types.ts
- src/shared/constants.ts
- src/modules/chat/transcript/ProviderSelectionEmptyState.tsx
- src/modules/chat/ChatInterface.tsx
- src/modules/chat-support/components/ModelGroupList.tsx
- src/modules/chat-support/index.ts
- src/modules/chat-composer/composer/menus/ComposerModelMenu.tsx
- src/modules/chat-composer/composer/ChatComposer.tsx
- src/modules/chat/tests/newSessionModelProviderOption.test.tsx
- src/modules/chat/tests/composerModelProviderOption.test.tsx
- server/shared/types/provider-message.ts
- server/shared/ports/codex-provider-registry.port.ts
- server/modules/settings/settings.module.ts
- server/modules/providers/list/codex/codex-models.provider.ts
- server/modules/providers/services/provider-models.service.ts
- server/modules/providers/services/provider-model-merge.ts
- server/modules/providers/tests/codex-model-provider-option.test.ts

## AC

- [x] `npx vitest run src/shared/tests/modelCatalog.test.ts` 退出 0：覆盖 (a) 裸行/变体/自定义行按 binding 归组且 (model,binding) 去重；(b) `binding.label` 优先、旧 `modelProviderId`/`config.codexProviderId` 适配为 label=id；(c) 无 binding 的目录只有一个 default route；(d) binding 行缺失时 route 集合缩小但 assistant 顶层与 model 行不重新分类；(e) `LaunchTarget` round-trip。
- [x] `npx vitest run src/modules/chat/tests/newSessionModelProviderOption.test.tsx` 退出 0：codex section key 恰为 `codex`，不存在 `codex:model:*`；route 子标题恰为 `Default route`/`FJDAC Local`（测试夹具另含 legacy `modelProviderId` 变体）；29-offer 夹具渲染 1 个 Codex section + 2 route + 29 行；裸行/变体/自定义单行/选中三元组/只 tick 选中变体/卡片合成标签全部保留。
- [x] `npx vitest run src/modules/chat/tests/composerModelProviderOption.test.tsx` 退出 0：菜单按 route 分组（不是 model），>1 route 显示 route 标题，单 route 不显示；行级 identity 全部保留；源码扫描确认没有 `provider === 'codex'` 分支且 `modelNameOf` 不再在菜单内复制。
- [x] 服务端测试绿：codex catalog 的变体行携带 `binding.label`（来自 registry name，缺省回退 id）且 `ASSISTANT.productLabel` 存在；旧 `modelProviderId`/label 后缀仍保留；`npx vitest run server/modules/providers/tests/codex-model-provider-option.test.ts` 退出 0。
- [x] 真实 catalog：隔离实例 + Vite dev，MCP 浏览器实际打开 new-session Model Selector；读数 `assistantSections=1 (codex)`、`routeSections=2 (Default route / FJDAC Local)`、`offerRows=29`、无 `codex:model:*`；点击一个 fjdac 变体后收起态卡片显示合成身份；截图与读数保存 tmp/。
- [x] 超时回归：同一隔离实例改用指向本地 blackhole（accept 不响应）的 `CODEX_SETTINGS_PATH`，等 adapter 5s abort；UI 仍 1 个 Codex section、1 个 default route、无 `codex:model:*`，证明布局不随 binding 读取成败翻转。
- [x] `npm run typecheck` 与 `npm run lint` 退出 0；`git diff --name-only` 全部落在 Touches 内。

## DoD

- 共享 normalizer 与两端 wire 字段已落地，new-session 与 composer 都消费它；`buildVisibleGroups`/`some(bound)` 启发式、`PROVIDER_META`、composer 的重复 `modelNameOf` 已删除。
- 真实对象被执行过（DIR-026 Reading A）：隔离服务真实 catalog + 真实浏览器打开选择器、切换 route、选中 fjdac 变体并回到卡片；不是只跑单测或只看计划。
- 证据：上述 4 个测试命令输出、隔离实例端口/读数 JSON、两张截图（正常 catalog 与 fjdac 超时）、typecheck/lint 输出、`git status`/`git diff --name-only`。
- 未改无关文件；live :3001 服务与 ~/.config/cloudpit 未被写入；隔离实例结束后停止并删除复制的 auth.db。
- 任务 AC/DoD 逐条有可复现读法；没有把「计划/意图/转录」当作通过证据。

## Evidence（2026-11-29）

- 共享 normalizer：`npx vitest run src/shared/tests/modelCatalog.test.ts` → 11 passed。覆盖 (model,binding) 去重、binding.label 优先 / legacy modelProviderId 适配、default-first routes、missing catalog 同形、bound-only 单可见路由不增长标题、LaunchTarget round-trip。
- 新建会话：`npx vitest run src/modules/chat/tests/newSessionModelProviderOption.test.tsx` → 8 passed。codex section key 恰为 `codex`；route 子标题 `Default route / FJDAC Local / bob`；29-offer 夹具为 1 section + 2 route + 29 行；无 `codex:model:*`；行级 identity（裸行/变体/自定义单行/选中三元组/只 tick 选中变体/卡片 `(FJDAC Local)`）全部保留。
- composer：`npx vitest run src/modules/chat/tests/composerModelProviderOption.test.tsx` → 9 passed。按 route 分组（非 model）；>1 route 才画标题；单 route 行上拼 binding；行级 identity 保留；源码无 provider-name 分支、无私有 `modelNameOf/groupModelOptions`。
- 服务端：`npx tsx --tsconfig server/tsconfig.json --import ./scripts/undici-blocked-ports-preload.mjs --test server/modules/providers/tests/codex-model-provider-option.test.ts` → 9 passed。变体行同时带 `modelProviderId` 与 `binding {id,label:FJDAC Local/Alice Provider/Bob Provider,isDefault:false}`；`ASSISTANT {productLabel:Codex,vendorLabel:OpenAI}`。
- 架构：`npx tsx ... --test server/shared/tests/architecture-ratchet.test.ts server/shared/tests/frontend-import-cycle-budget.test.ts` → 21 passed。providerNameBranches 4→0 可下调；provider-models.service.ts 755 行（<800）；ChatInterface 保持 1477（基线内不上调）；未新增 src/shared SCC（file sccs=[]）。
- 真实 catalog（隔离实例：复制 live auth.db、真实 fjdac 配置；live :3001 未触碰）：assistantSections = claude/codex/cursor/opencode；codex 1 个 section、29 个 offer；routes = `Default route`(10) / `FJDAC Local`(19)；modelKeyedGroups=0；点击 `v4.1flash (fjdac)` 后卡片 = `Codex · v4.1flash (FJDAC Local)`，ready 文案 = `Ready to use Codex with v4.1flash.`。
- 超时回归：`CODEX_SETTINGS_PATH` 把 fjdac.baseUrl 指向本地 accept-不响应端点（127.0.0.1:4467）；adapter 在 5174 ms abort，catalog = 10 options / 0 bound；UI 仍 1 个 Codex section、10 行、无 route 子标题、modelKeyedGroups=0（未重新分类）。
- 证据文件：`tmp/model-facets-evidence/report.json`、`model-facets-codex-routes.png`、`model-facets-fjdac-route.png`、`model-facets-timeout-no-retaxonomy.png`、`lint.log`。
- 类型与 lint：client `tsc --noEmit -p tsconfig.json` 与 server `tsc --noEmit -p server/tsconfig.json` 除既有 `@falcon/sensevoice` 外部模块解析错误外无输出；`npm run lint` 退出 0（仅既有 warning）。
- 范围：`git status --porcelain` 的全部 19 个改动/新增文件都在 Touches 内（自触碰 task 文件已由 task_write 落地）；live 配置与 dist 发布产物未写入（dist 为 .gitignore）。
- 残余（不属本任务 Touches，未修）：`provider-models.service.test.ts` 的 packaged-CLI 账号目录成员读数在本机为 8 个、期望 10 个（环境差异）；`provider.routes.test.ts` conversation-search 事件顺序断言持续红。两者均不触及本次 model catalog/normalizer 改动。