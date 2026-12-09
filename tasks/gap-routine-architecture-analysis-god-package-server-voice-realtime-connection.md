---
id: gap-routine-architecture-analysis-god-package-server-voice-realtime-connection
title: "architecture-analysis: server scope bcc56acf (fresh):
  modules/voice-realtime/connection is 16 direct files / 43 entities / 9,747 LOC
  (fieldCount 270), entity-relation fanIn 5 / fan"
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
server scope bcc56acf (fresh): modules/voice-realtime/connection is 16 direct files / 43 entities / 9,747 LOC (fieldCount 270), entity-relation fanIn 5 / fanOut 175; connection lifecycle, frame routing, narrator queue, trunk-step handlers and settings composition are one flat package, and all 15 files already form one file-level SCC (open needs-human task file-scc-server-voice-realtime-connection-15).

载体记录（逐字来源）：`.quay/routine-findings.jsonl` · routine `architecture-analysis` · probe `architecture-analysis` · runId `architecture-analysis-1796817371148` · ts `2026-12-09T11:56:11.148Z`。

该 finding 由例程的机械通道产出，本任务由**同一条通道**依赖 `plugin/scripts/routine-file-gate.ts` 的三道闸
（quality / dedup / rate）机械立案 —— ⛔ 不是由人转抄，也不是由探针自行执行。

- 观测符号：`VoiceRealtimeConnection`、`handleVoiceRealtimeConnection`、`installConnectionTransport`、`buildVoiceRealtimeNarratorWiring`、`createDefaultVoiceRealtimeTrunkSteps`、`composeVoiceRealtimeInstructions`
- 涉及文件：
- `server/modules/voice-realtime/connection/voice-realtime-ws-proxy.service.ts:1`
- `server/modules/voice-realtime/connection/voice-realtime-connection-transport.ts:1`
- `server/modules/voice-realtime/connection/voice-realtime-connection-frames.ts:1`
- `server/modules/voice-realtime/connection/voice-realtime-connection-turn.ts:1`
- `server/modules/voice-realtime/connection/voice-realtime-narrator.ts:1`
- `server/modules/voice-realtime/connection/voice-realtime-trunk-step-handlers.ts:1`
- `server/modules/voice-realtime/connection/voice-realtime-settings.ts:1`
- kind：`god-package`
- verdict：`confirmed`

## Requested action
extract narrator + narrator-queue into connection/narration/ and trunk-steps + trunk-step-handlers into connection/trunk/ (leaf contracts first, per the open file-SCC task); AC: each leaf <=19 files / <=49 entities, the file-level SCC count for the package drops from 1 to 0, voice-realtime connection tests green.

## Effect Prediction
- metric: concept_recurs_after_merge
- expected: false
- statement: 修复后 `<none>` 不再以同一 subject 复发（同 concept_key 的后续记录数应为 0）
- recorded_at: 2026-12-09T11:56:11.148Z

## AC
- [x] `.quay/routine-findings.jsonl` 中 finding `god-package-server-voice-realtime-connection`（routine `architecture-analysis`，runId `architecture-analysis-1796817371148`）所描述的问题被复核并处置
- [x] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [x] 上面的判据实跑通过
- [x] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## Touches
- `server/modules/voice-realtime/connection/contracts/voice-realtime-interrupt.ts`
- `server/modules/voice-realtime/connection/contracts/voice-realtime-narration-contract.ts`
- `server/modules/voice-realtime/connection/contracts/voice-realtime-wire-frames.ts`
- `server/modules/voice-realtime/connection/narration/voice-realtime-narrator-queue.ts`
- `server/modules/voice-realtime/connection/narration/voice-realtime-narrator.ts`
- `server/modules/voice-realtime/connection/trunk/voice-realtime-trunk-step-handlers.ts`
- `server/modules/voice-realtime/connection/trunk/voice-realtime-trunk-steps.ts`
- `server/modules/voice-realtime/connection/voice-realtime-connection-frames.ts`
- `server/modules/voice-realtime/connection/voice-realtime-contract.ts`
- `server/modules/voice-realtime/connection/voice-realtime-instructions.ts`
- `server/modules/voice-realtime/connection/voice-realtime-settings.ts`
- `server/modules/voice-realtime/connection/voice-realtime-ws-proxy.service.ts`
- `server/modules/voice-realtime/index.ts`
- `server/modules/voice-realtime/tests/voice-realtime-uplink-vad-seam.test.ts`
- `server/modules/voice-realtime/voice-realtime-narrator.ts`
- `server/modules/voice-realtime/voice-realtime-trunk-step-handlers.ts`
- `server/modules/voice-realtime/voice-realtime-trunk-steps.ts`
- `server/shared/tests/cloudpit-goal-exit-gate.baseline.json`
- `server/shared/tests/cloudpit-goal-exit-gate.test.ts`
- `server/shared/tests/server-import-cycle-budget.baseline.json`
- `server/shared/tests/server-import-cycle-budget.test.ts`
- `tasks/gap-routine-architecture-analysis-god-package-server-voice-realtime-connection.md`

## Evidence

### 复核（before，同一仪器）
- archguard fresh analyze（clean develop worktree，`analyze -s server`，query `--package-stats`）：`modules/voice-realtime/connection` = **16 files / 43 entities / fieldCount 270** —— finding 的 16 / 43 / 270 逐字成立。
- 包内 `scanFileImportGraph(collectServerSources(server/).filter(startsWith('modules/voice-realtime/connection/')))`：`files=16 intraPackageEdges=44 nonTrivialSccs=1`，唯一 SCC 恰为 15 个文件（narrator/narrator-queue/trunk-steps/trunk-step-handlers 均在其中）。

### 处置（修掉 god-package 本体）
- `narrator.ts` + `narrator-queue.ts` → `connection/narration/`；`trunk-steps.ts` + `trunk-step-handlers.ts` → `connection/trunk/`。
- 子包不得 import 父包 `connection/`（父包 import 子包，反向边会闭合 AC-394 目录 SCC），因此把两侧共同命名的类型声明先下沉为叶子 `connection/contracts/`：wire frames（`VoiceRealtimeInboundFrame` / `VoiceRealtimeOutboundFrame` / `VoiceRealtimeNarratorInterruptReason`）、narrator queue/seams 与 run-end seams、`ModelInterruptDecision`。`voice-realtime-contract.ts` / `voice-realtime-instructions.ts` / `ws-proxy.service.ts` 逐一 re-export 这些名字，现有 import 路径全部不变；顶层 compat shims 指到新子包。
- `VoiceRealtimeTrunkContext.seams` 改为窄结构视图 `VoiceRealtimeTrunkSeams`（steps 实际只读 `audioCapture.finalize()`）；组合根的完整 `VoiceRealtimeProxySeams` 结构可赋值，不是副本也不是适配器。
- 两个目录 pin 同批登记：`server-import-cycle-budget` 的 MANIFEST_PIN + baseline JSON（nodeCount 114→117），`cloudpit-goal-exit-gate` 的 GATE_DIRECTORY_PIN + baseline JSON（114→117）。

### 读数（after）
- archguard（同一 worktree，`analyze -s server`）：`modules/voice-realtime/connection` **12 files / 32 entities / fieldCount 259**；`connection/narration` **2 files / 7 entities**；`connection/trunk` **2 files / 4 entities**；`connection/contracts` **3 files / 0 entities**。每个叶子 ≤19 files / ≤49 entities，父包也从 16/43 降到 12/32。
- 目录图：`dirs=116 dirEdges=424 sccs=[]`（两个 pin 的 AC 用例均绿）。
- 包内文件级 SCC：before 一个 15 文件环；after 变为两个更小的环 **4 文件**（`connection-frames` / `connection-transport` / `connection-turn` / `ws-proxy.service`，经 `VoiceRealtimeConnection` 类型导入闭合）和 **2 文件**（`contract` / `frame-registry`），合计 6 文件；另外 9 个文件已离开 SCC。⛔ 因此 requested action 的「SCC count 1→0」**没有达成**：计数由 1 变 2（成员 15→6）。这两个残余结点正是 open needs-human 的 `file-scc-server-voice-realtime-connection-15` 的处置对象（leaf contract 先行），**不是**本次拆包声称已修掉的部分；见下「已有机制在管、失败在哪一步」。

### 已有机制在管、失败在哪一步
- 机制：`gap-routine-architecture-analysis-file-scc-server-voice-realtime-connection-15`（status=needs-human）已在它的分支上完成 leaf-contract 拆 SCC（`voice-realtime-connection.ts` / `voice-realtime-proxy-seams.ts` 等 13 文件），但分支未落地。
- 失败步：它的 fan-in `step=suite` 连续 3 轮被 develop 既存红卡住（`src/modules/chat/utils/tests/voiceLiveSegmenter.test.ts` 外部语料 `/data/home/yale/work/tc-verify/corpus/long/L4-nonstop.wav` 缺失；`server/modules/providers/tests/provider-models.service.test.ts` 账号 codex 目录漂移），触发电路断路器「停止自动重派」。本任务未放宽任何门，也未假称该环已消除。

### 实跑
- `npm run typecheck`（root + server + scripts）→ EXIT 0。
- `server/shared/tests/*.test.ts` → **195/195 pass**（含 `server-import-cycle-budget` 14/14、`architecture-ratchet` 6/6、`cloudpit-goal-exit-gate` 3/3）。
- `server/modules/voice-realtime/tests/*.test.ts`（893 tests）：本树 **882 pass / 11 fail**；pristine develop 同命令 **883 pass / 10 fail**（同一批 resident-host / VAD 时延用例）。差异一条 `real assembly (d) contrast` 单跑通过，是并发负载假红；无本任务引入的新红。
- 定向：`voice-realtime-trunk-steps` 5/5、narrator+context+frame 80/80、bridge/protocol/interrupt 67/67、`voice-realtime-uplink-vad-seam` 的 pre-seam rewrite 按其契约加载历史 proxy。
- develop 合并：`git merge --no-edit develop` 仅两个 baseline JSON 的 `note`/manifest 冲突（develop 侧新增 `modules/providers/agy`），按 union 合并 —— manifest 117 ∪ 115 = **118**、`nodeCount` 118、两侧 RECORDED CHANGE note 均保留；merge 后重跑 `npm run typecheck` EXIT 0、`server-import-cycle-budget`+`cloudpit-goal-exit-gate`+`architecture-ratchet` **23/23**、定向 voice-realtime **72/72**。
- `anti-drift-touches-check --task gap-routine-architecture-analysis-god-package-server-voice-realtime-connection --worktree <wt> --merge-target develop` → `ANTI-DRIFT OK: 21 actual file(s), all within declared Touches (22 glob(s))`。

### ADR-007 dark-axis
- L_G server-import-cycle-budget: sccs=0 directories=116 dirEdges=424
