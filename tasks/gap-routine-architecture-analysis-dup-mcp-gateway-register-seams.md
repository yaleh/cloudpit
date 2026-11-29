---
id: gap-routine-architecture-analysis-dup-mcp-gateway-register-seams
title: "architecture-analysis: archguard duplicate group b9ff4758 (17 lines / 77
  tokens / 4 statements): the writeTools and residentTools `register` seam
  arrows are byte-identical, includi"
status: ready
labels:
  - gap
  - routine-filed
  - architecture-analysis
parent: null
children: []
extra: {}
---
## Finding
archguard duplicate group b9ff4758 (17 lines / 77 tokens / 4 statements): the writeTools and residentTools `register` seam arrows are byte-identical, including the repeated null-principal guard and the audited(...) argument list.

载体记录（逐字来源）：`.quay/routine-findings.jsonl` · routine `architecture-analysis` · probe `architecture-analysis` · runId `architecture-analysis-1795866607403` · ts `2026-11-28T11:50:07.403Z`。

该 finding 由例程的机械通道产出，本任务由**同一条通道**依赖 `plugin/scripts/routine-file-gate.ts` 的三道闸
（quality / dedup / rate）机械立案 —— ⛔ 不是由人转抄，也不是由探针自行执行。

- 观测符号：`register`
- 涉及文件：
- `server/modules/mcp-gateway/mcp-gateway.transport.ts:257`
- `server/modules/mcp-gateway/mcp-gateway.transport.ts:281`
- kind：`duplication`
- verdict：`confirmed`

## Requested action
Extract one makeRegister(seam) factory that closes over principal and audited, then bind it for both writeTools and residentTools; AC: group b9ff4758 no longer appears at minStatements=4/minTokens=20 and mcp-gateway transport tests stay green.

## Effect Prediction
- metric: concept_recurs_after_merge
- expected: false
- statement: 修复后 `<none>` 不再以同一 subject 复发（同 concept_key 的后续记录数应为 0）
- recorded_at: 2026-11-28T11:50:07.403Z

## Verification
- 改动（commit `566964e6f`）：`mcp-gateway.transport.ts` 新增本地工厂 `makePrincipalRegister(): McpWriteToolSeam`，闭包持有 `principal` 与 `audited`；writeTools（AC-249）与 residentTools（AC-271）改绑同一 seam。两种 registration 形状本就逐字段相同（`McpResidentToolSeam` 即 `McpSessionCancelQueuedSeam`，注释写明「deliberately the same shape as McpWriteToolRegistration」），故 null-principal 守卫与 `audited(...)` 实参列表只写一次；`McpResidentToolSeam` import 随之删除。
- duplication 读数（archguard `detectDuplicates`，scope `server`，minStatements=4 / minTokens=20 / includeTests=false / trackedOnly=false）：
  - before（develop @ 8e0ab6289）：group `b9ff4758d518bef1` 存在，77 tokens / 4 statements / 17 lines，成员 `server/modules/mcp-gateway/mcp-gateway.transport.ts:257-273` 与 `:281-297`；totalGroups=18，scannedFunctions=7942。
  - after（本 worktree）：transport 相关 group 0 个（`transportGroups: []`），totalGroups=17，scannedFiles=697 / scannedFunctions=7941。
- 测试（`tsx --test`，server tsconfig）：
  - `server/modules/mcp-gateway/tests/mcp-transport.test.ts`：5 tests / 5 pass / 0 fail。
  - `server/modules/mcp-gateway/tests/mcp-cancel-queued.test.ts`：resident 表与 seam 授权/拒绝路径全绿。
  - `server/modules/mcp-gateway/tests/mcp-error-envelope.test.ts` + `mcp-invalid-argument.test.ts`（经 `createMcpServer` 走 write/resident seam）：11 tests / 11 pass。
  - `npx tsc --noEmit -p server/tsconfig.json`：仅剩既存红 `shared/asr/list/sensevoice-core/index.ts` 的 `@falcon/sensevoice/node-production` 解析失败（与本改动无关）。
  - `npx oxlint server/modules/mcp-gateway/mcp-gateway.transport.ts`：0 findings。
- ADR-007 暗轴：该轴仍暗,理由:本 finding 属 duplication 轴（group b9ff4758），判据是 archguard detectDuplicates at minStatements=4/minTokens=20，不是 L_D/L_G；两轴未测量，不伪造读数。

## AC
- [x] `.quay/routine-findings.jsonl` 中 finding `dup-mcp-gateway-register-seams`（routine `architecture-analysis`，runId `architecture-analysis-1795866607403`）所描述的问题被复核并处置
- [x] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [x] 上面的判据实跑通过
- [x] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## Touches
- `server/modules/mcp-gateway/mcp-gateway.transport.ts`
- `tasks/gap-routine-architecture-analysis-dup-mcp-gateway-register-seams.md`

## Blocker

**2026-11-29T12:36:28.382Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: __PERFILE__ duration_ms=15410 typecheck passed=false end_ms=1795955547285 [baseline A/B: HARD RED (changed-assertion) — the task's red set is NOT a subset of the develop baseline red set: added=typecheck,typecheck changed=server/modules/voice-realtime/tests/voice-realtime-uplink-vad-arm-point.test.ts]
- run_id：wk-prod-anchor
- session_id：e55935a4-47b9-42d2-b13d-1bd962450164

### 复验（2026-11-29 续做轮）

上一轮的两条 HARD RED 均非本 delta 的逻辑缺陷，已逐条定位并复跑：

- **typecheck（added）**：develop 已含兄弟任务 `gap-ac332-typecheck-red-sensevoice-core-falcon-import` 的懒加载修复（`1a36b6b68 fix(asr): load @falcon/sensevoice node-production lazily`，新增 `shared/asr/list/sensevoice-core/falcon-sensevoice.d.ts`）；本分支上一轮 merge develop 早于该提交。本分支 `merge develop` 后 `npm run typecheck` **exit 0**（frontend/server/scripts 三条 tsc 全绿）。
- **`voice-realtime-uplink-vad-arm-point.test.ts`（changed）**：上一轮为共享 `node_modules/webrtcvad` 原生插件的**进程退出段错误**（TAP 子用例全 ✔、但文件级 `test failed`/exit≠0），非断言失败。共享 `node_modules/webrtcvad/build/Release/vad.node` 重建后，按 `scripts/test.sh` 的 `unset VOICE_REALTIME_* / SENSEVOICE_*` 环境复跑：arm-point **28/28 pass**、`voice-realtime-uplink-vad.test.ts` **10/10 pass**。（宿主 shell 里的 `VOICE_REALTIME_SETTINGS_PATH` 会把 `silenceMs` 变成 1500，flaky 假红；suite 本身会清空该组变量。）
- **`provider-models.service.test.ts`**：develop 主检出复跑同红（打包 CLI catalog 8 项 vs 源码 `CODEX_PREDEFINED_MODELS` 10 项，缺 `gpt-6.2-*`）——属基线红，与本 delta 无关。
- **mcp-gateway 复跑**（merge develop 后）：`mcp-transport` + `mcp-cancel-queued` + `mcp-error-envelope` + `mcp-invalid-argument` ⇒ **22 tests / 22 pass / 0 fail**。
- **anti-drift**：`anti-drift-touches-check.js --task … --worktree … --merge-target develop` ⇒ `OK`（1 actual file，全部落在 `## Touches`）。
