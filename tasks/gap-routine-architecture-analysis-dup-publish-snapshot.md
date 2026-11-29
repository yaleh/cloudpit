---
id: gap-routine-architecture-analysis-dup-publish-snapshot
title: "architecture-analysis: Three byte-identical (archgroup edc88c23, 32
  tokens) `if(disposed)return; snapshot=next; for(listener of
  listeners)listener()` publish helpers."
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
Three byte-identical (archgroup edc88c23, 32 tokens) `if(disposed)return; snapshot=next; for(listener of listeners)listener()` publish helpers.

载体记录（逐字来源）：`.quay/routine-findings.jsonl` · routine `architecture-analysis` · probe `architecture-analysis` · runId `architecture-analysis-1795607312212` · ts `2026-11-25T11:48:32.212Z`。

该 finding 由例程的机械通道产出，本任务由**同一条通道**依赖 `plugin/scripts/routine-file-gate.ts` 的三道闸
（quality / dedup / rate）机械立案 —— ⛔ 不是由人转抄，也不是由探针自行执行。

- 观测符号：`publish`
- 涉及文件：
- `src/modules/cockpit/cards/cockpitCardStartConversation.ts:167`
- `src/modules/settings/tabs/cockpitSessionStartSettingsController.ts:144`
- `src/modules/settings/utils/codexProvidersController.ts:358`
- kind：`duplicate-code`
- verdict：`real-duplication`

## Requested action
Extract a createSnapshotStore<T>() in src/shared and use it for all three.

## Effect Prediction
- metric: concept_recurs_after_merge
- expected: false
- statement: 修复后 `<none>` 不再以同一 subject 复发（同 subject 的后续记录数应为 0）
- recorded_at: 2026-11-25T11:48:32.212Z

## 处置记录

- 复核（develop@9fb61777f）：三处 `publish` 逐字相同 —— `cockpitCardStartConversation.ts:167-171`、`cockpitSessionStartSettingsController.ts:144-148`、`codexProvidersController.ts:358-362`。用与例程同产者 archguard 0.1.45 `detectDuplicates(root=<worktree>, sources=['src'], minStatements=3, minTokens=30, includeTests=false)` 复现：`scannedFiles=775 scannedFunctions=9419 totalGroups=23`，组 `edc88c234f23f38c`（`tokenCount=32 statementCount=5`）的成员恰为上述三处 —— 与 finding 的 archgroup `edc88c23` / 32 tokens 逐字段吻合。
- 处置：**已修掉**。新增 `createSnapshotStore<T>()`（`SnapshotStore<T>` 类型同文）落在既有共享原语宿主 `src/shared/utils.ts`，内部复用同文件的 `createExternalStore`（通知/订阅规则只有一份，不新增第二个 `for (listener of listeners)` 循环），只补 `publish` 的 disposed 短路、`dispose` 清空监听、`activate` 复位与 `isDisposed()`。三个控制器改为 `createSnapshotStore(INITIAL)`，`publish`/`getSnapshot`/`subscribe`/`activate`/`dispose` 全部转调；对外 controller surface 不变（`setContext`/`start`/`load`/`save` 等命令仍由各控制器持有）。
- 复扫（同一检测器、同一参数、worktree 实树）：`scannedFiles=775 scannedFunctions=9408 totalGroups=22`，`edc88c234f23f38c` 不再出现，三个任务文件不再出现在任何重复组（`groupsTouchingTaskFiles=0`、`groupsWithPublishMember=0`），`src/shared/utils.ts` 也未进入任何组；默认口径（minStatements=6 / minTokens=50）无新增命中。
- 语义保持：三处每次 `publish` 都传入新对象字面量，`createExternalStore` 的 `Object.is` 同值短路在当前调用面上不可达；`activate` 后快照仍保留（StrictMode 二次挂载），`dispose` 后旧监听必须重新订阅才会被通知 —— 新增的 4 条单测钉住这两点。
- 提交：`a15b0c4ec`。
- 合入 develop（`001b06a61`）：develop 把两处载体移入新包（`cockpit/cards/` → `cockpit/contract/`、`settings/tabs/` → `settings/hooks/`），git rename 追踪把改动自动落位；合并后 `git diff develop --name-status` 恰为 5 个业务文件。合并后复验：`npm run typecheck` 全绿（develop 新增 `shared/asr/list/sensevoice-core/falcon-sensevoice.d.ts`，消掉既有 TS2307）；`architecture-ratchet` + 两个 import-cycle-budget 35/35 绿；`src/shared/tests` + `src/modules/cockpit` + `src/modules/settings/tests` 103 files / 1042 tests 绿。voice VAD 两文件的本地红是宿主 `VOICE_REALTIME_SETTINGS_PATH` 环境所致；按 `scripts/test.sh:90` 清除 `VOICE_REALTIME_*`/`SENSEVOICE_*` 后两文件全绿。

## AC
- [x] `.quay/routine-findings.jsonl` 中 finding `dup-publish-snapshot`（routine `architecture-analysis`，runId `architecture-analysis-1795607312212`）所描述的问题被复核并处置 —— **已复核并修掉**：archguard 复现组 `edc88c234f23f38c`（32 tokens / 3 members）与 finding 逐字段吻合；`createSnapshotStore<T>()` 落地后同组消失、三文件不再入任何重复组。
- [x] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案 —— **已修掉**：唯一实现 `src/shared/utils.ts` 的 `createSnapshotStore`（复用 `createExternalStore`），三处调用改为共享 import，提交 `a15b0c4ec`；前后读数与测试见上「处置记录」。

## DoD
- [x] 上面的判据实跑通过：`npx vitest run src/shared/tests` → 49 files / 362 tests passed（含新增 4 条 `createSnapshotStore` 用例）；`npx vitest run src/modules/cockpit` → 32 files / 571 tests passed；`npx vitest run src/modules/settings/tests` → 22 files / 108 tests passed；`npm run typecheck` 在合并 develop 后全绿（此前的 2 条既有 `@falcon/sensevoice/node-production` TS2307 已由 develop 的 `falcon-sensevoice.d.ts` 消掉）；`npx oxlint` 五个改动文件 clean；`architecture-ratchet.test.ts` + `server-import-cycle-budget.test.ts` + `frontend-import-cycle-budget.test.ts` 35/35 全绿（五维读数均未上升，src/shared 实体 `sccs=[]`）。
- [x] ⛔ 探针只立案不执行：finding 由例程机械通道立案（`.quay/routine-findings.jsonl`）；本任务的复核、修复与复扫由派发链的 worker 执行，例程未代跑。

## ADR-007 暗轴记录
- L_G archguard: duplicateGroups=22; targetGroupTokens=32→0; targetGroupMembers=3→0; taskFileGroups=0; sharedUtilsGroups=0; scannedFiles=775; scannedFunctions=9408
- L_G frontend-import-cycle-budget: dirCycles=unchanged(pinned); fileSccs=[]; entitySccs=[]; tests=21 pass

## Touches
- `src/modules/cockpit/contract/cockpitCardStartConversation.ts`
- `src/modules/settings/hooks/cockpitSessionStartSettingsController.ts`
- `src/modules/settings/utils/codexProvidersController.ts`
- `src/shared/utils.ts`
- `src/shared/tests/externalStoreAndLru.test.ts`
- `tasks/gap-routine-architecture-analysis-dup-publish-snapshot.md`

## Blocker

**2026-11-29T12:27:31.571Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: __PERFILE__ duration_ms=15658 typecheck passed=false end_ms=1795955027749 [baseline A/B: HARD RED (changed-assertion) — the task's red set is NOT a subset of the develop baseline red set: added=typecheck,typecheck changed=server/modules/voice-realtime/tests/voice-realtime-uplink-vad-arm-point.test.ts]
- run_id：wk-prod-anchor
- session_id：40ad0eb6-3424-46a5-b6f0-767f8c156043
