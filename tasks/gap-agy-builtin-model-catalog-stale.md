---
id: gap-agy-builtin-model-catalog-stale
title: agy 静态模型兜底表过期：AGY_PREDEFINED_MODELS 列的
  gemini-4-hydrogen-{high,xhigh,medium,low} 在 agy 1.5.28 上不存在，兜底路径会把必然被 -32602
  拒绝的 id 交给 session/set_model
status: ready
labels:
  - gap
  - defect
parent: null
children: []
extra:
  schema: execution
---
## Proposal

`AGY_PREDEFINED_MODELS`（`server/modules/providers/list/agy/host/agy-builtin-models.ts:21`）自称是「measured from `agy models` on agy 1.5.25」的目录，但它列的四个 id —— `gemini-4-hydrogen-high` / `-xhigh` / `-medium` / `-low` —— 在 agy 1.5.28 上已经不存在：

- `agy models`（1.5.28，本机，2026-12-10）里 Gemini builtin 只剩两行：`gemini-4-hydrogen`（`Gemini 4 Hydrogen (Medium)`）与 `gemini-4-neon`（`Gemini 4 Neon (High)`），其余 19 行是 `v4.1flash*` / `v4pro*` / `gpt-*` / `glm-*` / `qwen*`。原始输出见 `docs/evidence/agy-models-catalog/agy-models-1.5.28.txt`；同机 `session/new` 回带的 `models.availableModels` 与该输出**逐行同序、同集合**（21 行，见 `docs/evidence/agy-token-usage/10-acp-set-model-rejects-builtin.jsonl`）。
- `session/set_model` 对 `gemini-4-hydrogen-high`（id=3）与 `gemini-4-hydrogen-low`（id=4）回 `-32602 Unknown model ID`；对 `gemini-4-neon`（id=5）与 `v4.1flash-tc`（id=7）回 `{}`。同一个日志文件，同一条连接，所以这是实测而非推断。

为什么这仍是真缺陷（常量只在兜底时生效，但兜底本身就是坏路径）：该表只在 `listModels()` 抛错 / 超时 / 回空时生效（`agy-models.provider.ts:400-416` 的 `discover()`），平时不参与；一旦生效有两条路会把必然被拒的 id 交出去：

1. **目录兜底**：`getSupportedModels()` 直接返回它（`agy-models.provider.ts:411/415`），picker 里出现四个选不中的模型，选中后建会话即撞 `Unknown model ID`。
2. **逐轮解析**：`agyDefaultBuiltinModel()`（`agy-resident-launch.ts:62-66`，未注入 adapter 目录时 `agy-host-driver.provider.ts:223` 用的就是它）拿它把 custom/legacy id 归一到 `DEFAULT`，而 `DEFAULT` 现在是 `gemini-4-hydrogen-high`；`agy-host-driver.provider.ts:615` 把它当 `builtinFallback` 交给 `agy-turn-model-resolution.ts`，official 路由下会直接 `session/set_model` 这个值。也就是说「修复路径」制造了它本来要避免的那个 `-32602`。

同一组过期 id 还有一个前端触点：`src/modules/chat-session/hooks/providerFallbacks.ts:38` 的 `FALLBACK_DEFAULT_MODEL.agy = 'gemini-4-hydrogen-high'`。它只在目录请求失败或首帧未到时生效，生效时会把一个 CLI 不接受的 id 带进建会话请求，再由 `agy-model-repair` 兜回来。这是同一个机制（一组过期 id）的两个触点，必须一起改，否则只修一半仍有一个入口吐旧 id。

修法（不改架构）：把常量收敛成「当前 CLI 的 Gemini builtin 行」，`DEFAULT` 取其中被实机接受的那一个。实施时必须重跑 `agy models` 并做一次 `set_model` 核对，因为这张表随账号 tier 变化，不能照抄本条里的读数；若当次输出又变了，以当次读数为准，并把新读数写回 `docs/evidence/agy-models-catalog/`。

已知但不在本条修：`usage_update.size` 的窗口是每模型的（`gemini-*` = 1,048,576，`v4.1flash`/`v4pro`/`gpt-6-sol` = 200,000），见 `docs/proposals/agy-token-usage-surface-2026-12.md` §8.3；那是另一条机制。

<!-- dedup-ref -->
与 `gap-agy-profile-catalog-refresh`（done）、`gap-codex-model-catalog-drift`（done）不是同一机制：那两条处理「运行期目录漂移后的刷新 / 对齐」，本条处理「CLI 缺失时唯一可用的静态兜底表本身过期」，验收是静态表与实测读数逐 id 一致 + 兜底路径交出的 id 被实机接受。

granularity: separate（`task-granularity-advice.js` 对候选 Touches 返回 `peers: []`；`mentions` 只有 `codebuddy-provider-m6-model-catalog` 在散文里提到 `providerFallbacks.ts`，未声明 Touches）。

## AC

- [x] `agy models` 当次重跑的输出落盘到 `docs/evidence/agy-models-catalog/`，且 `AGY_PREDEFINED_MODELS.OPTIONS` 的每个 id 在该输出里出现且仅出现一次（逐 id `grep -c` 读数贴进 Evidence）。—— 当次捕获 21 行；`grep -c '^gemini-4-hydrogen<TAB>'` = 1，`grep -c '^gemini-4-neon<TAB>'` = 1。
- [x] 该输出与常量里都不存在 `gemini-4-hydrogen-high` / `-xhigh` / `-medium` / `-low`：`grep -n 'gemini-4-hydrogen-' server/modules/providers/list/agy/host/agy-builtin-models.ts` 无输出，`grep -c 'gemini-4-hydrogen-' docs/evidence/agy-models-catalog/<当次捕获>` 为 0。—— 两条 grep 读数均为 0/无输出，且 `agy-builtin-models.test.ts` 固化为断言。
- [x] 新增 `server/modules/providers/tests/agy-builtin-models.test.ts`：读取 `docs/evidence/agy-models-catalog/` 里的捕获文件，断言常量的 `OPTIONS` 等于该文件中 Gemini builtin 行（逐 id、逐 label），`DEFAULT` 等于其中被 `set_model` 接受的那个；捕获文件缺失时测试**失败**而不是 skip。—— 5 个用例全绿；缺失 `existsSync` 断言在文件首例。
- [x] 实机核对：ACP probe 对常量里的**每一个** id 各发一次 `session/set_model`，全部回 `{}`；对旧的四个 id 至少各发一次并记录 `-32602`。探针日志入 `docs/evidence/agy-models-catalog/` 并在 Evidence 贴出 id → 结果表。—— `probe-set-model.mjs` → `set-model-probe.jsonl`；两个新 id 均 `{}`，四个旧 id 均 `-32602 Unknown Model ID`。
- [x] 兜底路径不再交出被拒 id：fake transport 只公布当前 id 时，`agyDefaultBuiltinModel('v41')`（无注入目录）的结果被 live session 的 `set_model` 接受；`agy-resident-acp.test.ts` 落一条断言覆盖「custom id → 兜底 id → `set_model` 成功」，而不是只断言常量字面量。—— 用例 (g)：`agyDefaultBuiltinModel('v41')` = `gemini-4-hydrogen`，fake gateway session 的 `session/set_model` 回 `{}`；同连接对四个旧 id 断言 `-32602`。
- [x] `src/modules/chat-session/hooks/providerFallbacks.ts` 的 `FALLBACK_DEFAULT_MODEL.agy` 与常量 `DEFAULT` 相同，并在注释里指向该常量（把两处合成单一来源是另一个改动，不在本条）。—— `agy-builtin-models.test.ts` 读源文件逐字校验。
- [x] `bash scripts/with-memory-cap.sh npx tsx --tsconfig server/tsconfig.json --import ./scripts/undici-blocked-ports-preload.mjs --test --test-concurrency=2 server/modules/providers/tests/agy-*.test.ts` exit 0；`npx vitest run src/modules/chat src/modules/settings` 相关用例 exit 0；`npm run typecheck` exit 0。—— 166/166、1765 passed | 1 skipped、typecheck exit 0。
- [x] 若某个测试文件是**故意**模拟旧版 CLI（而不是当成本机当前目录），在该文件里用一行注释写明「legacy CLI shape，不随 `agy models` 更新」，并在 Evidence 里列出这些文件；不允许留下无注释的旧 id 当「当前目录」用。—— 无「旧版 CLI 形状」文件：四个 tier id 是 official OAuth route 的当次目录（`agy models` 不带 gateway env 实测 4 行）。唯一模拟旧目录的 fixture 是 `fake-agy.mjs` 的 gateway 3 行 stub，已更新为当次 21 行捕获并在文件内注明两条 route；仍携带旧 id 的 official-route 文件在 Evidence 列出。

## DoD

在 CLI 缺失的真实路径上跑一次：把 `PATH` 指向不含 `agy` 的目录（或让 `listModels()` 超时），让 resident driver 处理一个 custom/legacy 模型 id，日志里 `session/set_model` 发出的是当前 CLI 接受的 id，真实 `agy acp` 回 `{}` 而不是 `-32602`；同一次运行里 `GET /providers/agy/models` 列出的是 `agy models` 当次输出里的 id。仅「常量改了字面量」或「单测绿」不算达成——必须有一次真实 CLI 的 `set_model` 回 `{}` 的记录。

## Touches

- tasks/gap-agy-builtin-model-catalog-stale.md
- server/modules/providers/list/agy/host/agy-builtin-models.ts
- server/modules/providers/list/agy/host/agy-resident-launch.ts
- src/modules/chat-session/hooks/providerFallbacks.ts
- server/modules/providers/tests/agy-builtin-models.test.ts (new)
- server/modules/providers/tests/agy-resident-acp.test.ts
- server/modules/providers/tests/fixtures/fake-agy.mjs
- docs/evidence/agy-models-catalog/agy-models-1.5.28.txt
- docs/evidence/agy-models-catalog/probe-set-model.mjs (new)
- docs/evidence/agy-models-catalog/set-model-probe.jsonl (new)
- scripts/suite-duration-baseline.tsv

## Evidence

### 当次 `agy models` 捕获（gateway route，agy 1.5.28，2026-12-10）

- 命令：`AGY_ACP_ENABLE_GATEWAY_AUTH=1 AGY_LLM_GATEWAY_URL=http://127.0.0.1:26510 AGY_LLM_GATEWAY_WIRE_PROTOCOL=openai agy models`（key 经 `AGY_LLM_GATEWAY_API_KEY` 传入，不落盘）
- 文件：`docs/evidence/agy-models-catalog/agy-models-1.5.28.txt`（21 行模型 + 头部注释）
- 逐 id `grep -c`：`gemini-4-hydrogen` = 1；`gemini-4-neon` = 1；`gemini-4-hydrogen-` = 0
- `grep -n 'gemini-4-hydrogen-' server/modules/providers/list/agy/host/agy-builtin-models.ts` = 无输出

### 实机 `session/set_model` 探针（同一 gateway 会话）

- 探针：`docs/evidence/agy-models-catalog/probe-set-model.mjs`；日志：`docs/evidence/agy-models-catalog/set-model-probe.jsonl`
- 真实 `agy acp` 1.5.28，`session/new` 公布 21 id，`currentModelId=qwen3.8-omni-flash`

| modelId | 结果 |
| --- | --- |
| gemini-4-hydrogen | `{}` |
| gemini-4-neon | `{}` |
| gemini-4-hydrogen-high | `-32602 Unknown Model ID` |
| gemini-4-hydrogen-xhigh | `-32602 Unknown Model ID` |
| gemini-4-hydrogen-medium | `-32602 Unknown Model ID` |
| gemini-4-hydrogen-low | `-32602 Unknown Model ID` |

### 兜底路径

- `agyDefaultBuiltinModel('v41')` → `gemini-4-hydrogen`（= `AGY_PREDEFINED_MODELS.DEFAULT`），fake gateway live session 的 `session/set_model` 回 `{}`（`agy-resident-acp.test.ts` 用例 (g)）。
- `src/modules/chat-session/hooks/providerFallbacks.ts` 的 `FALLBACK_DEFAULT_MODEL.agy = 'gemini-4-hydrogen'`，注释指向该常量；`agy-builtin-models.test.ts` 逐字校验。
- 目录兜底：`AgyProviderModels` 的 `listModels` 失败时 `getSupportedModels()` 返回常量；`agy-builtin-models.test.ts` 把常量与当次捕获逐 id/label 对齐（`GET /providers/agy/models` 即 `AgyProvider.models.getSupportedModels()` 的薄封装，本工作树未重启共享 server，读数由 provider 类与套件给出）。

### 套件读数

- `bash scripts/with-memory-cap.sh npx tsx --tsconfig server/tsconfig.json --import ./scripts/undici-blocked-ports-preload.mjs --test --test-concurrency=2 server/modules/providers/tests/agy-*.test.ts`：tests 166 / pass 166 / fail 0
- `npx vitest run src/modules/chat src/modules/settings`：Test Files 215 passed / Tests 1765 passed | 1 skipped
- `npm run typecheck`：exit 0
- 全量 suite 的 `server/shared/tests/quay-test-script.test.ts` AC7（duration baseline 覆盖率 ≥90%）在上一轮红：新增测试文件未进基线，`510/567 = 89.95%`。已按该文件头部记载的「APPENDED AFTER ROUND 1924」先例追加 `218	server/modules/providers/tests/agy-builtin-models.test.ts`（读数取自该轮 suite 的 `__PERFILE__ duration_ms=218`），覆盖率回到 `511/567 = 90.12%`；单跑 AC7 绿。基线只是 dispatch 顺序提示，未知文件不会被跳过。

### 旧 id 的 route 归属（AC8）

本机 `agy models` 在不带 gateway env 时（official OAuth route）仍返回四个 tier id（`gemini-4-hydrogen-{high,xhigh,medium,low}`）；它们不是「旧版 CLI 形状」，而是另一条 route 的当前目录。因此没有测试文件在模拟旧版 CLI。仍携带这四个 id 的文件是 official-route fixture：`agy-read-facets.test.ts`、`agy-resident-only.test.ts`、`agy-profile-model-catalog.test.ts`、`agy-profile-session-rebind.test.ts`、`agy-profile-load-fail-closed.test.ts`、`agy-model-repair.test.ts`、`agy-gateway-auth-contract.test.ts`、`agy-profile-launch-restore.test.ts`、`agy-turn-model-advertisement.test.ts`、`agy-custom-endpoint.test.ts`、`agy-contract.test.ts`、`agy-resident-acp.test.ts`（official-route 用例）以及 `fake-agy.mjs` 的 official `MODELS`。唯一曾经模拟旧目录的 fixture 是 `fake-agy.mjs` 的 gateway 3 行 stub（1.5.26 形状），已更新为当次 21 行捕获，并在文件内注明 official / gateway 两条 route。

### 验证记录

该轴仍暗,理由:本任务只把静态兜底表收敛到实测目录，未改动模块依赖图，无 L_D/L_G 变化读数。

## Blocker

**2026-12-10T14:59:34.156Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: __PERFILE__ duration_ms=112892 server/shared/tests/quay-test-script.test.ts passed=false end_ms=1796914266861 [baseline A/B: HARD RED (task-introduced-red) — the task's red set is NOT a subset of the develop baseline red set: added=server/shared/tests/quay-test-script.test.ts,server/shared/tests/quay-test-script.test.ts changed=-]
- run_id：wk-prod-anchor
- session_id：0da7f278-f052-4f0b-a39b-1c79189eef3a
- 已定位（续做轮）：红的是该文件的 AC7（duration baseline 覆盖率），根因是新增测试文件没有基线行，`510/567 = 89.95% < 90%`；已按文件头先例补行，AC7 单跑绿。
