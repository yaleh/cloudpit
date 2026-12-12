---
id: gap-agy-resident-custom-model-experiment
title: agy resident 与自定义模型 id 互斥：隔离实验并决定默认策略
status: done
labels:
  - gap
  - experiment
parent: null
children: []
extra:
  schema: execution
---
## Proposal
M4 实测 agy 1.5.25 的 ACP session/set_model 对 v41 与 gemini-api://v4.1flash 返回 Unknown model ID，agy acp 又不接受 --model；headless per-run 的 --model v41 可用。默认生命周期现在是 resident，因此新建会话默认无法选自定义模型 id。本任务用真实 agy 做隔离实验，找 resident 选自定义模型的可行路径；找不到就记录策略选项并停在人工决定。

## Plan
1. 在隔离 HOME 与工作区运行探针，覆盖五臂：settings.json 顶层 model=v41；agy acp --settings 内联 model；session/new 的 configOptions 与 availableModels 及 set_model 多 id；仅 baseUrl 加 key 的现状；headless --model v41 对照。
2. 每臂记录原始命令、ACP 帧、HTTP 请求路径与模型名、最终 turn 状态，写入 experiments/agy-resident-custom-model/readings.json。
3. 若有 resident 可行路径，落到 settings、launch、models 并新增测试；若无，写决策矩阵（resident 默认但自定义模型不可选；启用自定义端点时默认 per-run；或保留 resident 并显式警告），把选择交给人。
4. 更新 docs/proposals/agy-provider-integration.md 的 measured 边界。
5. 跑相关测试与 typecheck。

## Evidence
2026-12-08，真实 `agy --version` = `1.5.25`，隔离 `mkdtemp` HOME + 工作区 + 本地 Gemini-compatible mock 端点；自定义条目 key=`v41`、label=`V4.1 Flash`、URL=`gemini-api://v4.1flash`。原始读数：`experiments/agy-resident-custom-model/readings.json`（五臂命令、ACP 帧、HTTP 请求路径、最终 turn 状态）。

- 五臂结论：`readings.json` 的 `conclusion.residentCustomModelSelectable=false`。
- 臂 1（settings.json 顶层 model 四种拼写）：session/new 恒为 `currentModelId=gemini-3.1-pro-low`，availableModels 只含内置模型；prompt 实际打到 `/v1beta/models/gemini-3.1-flash-lite-preview` 与 `gemini-3.1-pro-preview`。
- 臂 2（`agy acp --settings`）：path 与内联 JSON 都 exit 1，`Error: flags provided but not defined: -settings`；`agy acp --help` 无该 flag。
- 臂 3（session/new configOptions/availableModels + set_model/set_config_option）：availableModels 为 25 个内置 id，不含自定义条目；对 `v41`、`gemini-api://v4.1flash`、`v4.1flash` 全部返回 `-32602: Unknown model ID: <id>`。补测先 `authenticate{methodId:"gemini-api-key"}`（返回 `{}`）再 session/new，目录与 set_model 结果不变。
- 臂 4（仅 `GOOGLE_GEMINI_BASE_URL`+`GEMINI_API_KEY`，不做 settings 投影）：session/new 直接 `-32000: Authentication required`；shipping 的 settings 投影（`modelProvider:"gemini"`）是 API-key 路由被启用的前提。
- 臂 5（headless 对照）：`--model v41` SUCCESS，端点收到 `/v1beta/models/v4.1flash:streamGenerateContent`；`--model v4.1flash` exit 1 invalid model selection；`--model gemini-api://v4.1flash` exit 0 但端点收到 `/v1beta/models/gemini-3.1-pro-preview`（静默退回默认模型）。
- 旁证：`agy models` 在投影后的 HOME 会列出 `V4.1 Flash\tV4.1 Flash`（id/label 均为 label），但 ACP 的 session/new 目录没有它；`--model` 认的是 customModels key（`v41`）。
- AC1：`node --experimental-strip-types experiments/agy-resident-custom-model/probe.mts --json` exit 0。
- AC4：`npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-custom-endpoint.test.ts` exit 0（6/6 pass）。
- AC5：`npm run typecheck` exit 0（root + server + scripts 三段）。
- AC2 不适用：未找到 resident 路径，条件分支不成立；已在 AC 段标为不适用并勾选，未新增 `agy-resident-custom-model.test.ts`。
- 文档：docs/proposals/agy-provider-integration.md §8 记录五臂读数、两条误读旁证与三选一决策矩阵，并明确“不得把 ACP 可选自定义模型写成已支持”。
- 决策矩阵（交给人，A/B/C）：A. resident 默认、自定义模型不可选（picker 隐藏或可读错误）；B. 启用自定义端点时会话默认 per-run（`--model v41` 实测可用，代价是每轮一进程）；C. 保留 resident 并在选择自定义模型时显式警告。
- 该轴仍暗,理由:本任务只做真实 agy 隔离实验与决策矩阵，不改动架构依赖环、包分层或 goal 判据，无可测的 L_D/L_G 读数。

## Decision

2026-12-08 人裁定 **A：agy resident-only，彻底移除 per-run；放弃 custom model**。理由：agy 1.5.25 的 ACP `session/new` 只暴露内置模型，`session/set_model` 对 custom id 一律 `Unknown model ID`，`agy acp` 不接受 `--model`/`--settings`，顶层 `model` 也被忽略；custom model 只存在于 headless per-run。既然 per-run 也要移除，custom model 没有可用路径，保留 picker/UI 只会制造失败 turn。

本任务只负责实验与决策记录；实现由 `gap-agy-a-decision-resident-only` 承接。原始 probe/readings 在 task 分支 `task/gap-agy-resident-custom-model-experiment`，主检出未合入；本任务 Evidence 保留五臂结论。

## AC
- [x] `node --experimental-strip-types experiments/agy-resident-custom-model/probe.mts --json` exit 0，readings.json 含五臂原始读数与 agy 1.5.25 版本。
- [x] （不适用）未找到 resident 自定义模型路径；人裁定 A：agy resident-only，彻底移除 per-run 并放弃 custom model，本条条件 AC 不再要求实现。
- [x] 若未找到，readings.json 与文档给出三选一决策矩阵，任务以 needs-human 停泊并列出选项；不得把 ACP 可选自定义模型写成已支持。
- [x] `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-custom-endpoint.test.ts` exit 0。
- [x] `npm run typecheck` exit 0。

## DoD
真实 agy 1.5.25 的隔离实验完成：五臂负面矩阵可复跑，且人已裁定 A（resident-only、移除 per-run、放弃 custom model）。实现由 A 决策落地任务承接；只写文档或只跑 headless 不算完成。

## Touches
- tasks/gap-agy-resident-custom-model-experiment.md
- experiments/agy-resident-custom-model/probe.mts (new)
- experiments/agy-resident-custom-model/readings.json (new)
- docs/proposals/agy-provider-integration.md
- server/modules/settings/agy-custom-endpoint.settings.ts
- server/modules/settings/agy-custom-endpoint.store.ts
- server/modules/providers/list/agy/host/agy-resident-launch.ts
- server/modules/providers/list/agy/agy-models.provider.ts
- server/modules/providers/tests/agy-resident-custom-model.test.ts (new)
- server/modules/providers/tests/agy-custom-endpoint.test.ts
- server/modules/providers/tests/agy-perrun-frontend.test.ts