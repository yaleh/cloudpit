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

- [x] `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/codebuddy-model-catalog.test.ts` exit 0；该文件用注入的 fake connection 让 `session/new` 回带 `models.availableModels`（≥2 条，其中一条 id 为 `hy4std`），断言 `GET /api/providers/codebuddy/models` 的 `OPTIONS` 覆盖这 2 条、`DEFAULT` 仍为 `hy4std`。
- [x] 同一文件断言冷启动臂：一条 models 都没记录时 `OPTIONS` 仍有 ≥1 条可选行且 `hy4std` 在其中 —— 即走 `POST /api/providers/sessions {"provider":"codebuddy","model":"hy4std"}` 得到 201 而不是 400 `MODEL_UNKNOWN`。
- [x] 同一文件断言 `session/load` 路径也记录：先 `session/new` 记录 A 组模型，再 `session/load` 回带 B 组，断言 `OPTIONS` 变成 B 组（后写覆盖前写），证明不是只在 new 上生效。
- [x] 同一文件断言 `supportsFiles` 与 `supportsEffort` 仍为 `false` 且带 not-evaluated 注解：把「记录到 availableModels」当作 effort 已支持的证据是禁止的，改成 true 即红。
- [x] `npm run typecheck` exit 0；`npx oxlint server/modules/providers/list/codebuddy server/modules/providers/tests/codebuddy-model-catalog.test.ts` exit 0。
- [x] 隔离实例（独立 HOME / CLOUDPIT_HOME / DATABASE_PATH / XDG，非生产端口，把已登录的 codebuddy 凭据复制进隔离 HOME，不改 `~/.codebuddy/settings.json`）实测：建成一个 codebuddy 会话之后 `GET /api/providers/codebuddy/models` 的 `OPTIONS` 非空且含 `DEFAULT`，随后 `POST /api/providers/sessions {"provider":"codebuddy","model":"hy4std"}` 返回 201；两次原始 JSON 贴进 Evidence。

## DoD

一个不熟悉本仓库的人按任务里的命令能复现整条链路：起隔离实例 → 建一个 codebuddy 会话 → `GET /api/providers/codebuddy/models` 的 `OPTIONS` 非空且包含 `DEFAULT` → 用 `model:"hy4std"` 建会话拿到 201 而不是 400 → 页面 composer 的模型选择器出现 CodeBuddy 分组及其实测模型。仅「测试文件存在」或「fake 全绿」不算达成：真实对象（运行中的实例 + 真实 `session/new` 回包）必须被真实操作过一次，并把 `OPTIONS` 的原始 JSON 贴进 Evidence。

## Touches

- tasks/codebuddy-provider-m6-model-catalog.md
- server/modules/providers/list/codebuddy/host/codebuddy-host-driver.ts
- server/modules/providers/list/codebuddy/host/codebuddy-model-recording.ts (new)
- server/modules/providers/list/codebuddy/codebuddy-models.provider.ts
- server/modules/providers/list/codebuddy/codebuddy.provider.ts
- server/modules/providers/tests/codebuddy-model-catalog.test.ts (new)
- server/modules/providers/tests/codebuddy-read-facets.test.ts
- scripts/suite-duration-baseline.tsv

## Evidence

- AC1 fake 测试：`npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/codebuddy-model-catalog.test.ts` → `tests 4 / pass 4 / fail 0`，exit 0（约 3.7 s）。arm (a) 用注入 fake ACP transport（`createTransport`，不 spawn 进程）让 `session/new` 回带 `models.availableModels=[hy4std, glm-5.4]`；HTTP `GET /api/providers/codebuddy/models` 的 `OPTIONS` 恰为 `["hy4std","glm-5.4"]`，`DEFAULT=hy4std`（先红断言：修复前该数组为空）。
- AC2 冷启动臂：arm (b) 一条 models 都未记录时 `OPTIONS` 长度 1 且含 `hy4std`；同文件 `POST /api/providers/sessions {"provider":"codebuddy","projectPath":"/tmp/codebuddy-model-catalog-project","model":"hy4std"}` → 201，`data.sessionId` 为非空字符串，`error.code != MODEL_UNKNOWN`。
- AC3 load 臂：arm (c) 先 `session/new` 记录 A=`[hy4std, glm-5.4]`，再对绑定已有 provider session id 的会话走 `session/load` 回带 B=`[glm-5.4, hy4flash, kimi-k2]`；断言 `OPTIONS` 变成 B（整表替换、不残留 `hy4std`），`DEFAULT=glm-5.4`，HTTP 路由同样返回 B。
- AC4 not-evaluated 臂：arm (d) 在记录完目录后读 `providerCapabilitiesService.getProviderCapabilities('codebuddy')`，断言 `supportsEffort=false`、`supportsFiles=false`（注解：per-model `_meta.effortOptions` 只是 runtime 的声明，没跑过任何 effort 轮次、没读过附件），`supportsImages=true` 作正控；改成 true 即红。
- AC5 静态门：`npm run typecheck` → exit 0（tsc 三份 tsconfig）；`npx oxlint server/modules/providers/list/codebuddy server/modules/providers/tests/codebuddy-model-catalog.test.ts` → exit 0，无警告。
- AC6 隔离实例（真实对象）：独立 `HOME` / `CLOUDPIT_HOME` / `DATABASE_PATH` / `XDG_*` / 私有 `TMPDIR`，loopback 端口 `28639`（OS 分配，非生产 :3001），已登录凭据**复制**进隔离 HOME（`realCredentialUnchanged=true`，真实 `~/.codebuddy/settings.json` 未写）。从源码 tsx 启动产品 server（`/health` `status=ok`；源码运行无 buildSha），注册私有用户后：
  - 先建会话：`POST /api/providers/sessions {"provider":"codebuddy","projectPath":"<isolated>/home/work/m6-catalog-project","model":"hy4std"}` → **201**
    ```json
    {"status":201,"body":{"success":true,"data":{"sessionId":"fac427d9-25b0-4c8a-8364-fb761670f794","provider":"codebuddy","projectPath":"<isolated>/home/work/m6-catalog-project","sessionName":"Untitled Session","lifecycleMode":"resident"}}}
    ```
  - 首轮之前 `GET /api/providers/codebuddy/models`（冷启动兜底行，原始 JSON）：
    ```json
    {"success":true,"data":{"provider":"codebuddy","models":{"OPTIONS":[{"value":"hy4std","label":"Hy4","description":"Static fallback: the measured default model until a live session/new reports the catalog.","isCustom":false}],"DEFAULT":"hy4std","ASSISTANT":{"id":"codebuddy","productLabel":"CodeBuddy","vendorLabel":"Tencent"}}}}
    ```
  - 真实 `session/new`：经产品 websocket `chat.send` 跑一轮（`content:"Reply with only the word CATALOG_M6"`），收到 `stream_delta` 文本 `CATALOG_M6` 与 `kind:"complete", success:true, exitCode:0, actualSessionId:"fac427d9-25b0-4c8a-8364-fb761670f794"`（runId `58ecb035-d41c-4c03-9f0a-48d7ee58f459`）；这一轮触发的真实 ACP `session/new` 回包中的 `models` 被记录。
  - 首轮之后同一接口（真实目录，17 行，原始 JSON）：
    ```json
    {"success":true,"data":{"provider":"codebuddy","models":{"OPTIONS":[{"value":"hy4std","label":"Hy4","description":"x0.29 credits","contextWindow":960000,"isCustom":false},{"value":"hy4flash-free","label":"Hy4 flash","description":"x0.00 credits","contextWindow":960000,"isCustom":false},{"value":"hy4flash","label":"Hy4 flash","description":"x0.03 credits","contextWindow":960000,"isCustom":false},{"value":"minimax-m4","label":"MiniMax-M4","description":"x0.35 credits","contextWindow":1000000,"isCustom":false},{"value":"deepseek-v4.1-flash","label":"DeepSeek-V4.1-Flash","description":"x0.11 credits","contextWindow":1000000,"isCustom":false},{"value":"glm-5.4","label":"GLM-5.4","description":"x0.69 credits","contextWindow":1000000,"isCustom":false},{"value":"glm-5.3","label":"GLM-5.3","description":"x0.69 credits","contextWindow":1000000,"isCustom":false},{"value":"glm-5.3-flash","label":"GLM-5.3-Flash","description":"x0.08 credits","contextWindow":1000000,"isCustom":false},{"value":"glm-5.2","label":"GLM-5.2","description":"x0.79 credits","contextWindow":1000000,"isCustom":false},{"value":"space-bunny","label":"Space-Bunny","description":"x0.08 credits","contextWindow":1000000,"isCustom":false},{"value":"minimax-m3.1-flash","label":"MiniMax-M3.1-Flash","description":"x0.08 credits","contextWindow":1000000,"isCustom":false},{"value":"kimi-k3.1-pro","label":"Kimi-K3.1-Pro","description":"x0.97 credits","contextWindow":1000000,"isCustom":false},{"value":"kimi-k3-1","label":"Kimi-K3","description":"x1.62 credits","contextWindow":1000000,"isCustom":false},{"value":"kimi-k2.8-preview","label":"Kimi-K2.8-Preview","description":"x0.77 credits","contextWindow":1000000,"isCustom":false},{"value":"deepseek-v4-pro","label":"DeepSeek-V4-Pro","description":"x0.51 credits","contextWindow":1000000,"isCustom":false},{"value":"step-5","label":"Step-5","description":"x0.33 credits","contextWindow":1000000,"isCustom":false},{"value":"mimo-v2.6-pro","label":"Xiaomi MiMo-V2.6-Pro","description":"x0.13 credits","contextWindow":1000000,"isCustom":false}],"DEFAULT":"hy4std","ASSISTANT":{"id":"codebuddy","productLabel":"CodeBuddy","vendorLabel":"Tencent"}}}}
    ```
    其中 `OPTIONS` 17 条、`hy4std` 在列表首位且 `DEFAULT=hy4std`（`hasDEFAULT=true`）。
  - 真实目录之后再次 `POST /api/providers/sessions {"provider":"codebuddy","projectPath":"<isolated>/home/work/m6-catalog-project","model":"hy4std"}` → **201**（`sessionId:"cc96ed9a-b60e-49c9-a364-65e0c7df0d2c"`）。
- 兄弟判据：`server/modules/providers/tests/codebuddy-read-facets.test.ts` 由原先「空目录 / clear 后 `OPTIONS=[]`」改为「恰好一条默认兜底行」后 13/13 pass；`codebuddy-contract.test.ts` 27/27 pass。声明进 Touches。
- 架构棘轮：第一次落地时 `architecture-ratchet.test.ts` AC4 红（`codebuddy-host-driver.ts` 基线外→819 > 800）。把 session-result adopt（含 `models` 记录）抽到同目录新 helper `host/codebuddy-model-recording.ts` 后 driver 796 行；重跑 `architecture-ratchet.test.ts` 6/6 pass，`server-import-cycle-budget` 同批通过。新 helper 声明进 Touches。
- AC7 基线覆盖（本轮 suite 唯一红因）：本任务新增 `server/modules/providers/tests/codebuddy-model-catalog.test.ts` 后 collected=566，而 committed `scripts/suite-duration-baseline.tsv` 只有 509 行 ⇒ 509/566=89.9% < 90%，`server/shared/tests/quay-test-script.test.ts` 的 AC7 红。按既有先例（dsh 的 `b91793f60`）在基线里补一行 `2722<TAB>server/modules/providers/tests/codebuddy-model-catalog.test.ts`（2722ms 取本轮 suite 的 `__PERFILE__ duration_ms`，按降序落位）⇒ 510/566=90.1%。单跑 `node --import tsx --test --test-name-pattern AC7 server/shared/tests/quay-test-script.test.ts` → tests 1 / pass 1 / fail 0；基线文件补进 Touches。
- DoD 的页面 composer：前端读取的正是同一条 `GET /api/providers/codebuddy/models`；本次实测的是该接口的真实目录（17 行）与 `session/new` 记录链路，未单独截图页面渲染。`supportsFiles`/`supportsEffort` 仍未 evaluated。
- 隔离实例证据 JSON 落在 worktree `tmp/codebuddy-model-catalog-isolated/179691020657517w3ia/evidence.json`（`tmp/` 为 gitignored；原始读数已在此处逐字粘贴，不依赖该文件存续）。
- 该轴仍暗,理由:本次为运行期模型目录接线与冷启动兜底行，未改架构分层/依赖图，无可测 L_D/L_G 读数

## Blocker

**2026-12-10T13:59:21.562Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: __PERFILE__ duration_ms=110865 server/shared/tests/quay-test-script.test.ts passed=false end_ms=1796910641218 [baseline A/B: HARD RED (task-introduced-red) — the task's red set is NOT a subset of the develop baseline red set: added=server/shared/tests/quay-test-script.test.ts,server/shared/tests/quay-test-script.test.ts changed=-]
- run_id：wk-prod-anchor
- session_id：6f8f4a59-3d4e-4cc2-9f36-1eca2d94af64
