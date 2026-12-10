---
id: agy-command-provider-attribution
title: agy/codebuddy/dsh 的 /cost 与 /models 被归因成 Claude：补 provider 白名单、label 与
  accounting note，未知 id 不再回落 Claude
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

现场读数（2026-12-10，本机 :3001，agy 会话 `ae4891a4-8063-45f3-b960-4bdbf82798c5`）：

- `/cost` 面板显示 `PROVIDER Claude`、`MODEL v4.1flash`、Anthropic 的 cache accounting，且没有任何 token 数字；截图 `tmp/agy-review/agy-session-cost-panel-provider-claude.png`。
- `/models` 打开的是 Claude 目录：`ACTIVE MODEL · CLAUDE`、`Search Claude models...`、Fable/Opus/Sonnet 清单；截图 `tmp/agy-review/agy-session-models-command-claude-catalog.png`。
- 同一会话的 session 行 provider 是 `agy`，model 是 `v4.1flash`，所以这不是“未支持”，而是到达命令层时 provider id 被改写成了 `claude`。

机制：`server/modules/commands/commands.routes.ts:45` 的 `MODEL_PROVIDERS = ["claude", "cursor", "codex", "opencode"]` 没有 `agy`（也没有 `codebuddy`、`dsh`）；`readModelProvider()` 对未知值直接回落 `"claude"`（`:54-61`）。它同时污染 `/models`（`:127`）、`/cost`（`:330`）与 `cost-view` 的 accounting note。proposal 已给出修法：`docs/proposals/agy-token-usage-surface-2026-12.md` §5 P0-1。

本任务只修“归因”，不实现历史 token 数值（那是 `agy-historical-token-usage`）；数值仍然缺失时，provider 标签也必须是对的。

<!-- dedup-ref -->
- 与 `agy-historical-token-usage` 不同：那条让 `/token-usage` 交出真实数值；本条让 `/cost` 与 `/models` 不再把 agy 标成 Claude。
- 与 `codebuddy-provider-m4-frontend-capabilities` 不同：M4 落 codebuddy 的 descriptor/label；本条修命令层的 provider 白名单与回落策略，覆盖 agy/codebuddy/dsh。
- 与 `gap-agy-live-token-budget-frame` 不同：那条只做实时 chip 通道；本条是命令归因。

## AC

- [x] `MODEL_PROVIDERS` 至少包含 `agy`、`codebuddy`、`dsh`（或直接从 `src/shared/constants.ts:390` 的 `PROVIDER_ORDER` 派生）；`readModelProvider('agy') === 'agy'`、`readModelProvider('codebuddy') === 'codebuddy'`、`readModelProvider('dsh') === 'dsh'`。
- [x] `readModelProvider('not-a-provider')` 不再返回 `'claude'`：它返回规范化后的未知 id（或抛 `UNSUPPORTED_PROVIDER`），让调用方的 `getProviderModels` 明确失败；测试断言不会静默归因给 Claude。
- [x] `MODEL_PROVIDER_LABELS` 补齐 `agy: 'Antigravity'`、`codebuddy: 'CodeBuddy'`、`dsh` 的显示名；`/models` 的 `providerLabel` 对 agy 不再是 `Claude`。
- [x] 命令测试：agy 会话的 `/cost` 返回 `data.provider === 'agy'`、`providerLabel === 'Antigravity'`，accounting note 不等于 `COST_ACCOUNTING_NOTES.claude`；`/models` 不返回 Claude 的 `claude-opus-5`/`sonnet` 一类 id，而是调用 agy catalog（允许 catalog 暂时为空/不可用，但不得换成 Claude 的）。
- [x] codebuddy 与 dsh 各一例：`/cost` 的 provider/label 正确；未知 provider 一例：不得回落为 `claude`。
- [x] `npm run typecheck` exit 0；`npx tsx --tsconfig server/tsconfig.json --test server/modules/commands/tests/commands.test.ts` exit 0；相关 provider routes / cost-view 测试全绿；`architecture-ratchet` 与 `server-import-cycle-budget` 全绿。
- [x] 负控制：把 `agy` 从 `MODEL_PROVIDERS` 移除，AC1/AC4 必须红；恢复后全绿。

## DoD

真实 app：打开 agy 会话执行 `/cost`，PROVIDER 必须显示 `Antigravity`，accounting note 不再是 Anthropic 那段；执行 `/models`，搜索框与模型清单必须是 agy 的（或明确显示 catalog 暂不可用），不得出现 Claude 模型。再打开一个 codebuddy 会话执行 `/cost`，PROVIDER 显示 `CodeBuddy`。把 `/cost` 与 `/models` 的原始 JSON、两张页面截图贴进 Evidence。只改单测、页面仍显示 Claude 不算达成。

## Evidence

实现（commit 1977c24b1）：

- `command.routes.ts`：`MODEL_PROVIDERS` 补齐为 `PROVIDER_ORDER` 的 7 个 id；`readModelProvider` 对未知 id 抛 `UNSUPPORTED_PROVIDER`（不再回落 `claude`），空/非字符串仍保留历史默认；`/cost` 新增 `data.providerLabel`。
- `MODEL_PROVIDER_LABELS` 补 `codebuddy/codebuddy…agy/dsh`；`cost-view.ts` 增 agy accounting note；`providerDisplay.ts` 补 `dsh: 'DeepSeek'`。
- `commands.test.ts`：新增 agy `/cost`、agy `/models`（agy catalog 与 Claude catalog 区分）、codebuddy+dsh `/cost`、未知 provider 拒绝，以及把旧的“未知回落 claude”测试改为“拒绝”。

测试读数：

- `npx tsx --tsconfig server/tsconfig.json --test server/modules/commands/tests/commands.test.ts` → `tests 20 / pass 20 / fail 0`
- `npx tsx … --test server/modules/providers/tests/provider.routes.test.ts` → `tests 9 / pass 9 / fail 0`
- `npx tsx … --test server/shared/tests/architecture-ratchet.test.ts server/shared/tests/server-import-cycle-budget.test.ts` → `tests 20 / pass 20 / fail 0`
- `npm run typecheck` → exit 0
- 负控制：临时从 `MODEL_PROVIDERS` 删除 `agy` → `pass 18 / fail 2`，红的恰是 `cost command attributes an agy session to Antigravity, not Claude` 与 `models command lists the agy catalog, never Claude models`；`git checkout` 恢复后 → `pass 20 / fail 0`。

真实 app（隔离实例 :3158 构建自本 worktree，vite dev :5199 代理；桌面 1280x900）：

agy 会话 `a490e753-9386-49e6-910e-91c9bfcedff2` 的 `/cost` 原始 JSON：

```
{"type":"builtin","action":"cost","data":{"cost":{"accountingNote":"The Antigravity transcript reports input_tokens and cache_read_tokens separately. This reader folds cache reads into input, so the input shown here is the whole prompt, not just its uncached remainder; the cache row is a breakdown of input, never additional tokens."},"provider":"agy","providerLabel":"Antigravity","model":"gemini-4-hydrogen"},"command":"/cost"}
```

同一会话的 `/models`：`provider=agy`、`providerLabel=Antigravity`、20 个 agy 模型 id（`gemini-4-hydrogen-high` … `v4pro`、`gpt-6-sol`、`glm-5.3`），无 `claude-opus-5`/`sonnet`。

codebuddy 会话 `cb4cc44a-3600-4719-b042-419b3ab5536f` `/cost`：`provider=codebuddy`、`providerLabel=CodeBuddy`、`model=hy4std`。dsh 会话 `9e17d3e3-77e9-4405-bca1-2fd6f0eb7a97` `/cost`：`provider=dsh`、`providerLabel=DeepSeek`、`model=deepseek-v4-flash`。未知 provider：HTTP 500 `{"error":"Command execution failed","message":"Unsupported provider \"not-a-provider\".","command":"/cost"}`。

页面截图与 DOM 读数（worktree `tmp/ui-agy-cost/`，git-ignored）：

- `agy-cost-panel.png`：`PROVIDER Antigravity`、`MODEL gemini-4-hydrogen`、`CACHE ACCOUNTING` 为 agy 那段（无 `Anthropic` / `cache_read_input_tokens`）。
- `agy-models-panel.png`：`ACTIVE MODEL · ANTIGRAVITY`、`Search Antigravity models...`、Gemini/Qwen/GLM/v4/gpt 清单，无 Claude 模型。
- `codebuddy-cost-panel.png`：`PROVIDER CodeBuddy`、`MODEL hy4std`。
- `ui-reading.json` / `codebuddy-reading.json`：同一读数的机器记录。

ADR-007 dark-axis record:

该轴仍暗,理由:本任务只改命令层 provider 白名单/标签/accounting note 与测试，无新增目录、无模块 SCC/关系变化，archguard 结构轴不在本任务可评估范围。

## Touches

- tasks/agy-command-provider-attribution.md (self)
- server/modules/commands/commands.routes.ts
- server/modules/providers/services/sessions/cost-view.ts
- server/modules/commands/tests/commands.test.ts
- server/modules/providers/tests/provider.routes.test.ts
- src/shared/utils/providerDisplay.ts
- src/shared/constants.ts
- scripts/suite-duration-baseline.tsv
