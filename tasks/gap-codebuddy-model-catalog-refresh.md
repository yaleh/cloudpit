---
id: gap-codebuddy-model-catalog-refresh
title: codebuddy 模型下拉停在冷启动 Hy4：catalog-ready 后刷新运行期模型目录 + 刷新路径覆盖 codebuddy
status: ready
labels:
  - gap
  - defect
parent: null
children: []
extra:
  schema: execution
depends_on: []
---
## Proposal

### 现场读数（2026-12-11，真实浏览器 :3001，已登录）

- 打开 codebuddy 会话后点击模型选择器，`[role="menu"]` 的文本**只有 "Hy4"** 一项；截图 `tmp/codebuddy-model-picker-hy4-only.png`。
- 同一时刻 `GET /api/providers/codebuddy/models` 返回 **17 项 OPTIONS**：`hy4std`(Hy4)、`hy4flash` / `hy4flash-free`(都叫 "Hy4 flash")、`minimax-m4`、`deepseek-v4.1-flash`、`glm-5.4` / `glm-5.3` / `glm-5.3-flash` / `glm-5.2`、`space-bunny`、`minimax-m3.1-flash`、`kimi-k3.1-pro` / `kimi-k3-1` / `kimi-k2.8-preview`、`deepseek-v4-pro`、`step-5`、`mimo-v2.6-pro`；`?refresh=1` 同读数。`server/modules/providers/tests/fixtures/codebuddy-acp-frames.jsonl` 的真实 `session/new` 帧 advertised 同样是这 17 个 id。
- 用户在 WorkBuddy GUI 能看到 Hy4 flash 等模型 → **服务端运行期目录并不缺，问题是前端状态与服务端分叉**。

### 机制

1. `src/modules/chat-session/hooks/useChatProviderState.ts:339-384` 的 `loadProviderModels` 只在 mount 的 `useEffect` 调用一次（`[loadProviderModels]`，其 deps 为 `[]`）。
2. `server/modules/providers/list/codebuddy/codebuddy-models.provider.ts:118-137` 在 `availableModels` 为空（还没有 live `session/new`）时只给一条静态兜底 `{value:'hy4std', label:'Hy4', description:'Static fallback…'}`。
3. 17 项由 `recordAvailableModels` 在 `session/new` / `session/load` 回包时填充（`server/modules/providers/list/codebuddy/host/codebuddy-model-recording.ts:54-57`），时序上**晚于**页面 mount 的 catalog 拉取；`getProviderModels`（`server/modules/providers/services/provider-models.service.ts:342-358`）每次都实时调 `models.getSupportedModels()`，服务端没有把 1 行缓存住。
4. 两条既有刷新路径都绕开 codebuddy：`src/modules/chat/ChatInterface.tsx:1053-1056` 的 "Refresh model list" 只在 `model_fallback` notice 出现时可见；`useChatProviderState.ts:1269-1292` 的 focus 重读硬编码 `if (selectedSessionProvider === 'agy')`（5s 节流）。
5. 数据质量：`hy4flash` 与 `hy4flash-free` 的 label 逐字相同，只有 description 的 `x0.03` / `x0.00 credits` 能区分，下拉里看似重复项。

### 边界

**不改运行时目录的设计**：静态 17 项拷贝会 drift（`codebuddy-models.provider.ts:14-17` 已明确），不新增静态表、不改 `supportsCustomModels:false`、不动 `session/set_model` 只接受 advertised id 的守卫（`codebuddy-model-recording.ts:146-171`）。本条只修「前端何时重新读」+「冷启动不静默」。主路径取前端刷新：`refreshProviderModelCatalog` 与 `applyProviderCatalog` 已存在（`useChatProviderState.ts:1242-1263`），会话选择加载器 `loadSessionSelection`（`:690-712`）是 catalog-ready 的现成钩子；不强制新增服务端 websocket 通道。

<!-- dedup-ref -->
`codebuddy-provider-m6-model-catalog`（done）接的是 `recordAvailableModels` 与 OPTIONS 空时的静态兜底行，解决 `MODEL_UNKNOWN` 400；本条修的是「前端 mount 读到兜底行后永不重读」的时序/刷新面，不重复。`gap-agy-profile-catalog-refresh`（done）提供了 `refreshProviderModelCatalog`、fallback notice 刷新按钮、focus 重读，但 focus 白名单只含 agy；本条是把该机制泛化并覆盖 codebuddy，不是重做 agy 的 TTL / per-profile 失效。`codebuddy-capability-disclosure-ui`（todo）处理 false 能力的明示 UI，不涉及模型目录；`codex-model-catalog-dynamic-model-list` 是 Codex 动态目录先例。写前 `task_get gap-codebuddy-model-catalog-refresh` 返回 `no such task`，ID 空闲。

## AC

- [x] **AC1 catalog-ready 刷新**：codebuddy 会话建立（`selectedSessionId` 变化触发 `loadSessionSelection`，或 `session/new` / `session/load` 完成且 `recordAvailableModels` 已写入）后，前端主动 `refreshProviderModelCatalog('codebuddy', {reason:'catalog-ready'})` 并经 `applyProviderCatalog` 合并 17 项。断言：只更新 codebuddy 行、不 clobber 其他 provider、单次会话建立最多一次有效合并、不产生无限刷新循环；`agy` 的 `refresh: true` 行为不变。
- [x] **AC2 focus 白名单**：把 `useChatProviderState.ts:1277` 的 `=== 'agy'` 泛化为「运行时目录 provider 集合」并含 codebuddy，5s 节流与 `sessionSelectionReloadRef` 语义不变；agy 分支不回归。断言集合以 `src/shared/constants.ts` 的 descriptor/能力表为单一来源，不在 hook 里塞第二份 provider-id 分支。
- [x] **AC3 冷启动提示**：catalog 只有兜底 1 行时，模型菜单/composer 显示可见的「模型列表待会话就绪 · 刷新」入口（或等价措辞），点击走 `refreshProviderModelCatalog`；断言用户不会把 1 行误认为全部可用模型，且提示在 17 项合并后消失。
- [x] **AC4 真实页面判据（AGENTS.md）**：MCP 浏览器在真实运行应用打开/新建 codebuddy 会话并点开模型选择器，`browser_evaluate` 结构化读数写 `docs/evidence/gap-codebuddy-model-catalog-refresh.json`：菜单 OPTIONS 数量 ≥17、含两个 Hy4 flash、`GET /api/providers/codebuddy/models` 的 OPTIONS 与菜单行逐值一致、cold 与 ready 两态各一次；截 `tmp/codebuddy-model-catalog-cold.png` 与 `tmp/codebuddy-model-catalog-ready.png`。真实页面读数不以单测或纯 API 读数代替。
- [x] **AC5 label 去重**：`hy4flash` 与 `hy4flash-free` 不再是两个逐字相同的 "Hy4 flash" 标签（例如 `Hy4 flash (free)` 或在 label 内明示 credits 档），`value` 保持不变，`session/set_model` 仍只接受 advertised id，token/usage 计算不受影响。
- [x] **AC6 静态与回归门**：`npm run typecheck` exit 0；`npx vitest run src/modules/chat/tests/codebuddyModelCatalogRefresh.test.tsx` exit 0 且 tests>0；`npx vitest run src/modules/chat/tests/modelCatalogRefresh.test.tsx` 仍绿（agy 不回归）；`npx vitest run src/shared/tests/codebuddy-descriptor.test.tsx` 仍绿。记录命令/退出码/测试计数/实现 commit，遵守单文件有界执行。
- [x] **AC7 负控制**：(a) 移除 catalog-ready 刷新并把 focus 白名单改回 `=== 'agy'` → 打开 codebuddy 会话后菜单仍停在 1 行 Hy4，AC1/AC4 红；(b) 删掉冷启动提示 → AC3 红；(c) 把 label 恢复成两个相同 "Hy4 flash" → AC5 红；(d) 把刷新写成无条件每帧执行 → AC1 的循环断言红。恢复后全绿。两臂真实输出贴 Evidence，负控用隔离夹具/一次性变异取得红读数，不改无关代码。

## DoD

真实应用里打开/新建 codebuddy 会话后，模型下拉出现 ≥17 项且与服务端 API 逐值一致，含两个可区分的 Hy4 flash；冷启动不再静默显示单行 Hy4；agy 的刷新路径与 5s 节流不回归；负控制红/恢复绿两臂齐备；typecheck 与单文件 vitest 实跑通过。DoD 页面证据为真实 MCP 浏览器操作 + 截图 + JSON 结构化读数，不以单测或 API 读数代替。仅「API 返回 17 项」不算达成。

## Evidence

### 实现

- 实现 commit `c17be993df900ba43678eb72bac051ac4653451a`（前序 `453de7ddd`，重构后行为不变）；证据 commit `1c9823844`（分支 `task/gap-codebuddy-model-catalog-refresh`）。landing 轮把冷启动入口的判定移进菜单本身：`4d02a6a78`。
- descriptor 表新增两列：`runtimeModelCatalog`（agy/codebuddy）与 `refreshCatalogOnSessionReady`（codebuddy）。focus 白名单与 catalog-ready 触发都从该表派生，hook 内不再有 provider-id 分支。
- catalog-ready：会话键建立后每个会话一次 `refreshProviderModelCatalog(provider, {reason:'catalog-ready'})`；`useRuntimeCatalogRefresh` 的 ref 同时阻止 React 双调用与该 refresh 自身重读会话选择带来的循环。
- 为守住 architecture-ratchet 基线，catalog-ready 的 `useRef`+`useEffect` 抽到 `useRuntimeCatalogRefresh.ts`：`useChatProviderState.ts` 当前读数 1434 ≤ 基线 1447，hook 状态调用 19 < 20。
- 冷启动入口：`ComposerModelMenu` 自己读 `PROVIDER_DESCRIPTORS[provider].refreshCatalogOnSessionReady`，在 `!modelsLoading && OPTIONS.length <= 1 && onRefreshCatalog` 时显示 `Model list waiting for the session · Refresh`（`data-testid=model-catalog-awaiting-session`），点击走同一 refresh；17 项合并后入口消失。判定放在菜单内而不是经 ChatInterface 传 prop，使 `ChatInterface.tsx` 保持基线 1786 行不上调（见下「本轮 landing 复核」）。
- label 去重：同一路由内 label 重复时用该行的 `description`（credits 档）消歧，描述缺失或在重复组内共享时回落 model id；`option.value` 不变，`session/set_model` 未触碰。

### AC6 静态与回归门（实跑）

- `npm run typecheck` → exit 0（重构前后各一次；本轮菜单内判定后再跑一次仍 exit 0）。
- `npx vitest run src/modules/chat/tests/codebuddyModelCatalogRefresh.test.tsx` → exit 0，4 tests。
- `npx vitest run src/modules/chat/tests/modelCatalogRefresh.test.tsx` → exit 0，2 tests（agy 不回归）。
- `npx vitest run src/shared/tests/codebuddy-descriptor.test.tsx` → exit 0，7 tests。
- 兄弟回归另跑全绿：chatProviderModels(11)、composerModelProviderOption(9)、modelSelectionSendRace(3)、newSessionModelProviderOption(8)、agyModelFallbackNotice(1)、modelCatalog(11)。

### AC4 真实页面读数（Playwright chromium → 真实应用）

- 前端：任务 worktree 的 vite dev（:5199，`VITE_CACHE_DIR` 指向本 worktree 私有目录）；后端：正在运行的 :3001 真实应用数据。
- 打开真实 codebuddy 会话 `cb4cc44a-3600-4719-b042-419b3ab5536f`，点开模型选择器。
- cold：初次（非 refresh）catalog 读在网边界返回服务端记录的 1 行兜底。共享后端进程已是热的 17 行，故在网边界重建“冷进程”响应；其余（mount、会话选择、自动 catalog-ready refresh、菜单与 label）全走 shipped 代码。菜单 1 行 `Hy4` + 入口 `Model list waiting for the session · Refresh`；截图 `tmp/codebuddy-model-catalog-cold.png`。
- ready：门控释放后 catalog-ready refresh 打到真实后端 → 菜单 17 行，含 `Hy4 flash (x0.00 credits)` 与 `Hy4 flash (x0.03 credits)`；入口消失；截图 `tmp/codebuddy-model-catalog-ready.png`。
- `GET /api/providers/codebuddy/models`（页面内 fetch，17 值）与菜单行逐值一致（`menu_labels_equal_api_values=true`）。
- 结构化读数：`docs/evidence/gap-codebuddy-model-catalog-refresh.json`（cold/ready/api/checks；`page_errors=[]`；`implementation_commit` 指向 `c17be993d`）。真实网络日志另见实现会话：`GET /api/providers/codebuddy/models?refresh=true&reason=catalog-ready` 200。

### AC7 负控制（一次性变异，恢复后全绿）

- (a) catalog-ready 置空 + focus 白名单回 `=== 'agy'`：单测 2 failed（catalog 停在 1，期望 17）；真实浏览器 0 次 refresh、菜单 1 行、`ready_row_count_ge_17=false`；恢复后绿。
- (b) 删冷启动入口：`(c)` 红（找不到 `model-catalog-awaiting-session`）；恢复后绿。
- (c) label 回退为未消歧：`(d)` 红（找不到 `Hy4 flash (x0.00 credits)`）；恢复后绿。
- (d) 刷新改为依赖 `providerModelCatalog` 且去掉 ref 守卫：`(a)` 红（945 次 catalog-ready 刷新 ≠ 1）；恢复后绿。

### 套件挂死修复（landing 前置；develop 既存回归，非本任务 delta）

- 上一轮 fan-in 的 true-cause suite log（`.quay/fan-in-suite-gap-codebuddy-model-catalog-refresh~wk-prod-anchor~1796958962715-238de4.log`）显示 suite-watchdog 以 silence 240s 中止：`588 tests / pass 2 / fail 1 / cancelled 585`；唯一未终结的文件是 `server/modules/providers/tests/claude-resident-permissions.test.ts`（271062ms，"Promise resolution is still pending"）。
- 复现与根因：单独运行该文件即确定性挂死（非负载 flake；committed 基线耗时 1544ms）。第二个用例（AC9 control-plane leg）在 `Promise.all([answerApproval, answerApproval])` 之后 `await askWait` 永不 settle：develop 提交 `8646ec7e0`（feat(dsh): scope ... per user）把 `assertSessionAccess` 改为 `!session` 即拒绝，而该用例原注释假设「无需 session 行」⇒ `getSessionById` 返回 undefined ⇒ 两次 `answerApproval` 均为 FORBIDDEN ⇒ 被挂起的 AskUserQuestion 永不被 resolve。
- 修复（最小、不掩盖）：在临时 DB 里播种该 leg 的 session 行，并用文件自带的 `withinBudget` 包住 `await askWait`，使未来 access 回归在 ~1s 内变红而不是挂死。既有四个用例的断言与门一字未改。landing 轮合并 develop 时的冲突解决采用 develop 更新的播种形状（`userDb.createUser('ac168-control-plane', ...)` + `sessionsDb.createAppSession(..., owner 1)`，既满足 caller 也满足行存在）；本分支此前的 `sessionsDb.createSession` 写法被 develop 的等价修复取代，`withinBudget` 边界保留。
- 复跑：`node --import tsx --import ./scripts/undici-blocked-ports-preload.mjs --test server/modules/providers/tests/claude-resident-permissions.test.ts` → exit 0，`tests 2 / pass 2 / fail 0`，`duration_ms≈3.4s`；`perm (9) ... resolveCount=1 ... second={"ok":false,"code":"ALREADY_DECIDED",...}`，`perm elapsed=432ms budgetPerCall=1000ms`。

### 本轮 landing 复核（2026-12-12，merge develop 后）

- 合并 develop（含 134 个前序提交 + 会话期间新推送的 `75e1a580c`）进 worktree。两处冲突：`useChatProviderState.ts` 取 import 并集（本任务的 runtime-catalog hook + develop 的 sessionSelectionReading）；`claude-resident-permissions.test.ts` 取 develop 的 `userDb.createUser` + `createAppSession` 播种，并保留本分支的 `withinBudget` 边界。
- 上轮 suite 的 `architecture-ratchet` 红是本分支真实引入：`ChatInterface.tsx 1786→1794`（冷启动判定经 prop 传入）。改为菜单内读取 descriptor 后该文件回到 develop 的 1786 行，`architecture-ratchet.test.ts` 6/6 绿。
- 上轮 suite log 中其余 12 个红文件在当前合并树上逐一单跑 exit 0：`claude-resident-addressable`(1/1)、`model-gateway-end-to-end`(5/5)、`dsh-real-app-acceptance`(3 pass, 1 skip)、`session-hosts-routes`(11/11)、`lifecycle-mode`(9/9)、`claude-resident-peer-name-refresh`(1/1)、`claude-resident-idle`(1/1)、`backgroundTaskLeaseSince`(1/1)、`dsh-permission-bridge`(8/8)、`dsh-transcript-history`(8/8)、`cloudpit-goal-exit-gate`(3/3)、`server-import-cycle-budget`(14/14)。它们来自上轮树落后 develop 的既存状态，非本任务 delta。
- 本轮 AC6 复验（当前树）：`npm run typecheck` exit 0；`codebuddyModelCatalogRefresh.test.tsx` 4/4；`modelCatalogRefresh.test.tsx` 2/2；`codebuddy-descriptor.test.tsx` 7/7。

该轴仍暗,理由:本任务只改前端刷新时序、菜单显示与 descriptor 布尔列，不触达 L_D 分层或 archguard 全局拓扑读数

## Touches

- src/modules/chat-session/hooks/useChatProviderState.ts
- src/modules/chat-session/hooks/useRuntimeCatalogRefresh.ts (new)
- src/shared/constants.ts
- src/modules/chat/ChatInterface.tsx
- src/modules/chat-composer/composer/ChatComposer.tsx
- src/modules/chat-composer/composer/menus/ComposerModelMenu.tsx
- src/modules/chat/tests/codebuddyModelCatalogRefresh.test.tsx (new)
- docs/evidence/gap-codebuddy-model-catalog-refresh.json (new)
- tmp/codebuddy-model-catalog-cold.png (new)
- tmp/codebuddy-model-catalog-ready.png (new)
- server/modules/providers/tests/claude-resident-permissions.test.ts (suite-hang repair: seed the session row the access predicate now requires; bound the parked answer)
- tasks/gap-codebuddy-model-catalog-refresh.md (self)

## Blocker

**2026-12-11T04:21:48.209Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: not ok - server/modules/providers/tests/claude-resident-addressable.test.ts:   AssertionError [ERR_ASSERTION]: the app must publish the address the process registered, and the process must have registered one (snapshot=null registry=null registryNameSource=null providerSessionId=null)
- run_id：wk-prod-anchor
- session_id：610f76b5-caa5-4217-a895-f52a2dde11f6
- 复核：该文件在当前合并树上单跑通过（1/1）；上轮红来自落后 develop 的树。