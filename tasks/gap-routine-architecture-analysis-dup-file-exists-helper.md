---
id: gap-routine-architecture-analysis-dup-file-exists-helper
title: "architecture-analysis: `fileExists` (`opencode-mcp.provider.ts:20`) and
  `pathExists` (`session-synchronizer.service.ts:15`) are the same
  access()-in-try/catch boolean helper (archg"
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
`fileExists` (`opencode-mcp.provider.ts:20`) and `pathExists` (`session-synchronizer.service.ts:15`) are the same access()-in-try/catch boolean helper (archguard: 71 tokens) duplicated across two server modules.

载体记录（逐字来源）：`.quay/routine-findings.jsonl` · routine `architecture-analysis` · probe `architecture-analysis` · runId `architecture-analysis-1795780166272` · ts `2026-11-27T11:49:26.272Z`。

该 finding 由例程的机械通道产出，本任务由**同一条通道**依赖 `plugin/scripts/routine-file-gate.ts` 的三道闸
（quality / dedup / rate）机械立案 —— ⛔ 不是由人转抄，也不是由探针自行执行。

- 观测符号：`fileExists`、`pathExists`
- 涉及文件：
- `server/modules/providers/list/opencode/opencode-mcp.provider.ts:20`
- `server/modules/providers/services/session-synchronizer.service.ts:15`
- kind：`duplication`
- verdict：`real-duplication`

## Requested action
Hoist one `pathExists` into `server/shared` (or an existing fs helper) and import it in both; AC: a single declaration remains and the opencode/session-synchronizer tests pass.

## Effect Prediction
- metric: concept_recurs_after_merge
- expected: false
- statement: 修复后 `<none>` 不再以同一 subject 复发（同 concept_key 的后续记录数应为 0）
- recorded_at: 2026-11-27T11:49:26.272Z

## 处置记录
- 复核：develop@d6ee391de 上两处确是逐字相同的 `access()`-in-try/catch 布尔助手（`opencode-mcp.provider.ts:20` 的 `fileExists`、`session-synchronizer.service.ts:15` 的 `pathExists`，连 catch 都吞掉所有错误）。
- 处置：**已修掉**。唯一实现落在既有 fs helper `server/shared/utils/files.ts`（该文件已是 shared 的会话同步器文件系统助手宿主）并导出 `pathExists`；两个调用方改为 `import { pathExists } from '@/shared/utils.js'`（opencode provider 仍从同一 barrel 取 `readObjectRecord` 等，只多一个名字；session-synchronizer 新增该 shared import）。opencode 侧不再 import `access`，session-synchronizer 删掉整个 `node:fs/promises` import。提交 `510f73ad4`。
- 不复用 `project-clone.service.ts:57` 的 `defaultPathExists`：它只把 `ENOENT` 当「不存在」、其余错误重抛；本 finding 的两处是「任何失败都读作不存在」，语义不同，共享 helper 已在注释里写明这一区别。
- 复扫（archguard 0.1.45 `detectDuplicates(root=<worktree>, sources=['server'], minStatements=3, minTokens=30)`，与 finding 同口径收紧参数）：
  - 修复前（`git show develop:` 取的两份原文复制到 /tmp 临时树）：`groups=1`，唯一命中组 `tokens=31`，成员正是 `opencode-mcp.provider.ts:20` + `session-synchronizer.service.ts:15`。
  - 修复后（worktree 实树）：`scannedFiles=697 scannedFunctions=7941 duplicateGroups=31`，其中触及本任务文件的组 `0`，含 `shared/utils/files.ts` 的组 `0`。
  - 默认口径（`minStatements=6,minTokens=50`）修复后 `duplicateGroups=0`。
- 单一声明：`grep -rn 'const\|function .*\(fileExists\|pathExists\)' server/` 中，异步吞错型只剩 `server/shared/utils/files.ts:152` 一处；`voice-realtime-tts-local.ts:114` 是同步 `existsSync` 变体、`project-clone.service.ts:57` 是 ENOENT-only 变体，均非本 finding 的 subject，不在本任务范围。

## AC
- [x] `.quay/routine-findings.jsonl` 中 finding `dup-file-exists-helper`（routine `architecture-analysis`，runId `architecture-analysis-1795780166272`）所描述的问题被复核并处置
- [x] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案 —— **已修掉**：唯一 `pathExists` 在 `server/shared/utils/files.ts`，两处调用点改为共享 import，提交 `510f73ad4`；读数见上「处置记录」。

## DoD
- [x] 上面的判据实跑通过：`npx tsc --noEmit -p server/tsconfig.json` 仅剩 develop 既有的 2 条 `@falcon/sensevoice/node-production` TS2307（兄弟任务 `gap-ac332-typecheck-red-sensevoice-core-falcon-import` 在管），本次改动无类型错误；`mcp.test.ts` + `session-orphan-prune.test.ts` + `session-synchronizer-coalescing.test.ts` + `opencode-models.test.ts` + `opencode-sessions.test.ts` 共 21 tests / 21 pass / 0 fail；`architecture-ratchet.test.ts` 6/6、`server-import-cycle-budget.test.ts` 20/20 全绿（五个维度均未上升）。
- [x] ⛔ 探针只立案不执行：本任务的复核、修复与复扫均由派发链的 worker 执行；例程只写了 finding 与任务。

## ADR-007 暗轴记录
- L_G archguard: duplicateGroups=31 (server scope, minStatements=3,minTokens=30); fileExistsPathExistsGroups=0; preFixPairGroups=1; sharedPathExistsGroups=0; defaultOptionsDuplicateGroups=0
- L_D 该轴仍暗,理由:本任务只把一份重复的 `access()` 布尔助手收敛成唯一共享实现，不改变文档/代码线比例，也没有可分离的 L_D 读数。

## Touches
- `server/modules/providers/list/opencode/opencode-mcp.provider.ts`
- `server/modules/providers/services/session-synchronizer.service.ts`
- `server/shared/utils/files.ts`
- `tasks/gap-routine-architecture-analysis-dup-file-exists-helper.md`

## Blocker

**2026-11-29T11:42:06.771Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: not ok - server/modules/voice-realtime/tests/voice-realtime-uplink-vad.test.ts:   AssertionError [ERR_ASSERTION]: Expected values to be strictly equal: [baseline A/B: HARD RED (changed-assertion) — the task's red set is NOT a subset of the develop baseline red set: added=typecheck,typecheck changed=server/modules/voice-realtime/tests/voice-realtime-uplink-vad.test.ts,server/modules/voice-realtime/tests/voice-realtime-uplink-vad-arm-point.test.ts]
- run_id：wk-prod-anchor
- session_id：886c0a15-1703-44e4-a72f-101ae27f3d17
