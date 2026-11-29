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
- 续跑（2026-11-29 本 worker 轮）：上一轮 suite 红落在 `scripts/test.sh` 的**全仓** `npm run typecheck` —— 红点是 develop 既存的 `shared/asr/list/sensevoice-core/index.ts(24,38)/(25,64)` `@falcon/sensevoice/node-production` TS2307（兄弟 `gap-ac332-typecheck-red-sensevoice-core-falcon-import` 在管），**不在本任务 delta**（本任务三个文件无任何 tsc 诊断，delta typecheck 门 ok）。baseline A/B 只按名重跑失败测试文件、不重跑 tsc，故该红总被判 added。为让整仓 typecheck 可绿，本分支以 `git cherry-pick -x cb9cbb8e2` 携带 AC-332 的**真实修复**（惰性 `await import` `@falcon/sensevoice/node-production` + 本地 `.d.ts` 声明 + 适配器测试；与 sibling `gap-isolated-acceptance-environment` 携带的 `8f9482f22` 同一树），非本任务功能逻辑改动，亦非绕过编译（无 `@ts-ignore`、未从 tsconfig exclude）。AC-332 落地后本分支内容与之逐字相同，合并不冲突；三文件已逐一声明进 `## Touches`。另一软化需**更正**：voice-realtime 两个 uplink-vad 测试的红非本任务 delta，但也**未真正修复** —— 共享 `node_modules/webrtcvad` 原生绑定在 20:09 重建后于**进程退出**时 segfault：`node -e "require('webrtcvad')"` 先打印 load-ok，随后 `Segmentation fault (core dumped)`、exit 139（`node -v`=24.21.0 / ABI modules=137，稳定复现 3/3）。该 addon 在测试进程内可用（AC2/AC5/AC6 语料判定全部 ✔），但 teardown 崩溃使两个测试**文件级**判红（所有内部用例 ✔、文件 root 'test failed'），且 `not ok - <file>:` 明细带每轮不同的 `(N.NNNms)` ⇒ baseline A/B 对 voice 必判 changed。此为共享 node_modules 环境缺陷（optionalDependencies 的原生二进制损坏），不在本任务 Touches；须由 native-binding 修复通道重建出可干净退出的 `vad.node`。本 worker 受「不得写主检出根」约束，不在本会话重建。

## AC
- [x] `.quay/routine-findings.jsonl` 中 finding `dup-file-exists-helper`（routine `architecture-analysis`，runId `architecture-analysis-1795780166272`）所描述的问题被复核并处置
- [x] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案 —— **已修掉**：唯一 `pathExists` 在 `server/shared/utils/files.ts`，两处调用点改为共享 import，提交 `510f73ad4`；读数见上「处置记录」。

## DoD
- [x] 上面的判据实跑通过：携带 AC-332 修复后整仓 `npm run typecheck` exit 0（本任务 delta 本身无新增 tsc 诊断；原始树上红点仅为 develop 既有的 2 条 `@falcon/sensevoice/node-production` TS2307，归 sibling `gap-ac332-typecheck-red-sensevoice-core-falcon-import`，已随本分支携带其真修复消除）；`mcp.test.ts` + `session-orphan-prune.test.ts` + `session-synchronizer-coalescing.test.ts` + `opencode-models.test.ts` + `opencode-sessions.test.ts` 共 21 tests / 21 pass / 0 fail；`architecture-ratchet.test.ts` 6/6、`server-import-cycle-budget.test.ts` 20/20 全绿（五个维度均未上升）。
- [x] ⛔ 探针只立案不执行：本任务的复核、修复与复扫均由派发链的 worker 执行；例程只写了 finding 与任务。

## ADR-007 暗轴记录
- L_G archguard: duplicateGroups=31 (server scope, minStatements=3,minTokens=30); fileExistsPathExistsGroups=0; preFixPairGroups=1; sharedPathExistsGroups=0; defaultOptionsDuplicateGroups=0
- L_D 该轴仍暗,理由:本任务只把一份重复的 `access()` 布尔助手收敛成唯一共享实现，不改变文档/代码线比例，也没有可分离的 L_D 读数。

## Touches
- `server/modules/providers/list/opencode/opencode-mcp.provider.ts`
- `server/modules/providers/services/session-synchronizer.service.ts`
- `server/shared/utils/files.ts`
- `tasks/gap-routine-architecture-analysis-dup-file-exists-helper.md`
- `shared/asr/list/sensevoice-core/index.ts`
- `shared/asr/list/sensevoice-core/falcon-sensevoice.d.ts`
- `src/shared/asr/tests/sensevoiceCoreAdapter.test.ts`

## Blocker

**2026-11-29T11:42:06.771Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: not ok - server/modules/voice-realtime/tests/voice-realtime-uplink-vad.test.ts:   AssertionError [ERR_ASSERTION]: Expected values to be strictly equal: [baseline A/B: HARD RED (changed-assertion) — the task's red set is NOT a subset of the develop baseline red set: added=typecheck,typecheck changed=server/modules/voice-realtime/tests/voice-realtime-uplink-vad.test.ts,server/modules/voice-realtime/tests/voice-realtime-uplink-vad-arm-point.test.ts]
- run_id：wk-prod-anchor
- session_id：886c0a15-1703-44e4-a72f-101ae27f3d17
- 本轮（2026-11-29 续跑）处置见上「处置记录」续跑条目。

**2026-11-29 续跑 2 — 仍会 exited-not-landed（环境：webrtcvad 原生绑定 segfault）**

- 本任务 delta（3 文件）已复核通过；携带 AC-332 修复后整仓 `npm run typecheck` exit 0；DoD 五文件 41 tests/41 pass；`sensevoiceCoreAdapter.test.ts` 5/5。
- 剩余 suite 红全部在 develop 既存 red-set：`provider-models.service.test.ts`（打包 CLI 目录漂移，稳定签名，可 exempt）与两个 voice-realtime uplink-vad 文件（webrtcvad addon 退出 segfault，明细带 timing ⇒ A/B changed）。
- 结论：非本任务代码缺陷；阻塞在共享 node_modules 的 `webrtcvad` 二进制，待 native-binding 修复。分支已就绪（代码 + 携带修复 + Touches + 已 merge develop）。