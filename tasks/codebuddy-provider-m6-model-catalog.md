---
id: codebuddy-provider-m6-model-catalog
title: codebuddy provider M6：运行期模型目录接线（session/new·load →
  recordAvailableModels）+ OPTIONS 空时静态兜底行
status: ready
labels:
  - feature
parent: null
children: []
extra:
  schema: execution
depends_on:
  - codebuddy-provider-m5-real-app-acceptance
---
## Proposal

真实读数（本机 :3001，2026-12-10）：`GET /api/providers/codebuddy/models` 返回 `{"DEFAULT":"hy4std","OPTIONS":[]}`；`POST /api/providers/sessions {"provider":"codebuddy","model":"hy4std"}` 返回 `400 {"code":"MODEL_UNKNOWN","message":"Unknown codebuddy model \"hy4std\". Supported models: .","details":{"supported":[]}}`；同一请求去掉 `model` 字段则 `201`、`lifecycleMode:"resident"`。也就是说真实 app 里只有「不带模型」那条路径能建 codebuddy 会话，而前端首帧默认就带 `hy4std`（`src/modules/chat-session/hooks/providerFallbacks.ts` 的 `FALLBACK_DEFAULT_MODEL.codebuddy`），必然撞 400。

机制：运行期模型目录从未被写入。`CodebuddyProviderModels.recordAvailableModels()`（`server/modules/providers/list/codebuddy/codebuddy-models.provider.ts` L70）是唯一填充 `availableModels` 的入口，但生产代码零调用者（只有定义处与一个测试）；`CodebuddyHostDriverOptions`（`server/modules/providers/list/codebuddy/host/codebuddy-host-driver.ts` L69-96）没有 models 钩子；`codebuddy.provider.ts` L126 自己 `new CodebuddyProviderModels()`，驱动拿不到这个实例。于是 `session/new` 回带的 `models.availableModels` 在 `adoptSessionResult()`（同文件 L722）被直接丢弃。

修复分两半，缺一不可：

(a) 注入 + 记录：给 `CodebuddyHostDriverOptions` 加一个 `recordAvailableModels?: (models: unknown) => void` 钩子，在 `codebuddy.provider.ts` 构造 `CodebuddyHostDriver` 时接上 `this.models.recordAvailableModels`（照 dsh 的 `recordConfigOptions: (configOptions) => this.models.recordConfigOptions(configOptions)` 写法，`server/modules/providers/list/dsh/provider.ts` L190），并在 `adoptSessionResult()` 里对 `session/new` 与 `session/load` 两条回包都调用它。

(b) 静态兜底行：`assertSelectableModel`（`server/modules/providers/services/provider-models.service.ts` L390-402）只认 `catalog.OPTIONS`，`DEFAULT` 不豁免，所以只要 OPTIONS 为空，`hy4std` 永远 400。照 dsh 的做法，在 OPTIONS 为空时给至少一条可选行（默认模型那条），让冷启动也能选中默认模型；真实目录记录到之后由真实行取代。兜底行放在 `CodebuddyProviderModels.getSupportedModels()` 内，不改服务层的通用判定。

<!-- dedup-ref -->
本条与 m5 收尾时如实保留的缺口同源（`tasks/codebuddy-provider-m5-real-app-acceptance.md` 的 Evidence 最后一条写明 `session/new` 的 `models.availableModels` 未被记录、composer 无模型列表），不是新机制重复立案，而是把那条缺口补上。

granularity: separate（`task-granularity-advice.js` 对候选 Touches 返回 `peers: []`、`mentions: []`，与 ui-scenario 那条任务的启动路径无交集，验收口径也不同）。

## AC

- [ ] `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/codebuddy-model-catalog.test.ts` exit 0；该文件用注入的 fake connection 让 `session/new` 回带 `models.availableModels`（≥2 条，其中一条 id 为 `hy4std`），断言 `GET /api/providers/codebuddy/models` 的 `OPTIONS` 覆盖这 2 条、`DEFAULT` 仍为 `hy4std`。
- [ ] 同一文件断言冷启动臂：一条 models 都没记录时 `OPTIONS` 仍有 ≥1 条可选行且 `hy4std` 在其中 —— 即走 `POST /api/providers/sessions {"provider":"codebuddy","model":"hy4std"}` 得到 201 而不是 400 `MODEL_UNKNOWN`。
- [ ] 同一文件断言 `session/load` 路径也记录：先 `session/new` 记录 A 组模型，再 `session/load` 回带 B 组，断言 `OPTIONS` 变成 B 组（后写覆盖前写），证明不是只在 new 上生效。
- [ ] 同一文件断言 `supportsFiles` 与 `supportsEffort` 仍为 `false` 且带 not-evaluated 注解：把「记录到 availableModels」当作 effort 已支持的证据是禁止的，改成 true 即红。
- [ ] `npm run typecheck` exit 0；`npx oxlint server/modules/providers/list/codebuddy server/modules/providers/tests/codebuddy-model-catalog.test.ts` exit 0。
- [ ] 隔离实例（独立 HOME / CLOUDPIT_HOME / DATABASE_PATH / XDG，非生产端口，把已登录的 codebuddy 凭据复制进隔离 HOME，不改 `~/.codebuddy/settings.json`）实测：建成一个 codebuddy 会话之后 `GET /api/providers/codebuddy/models` 的 `OPTIONS` 非空且含 `DEFAULT`，随后 `POST /api/providers/sessions {"provider":"codebuddy","model":"hy4std"}` 返回 201；两次原始 JSON 贴进 Evidence（待外部）

## DoD

一个不熟悉本仓库的人按任务里的命令能复现整条链路：起隔离实例 → 建一个 codebuddy 会话 → `GET /api/providers/codebuddy/models` 的 `OPTIONS` 非空且包含 `DEFAULT` → 用 `model:"hy4std"` 建会话拿到 201 而不是 400 → 页面 composer 的模型选择器出现 CodeBuddy 分组及其实测模型。仅「测试文件存在」或「fake 全绿」不算达成：真实对象（运行中的实例 + 真实 `session/new` 回包）必须被真实操作过一次，并把 `OPTIONS` 的原始 JSON 贴进 Evidence。

## Touches

- tasks/codebuddy-provider-m6-model-catalog.md
- server/modules/providers/list/codebuddy/host/codebuddy-host-driver.ts
- server/modules/providers/list/codebuddy/codebuddy-models.provider.ts
- server/modules/providers/list/codebuddy/codebuddy.provider.ts
- server/modules/providers/tests/codebuddy-model-catalog.test.ts (new)

## Evidence

落地时逐条回填 AC 的原始读数（`OPTIONS` 的 JSON、`POST /api/providers/sessions` 的状态码与响应体、测试 exit code）。空着即表示尚未实测。
