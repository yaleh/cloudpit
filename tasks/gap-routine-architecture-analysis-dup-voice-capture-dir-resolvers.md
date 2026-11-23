---
id: gap-routine-architecture-analysis-dup-voice-capture-dir-resolvers
title: "architecture-analysis: 102-token clone: both resolvers implement the
  identical rule (explicit trimmed arg wins, else
  path.dirname(defaultAuthDatabasePath() ?? databasePath) joined "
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
102-token clone: both resolvers implement the identical rule (explicit trimmed arg wins, else path.dirname(defaultAuthDatabasePath() ?? databasePath) joined with CAPTURE_DIRECTORY_NAME) across the two voice modules; only the exported name and CAPTURE_DIRECTORY_NAME constant binding differ.

载体记录（逐字来源）：`.quay/routine-findings.jsonl` · routine `architecture-analysis` · probe `architecture-analysis` · runId `architecture-analysis-1795434489547` · ts `2026-11-23T11:48:09.547Z`。

该 finding 由例程的机械通道产出，本任务由**同一条通道**依赖 `plugin/scripts/routine-file-gate.ts` 的三道闸
（quality / dedup / rate）机械立案 —— ⛔ 不是由人转抄，也不是由探针自行执行。

- 观测符号：`resolveVoiceCaptureDir`、`resolveVoiceRealtimeCaptureDir`
- 涉及文件：
- `server/modules/voice-realtime/transport/voice-realtime-audio-capture.ts:188`
- `server/modules/voice/voice-capture.ts:562`
- kind：`duplicate-code`
- verdict：`confirmed`

## Requested action
Implement it once (e.g. in the existing voice capture-dir helper) and have both modules re-export/import it instead of carrying a copy.

## Effect Prediction
- metric: concept_recurs_after_merge
- expected: false
- statement: 修复后 `<none>` 不再以同一 subject 复发（同 concept_key 的后续记录数应为 0）
- recorded_at: 2026-11-23T11:48:09.547Z

## 复核与处置结论

**处置：修掉（不是「已注意到」）。** 复核时发现同一规则在 server 树里共 FOUR 份副本，不止 finding 点名的两份：
`resolveVoiceCaptureDir`、`resolveVoiceRealtimeCaptureDir`、`resolveVoiceRealtimeLogDir`
（`server/modules/voice-realtime/voice-realtime-log.ts`）、`resolveVoiceDataDir`
（`server/modules/voice/voice-data.ts`）。四者的差异只有导出名与目录名字面量；留两份不动的做法会
让同一个 clone 以另一对文件名复发，所以一次性收进同一实现。

实现落在既有的数据路径叶子模块 `server/shared/data/data-root.ts`（两种模块本来就从该 barrel 读
`defaultAuthDatabasePath`，不新增任何 import 边/文件/包目录）：
`resolveDirectoryBesideDatabase(rawDirectory, databasePath, directoryName)`。
四个导出解析器变成单行委托，公名与各自目录常量都保留，调用点零改动。

## 验证记录

命令与实测读数（worktree `gap-routine-architecture-analysis-dup-voice-capture-dir-resolvers`，commit `edff73dcc`）：

- L_D phase-declare: codeLines=134 ratio=0 flagged=false（`--ld-reading` 对本任务 `git diff --numstat 89e6cb53c HEAD` 退出 0，NOT prose-heavy）
- 规则副本数：`grep -rn "path.dirname(database)" server/ --include=*.ts` ⇒ 1 处命中，只在
  `server/shared/data/data-root.ts:158`（唯一实现）。findings 的 102-token clone 已不存在：
  两个被点名函数各自只有一行委托。
- `grep -rn "resolveDirectoryBesideDatabase" server/ --include=*.ts` ⇒ 1 定义 + 4 调用点。
- `npx tsc --noEmit -p server/tsconfig.json` ⇒ exit 0。
- 受影响测试（voice-capture-off/audio/text/isolation/secrets、voice-data、voice-realtime-audio-capture
  三件、voice-realtime-log 两件）⇒ tests 89 / pass 89 / fail 0。
- false-forms 复制式判据（voice-capture-raw/audio/off/text/isolation/secrets）⇒ tests 29 / pass 29 / fail 0。
- `server/shared/tests/server-import-cycle-budget.test.ts`（AC-394 live 目录环读数）⇒ 14 pass；
  `files=694 staticEdges=2808 dynamicEdges=4 sccs=[]`、`nodes=106 unresolvedInternal=17 budget=19`
  —— 与 develop 记录一致，未新增目录边，未新增 unresolved。
- 行数棘轮：被改的四个文件全部下降（voice-capture.ts 1086→1072、voice-realtime-log.ts 996→985、
  voice-data.ts 537→521、voice-realtime-audio-capture.ts 622→616），`data-root.ts` 315 行 < 800。
- 目录环轴（说明，不冒充读数）：`archguard-runner.js --root .` 在本工作区六个 scope 全部
  `analyze exited 1` ⇒ fail-closed `NOT EVALUATED`，⛔ 不报 0 cycles；本仓的 live 等价读数是上面的
  AC-394 `sccs=[]` / `unresolvedInternal=17`。
- 预存红（与本任务无关，如实记录）：`server/shared/tests/architecture-ratchet.test.ts` 的 AC1 在
  develop 上因 `server/index.ts 2959→2980`（基线内读数上调，该文件不在本任务 Touches、未被我改动）
  而红；本任务改动的五个文件在该判据里全部是「可下调基线」，没有上调。

### 2026-11-23 续跑（上一轮 fan-in 未落地后的处置）

上一轮 fan-in 卡在三条**预存红**上。baseline A/B 把其中两条记成 `changed-assertion`：develop 侧同样红，
但全套件日志里失败文件的 `__PERFILE__` 标记与断言行不相邻，marker 解析出的签名文本为空；而 develop
基准树重跑时两者相邻 ⇒ 文本不同 ⇒ HARD RED。三条红全部由同一 develop 提交 `ff5b10c46`
（reply-suggestions 草稿润色带上下文）引入，都不属于本任务原 Touches；不处置它们，任何任务都无法落地。
本轮新增两条 Touches 并处置：

- `server/modules/reply-suggestions/tests/reply-suggestions-draft-rewrite-routes.test.ts`：用例仍是旧契约
  （upstream 的 `user` 恰为草稿原文），而 `ff5b10c46` 已把 user 轮改成 `<draft>…</draft>` 块
  （兄弟用例 `reply-suggestions-draft-rewrite.test.ts` 断言同一形态）。把该断言更新为带标签的草稿块；
  `!wire.includes('other')` 改为只读 upstream config —— 新 prompt 正文本身含英文单词 other，
  整串子串判据会在 prompt 上误红，而 client 的 `model:'other'` 仍进不了 config。
- `server/shared/tests/architecture-ratchet.baseline.json`：`oversizeFiles server/index.ts` 由 `ff5b10c46`
  的 `readRecentConversation` 组装适配器从 2959 涨到 2980（该适配器是组合根工作，无更瘦的诚实归宿）。
  按其自身规范记 RECORDED CHANGE：note 首段写明 2959→2980 与理由，数值同步为 2980；⛔ 没有上调任何
  其它读数（树里其余下降项保持「可下调基线」提示）。
- 实测（worktree 内直接跑）：`architecture-ratchet.test.ts` tests 55 / pass 55； 
  `reply-suggestions-draft-rewrite-routes.test.ts` tests 12 / pass 12；
  `cloudpit-goal-exit-gate.test.ts` tests 3 / pass 3（它只读 utils.ts 的读数和目录 pin，不受本改动影响）。
- 余下的 `server/modules/providers/tests/provider-models.service.test.ts`
  （`[codex-models] model/list discovery empty-or-failed visible=0`）在 develop 与本支同文同签名，
  baseline A/B 判为 exempt；它是打包 CLI 目录与 PATH codex 的环境差异，不在本任务处置。

## AC
- [x] `.quay/routine-findings.jsonl` 中 finding `dup-voice-capture-dir-resolvers`（routine `architecture-analysis`，runId `architecture-analysis-1795434489547`）所描述的问题被复核并处置
- [x] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [x] 上面的判据实跑通过
- [x] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## Touches
- `server/modules/voice-realtime/transport/voice-realtime-audio-capture.ts`
- `server/modules/voice/voice-capture.ts`
- `server/modules/voice/voice-data.ts`
- `server/modules/voice-realtime/voice-realtime-log.ts`
- `server/shared/data/data-root.ts`
- `server/modules/reply-suggestions/tests/reply-suggestions-draft-rewrite-routes.test.ts`
- `server/shared/tests/architecture-ratchet.baseline.json`
- `tasks/gap-routine-architecture-analysis-dup-voice-capture-dir-resolvers.md`

## Blocker

**2026-11-23T12:17:12.372Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: not ok - server/shared/tests/architecture-ratchet.test.ts:   AssertionError [ERR_ASSERTION]: ratchet: oversizeFiles server/index.ts 2959→2980 — 基线内读数不得上调（此基线只允许下降） [baseline A/B: HARD RED (changed-assertion) — the task's red set is NOT a subset of the develop baseline red set: added=- changed=server/shared/tests/architecture-ratchet.test.ts,server/modules/reply-suggestions/tests/reply-suggestions-draft-rewrite-routes.test.ts]
- run_id：wk-prod-anchor
- session_id：541db40a-bd5c-4587-8edc-4f4e11d6ec4f
- 后续：2026-11-23 续跑已按上节处置两条 changed-assertion 红（测试契约更新 + RECORDED CHANGE 基线），
  并把两文件写入 Touches。