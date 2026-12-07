---
id: gap-agy-resident-custom-model-experiment
title: agy resident 与自定义模型 id 互斥：隔离实验并决定默认策略
status: ready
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

## AC
- [ ] `node --experimental-strip-types experiments/agy-resident-custom-model/probe.mts --json` exit 0，readings.json 含五臂原始读数与 agy 1.5.25 版本。
- [ ] 若找到 resident 路径，`npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-resident-custom-model.test.ts` exit 0，真实 resident turn 使用 v4.1flash。
- [ ] 若未找到，readings.json 与文档给出三选一决策矩阵，任务以 needs-human 停泊并列出选项；不得把 ACP 可选自定义模型写成已支持。
- [ ] `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-custom-endpoint.test.ts` exit 0。
- [ ] `npm run typecheck` exit 0。

## DoD
真实 agy 1.5.25 的隔离实验完成：要么 resident 会话确实用自定义模型 id 走通一轮，要么有可复跑的负面矩阵并落实一个默认策略（或由人拍板）。只写文档或只跑 headless 不算完成。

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