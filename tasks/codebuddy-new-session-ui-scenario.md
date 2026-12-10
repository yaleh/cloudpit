---
id: codebuddy-new-session-ui-scenario
title: codebuddy 新建会话 ui-scenario：provider 选择语义面 + scripts/ui-scenarios 场景（现无
  provider 选择类场景）
status: ready
labels:
  - feature
parent: null
children: []
extra:
  schema: execution
depends_on:
  - codebuddy-provider-m6-model-catalog
---
## Proposal

缺口读数：`ls scripts/ui-scenarios/` 共 9 个场景（`cockpit-knowledge-application` / `cockpit-session-start-settings` / `codex-provider-import` / `codex-provider-settings` / `cost-panel-cache-ratio` / `project-row-session-open` / `quay-session-mentions` / `session-activity-restart` / `session-edit-continuity`），其中只有 `codex-provider-settings` 与 `codex-provider-import` 涉及 provider，且都是 Settings → Agents 的模型库面板，**没有任何「新建会话时选 provider」类场景**。所以 codebuddy 新建会话这条链路目前没有任何场景运行器回归证据，只能靠人工点。

第二个缺口在语义面：`ScenarioReading`（`src/modules/ui-scenario/scenarioSurface.ts` L203-263）的字段是 `route / sidebar / quayPulse / cockpit / settings / codexProviders / agyProfiles / chat / costPanel / activeView / views / focusables / focus / focusLabel / tray / history / zoomStack / lastConfirmed / lastInputPack / inputPackSeamBuilds / timings`，**没有 provider picker / composer 当前 provider / 当前模型**任何一项。没有读数就无法断言「CodeBuddy 分组可见」「默认模型是 hy4std」，场景只能断言「页面能开」，那是空断言。

需要三件事：

(a) 新 opener：`scripts/ui-scenario.mjs` 的 `openers` 表（L1844-1854，现有 9 个键）里注册一个 `new-session`，用产品自己的路径打开新建会话态（`/` 路由下的 `ProviderSelectionEmptyState`），而不是 `page.goto` 一个不存在的地址。未注册的 opener 会被 L1856 直接判 `unsupported opener`。

(b) 新语义面 slice：新增一个 provider-picker 读数，数据源必须是产品自己画出的属性 —— `ModelGroupList.tsx` L151 的 `data-model-group-key` / L152 的 `data-model-group-provider`（分组头），加上选中项的 `aria-selected` / 当前 composer 的 provider 与模型（`[data-slot="prompt-input-textarea"]` 所在表单）。字段至少要有：`providerGroups`（分组 provider 列表）、`providerGroupModels`（每个分组的模型 id 列表）、`selectedProvider`、`selectedModel`。不得用 test-only mirror：读数要来自 DOM 属性，生产代码里不额外埋只在场景里读的全局变量。

(c) 场景文件：`scripts/ui-scenarios/codebuddy-new-session.json`，形状照 `codex-provider-settings.json`（`name` / `description` / `steps[{open|drive|expect|checkpoint}]`），至少含一个 checkpoint，断言分组与默认模型，而不是只断言页面能开。

`ProviderSelectionEmptyState.tsx` 是这条链路的挂载点（L279 `DialogTrigger` 打开模型选择器，L360 `placeholder` 是搜索框），新 opener 与读数都要与它对齐。

<!-- dedup-ref -->
本条与 `codebuddy-provider-m6-model-catalog` 不是同一机制：那条补服务端的运行期模型目录写入，本条补前端场景运行器的语义面与场景覆盖；两条的验收口径（后端 JSON 读数 vs 场景报告）互不替代。本条在 catalog 那条落地前跑必然失败（分组可见但 0 模型），这个先后关系已用 frontmatter 的 `depends_on` 表达，不在正文里再声明。

granularity: separate（`task-granularity-advice.js` 对候选 Touches 返回 `peers: []`、`mentions: []`；`scripts/ui-scenario.mjs` 历史 nLanded=18、medianFileChangedLines=89.5，是稳定的常规改动，不需要合并）。

## AC

- [x] `node scripts/ui-scenario.mjs scripts/ui-scenarios/codebuddy-new-session.json --base-url <vite dev 地址> --auth-token <t> --project claudecodeui --out tmp/<dir>` exit 0；报告里 `steps` 全部 `ok: true`，且 `checkpoint` 步的截图非 null。（实测 6 steps 全 ok，3 个 checkpoint 均产出 PNG）
- [x] 报告里至少一个 checkpoint 的 `expect` 断言 `providerGroups` 含 `"codebuddy"`（不允许只断言「页面能开」或 `route`）。（step 3 与 step 6 均含 `providerGroupsIncludes: "codebuddy"`）
- [x] 报告断言 `providerGroupModels.codebuddy` 含 `hy4std`，且 `selectedModel === "hy4std"` —— 来自目录里的真实行，不是 `FALLBACK_DEFAULT_MODEL` 兜出来的值（断言里同时贴出该分组 `offers.length` 的读数）。（`providerGroupModelIncludes` + `selectedModelIs` + `providerGroupModelCountAtLeast: {provider:"codebuddy",count:1}`；实测 `providerGroupModels.codebuddy=["hy4std"]`）
- [x] 报告断言 `selectedProvider === "codebuddy"`：场景里先切到 CodeBuddy 再读，覆盖 provider 采纳路径，而不是靠上一次会话的残留状态。（step 4 选中 codebuddy/hy4std，step 6 读回 `selectedProvider="codebuddy"`）
- [x] 检查点截图存 `tmp/` 并在任务 Evidence 里贴出（AGENTS.md 的 UI 验证条款）。
- [x] 语义面读数全部来自产品自己画出的 DOM 属性（`data-model-group-provider` 等），`git diff` 里没有 test-only 全局镜像；新增字段在 `scenarioSurface.ts` 的 `ScenarioReading` 类型里，且生产构建下语义面仍只在 `?ui-scenario=1` / `localStorage['ui-scenario']='on'` 时挂载。
- [x] `npm run typecheck` exit 0；`npx oxlint scripts/ui-scenario.mjs src/modules/ui-scenario` exit 0；`node scripts/list-script-tests.mjs` exit 0 且 `node --test scripts/ui-scenario.test.mjs` exit 0。

## DoD

`ui-scenario.mjs` 产出一份真实 JSON 报告，能当作 codebuddy 新建会话的回归证据：报告里同时能看到 provider 分组读数与模型读数，checkpoint 截图能看出 CodeBuddy 分组与 hy4std 被选中；把这个场景接到日常回归里，任何人改坏「新建会话默认 provider/模型」都会红。仅「场景文件存在」或「能跑但只断言 route」不算达成。

## Touches

- tasks/codebuddy-new-session-ui-scenario.md
- scripts/ui-scenario.mjs
- scripts/ui-scenario.test.mjs
- scripts/ui-scenarios/codebuddy-new-session.json (new)
- src/modules/chat/transcript/ProviderSelectionEmptyState.tsx
- src/modules/ui-scenario/scenarioSurface.ts
- src/modules/ui-scenario/chatSurface.ts
- src/modules/ui-scenario/index.ts
- src/modules/ui-scenario/tests/scenarioSurface.test.ts

## Evidence

- 场景 JSON 报告：`tmp/evidence/scenario-run/report.json`（`ok: true`，6 steps 全 `ok: true`，3 checkpoints）
- 检查点截图（均非 null）：
  - step 1 new-session 落点：`tmp/evidence/scenario-run/step-1-open-new-session.png`
  - step 3 picker 分组读数：`tmp/evidence/scenario-run/step-3-expect.png`
  - step 6 选中读数：`tmp/evidence/scenario-run/step-6-expect.png`（可见 CodeBuddy / Tencent 分组、Hy4 / hy4std 打勾）
- 原始读数（step 6）：
  - `providerGroups` = `["claude","codex","cursor","opencode","codebuddy","agy","dsh"]`
  - `providerGroupModels.codebuddy` = `["hy4std"]`（该分组 offers.length = 1）
  - `selectedProvider` = `"codebuddy"`
  - `selectedModel` = `"hy4std"`
- step 3（首次打开、尚未切换）：`providerGroupModels.codebuddy = ["hy4std"]`，`selectedProvider = "claude"`，`selectedModel = "default"` —— 证明 step 6 的 codebuddy 来自场景自己的切换，不是残留。
- 运行环境：本 worktree 自建 `dist-server` 的 isolated instance（`tmp/isolated-instance`，端口 8699，residentRestore off、scope sweep off）＋ 本 worktree 的 vite dev（端口 29571）代理；`--base-url http://127.0.0.1:29571 --project claudecodeui`（AC 命令里省略 `--session`，runner 已允许无 session 的场景）。
- 门读数：`npm run typecheck` exit 0；`npx oxlint scripts/ui-scenario.mjs src/modules/ui-scenario`（及 `ProviderSelectionEmptyState.tsx`）exit 0；`node scripts/list-script-tests.mjs` exit 0；`node --test scripts/ui-scenario.test.mjs` 5/5 pass；`npx vitest run src/modules/ui-scenario/tests/scenarioSurface.test.ts` 4/4 pass。

ADR-007：该轴仍暗,理由:本任务只补前端场景运行器的语义面与场景覆盖，不改变文档/依赖结构，无 L_D/L_G 读数。
