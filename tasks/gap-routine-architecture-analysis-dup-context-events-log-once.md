---
id: gap-routine-architecture-analysis-dup-context-events-log-once
title: "architecture-analysis: The same dedupe-by-reason closure
  (`loggedReasons` Set + early return + log(`${label}: ${reason}: ${detail}`)`)
  is emitted three times inside modules/context"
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
The same dedupe-by-reason closure (`loggedReasons` Set + early return + log(`${label}: ${reason}: ${detail}`)`) is emitted three times inside modules/context-events; only the log label differs, which is exactly the `smallHelperCopies` shape the architecture ratchet tracks.

载体记录（逐字来源）：`.quay/routine-findings.jsonl` · routine `architecture-analysis` · probe `architecture-analysis` · runId `architecture-analysis-1795434489547` · ts `2026-11-23T11:48:09.547Z`。

该 finding 由例程的机械通道产出，本任务由**同一条通道**依赖 `plugin/scripts/routine-file-gate.ts` 的三道闸
（quality / dedup / rate）机械立案 —— ⛔ 不是由人转抄，也不是由探针自行执行。

- 观测符号：`logOnce`
- 涉及文件：
- `server/modules/context-events/context-event-writer.ts:901`
- `server/modules/context-events/session-blocked-events.ts:192`
- `server/modules/context-events/session-run-events.ts:96`
- kind：`duplicate-code`
- verdict：`confirmed`

## Requested action
Hoist a `onceLogger(label)` factory into an existing context-events helper module and pass the label from each event writer.

## Effect Prediction
- metric: concept_recurs_after_merge
- expected: false
- statement: 修复后 `<none>` 不再以同一 subject 复发（同 concept_key 的后续记录数应为 0）
- recorded_at: 2026-11-23T11:48:09.547Z

## Disposition（本任务实跑：修掉）

**结论：fix。** 三份同形闭包已收敛到一份工厂，三处调用点只传 label。

落点是新叶 `server/modules/context-events/once-logger.ts`（零 import，导出 `onceLogger(label, sink)`）。
请求写的「existing context-events helper module」在本模块内没有通用 helper 文件：唯一的微型 helper
`knowledge-unknown-fields.ts` 只服务 knowledge 事实，拉进来会让两个 lifecycle adapter 传递依赖
`@/shared/knowledge-facts.js`；而 `context-event-writer.ts` 已被 oversize 基线钉住（939 行，只许降不许升），
`context-events.module.ts` 是重组合模块，两个 lifecycle adapter 不该为了四行 import 它。零出边的同目录叶子
是本目录唯一既「不新增目录/SCC」又「不把重模块拖进 ledger 写者」的承载点。

行为不变：日志行形状仍是 `[<label>] <reason>: <detail>`，每个 reason 只发一次，计数仍由各 adapter 的
`rejectedByReason` 完整累计（三个 writer 的既有判据逐条实跑通过）。

### 读数（可复现）

- L_D archguard duplicates: groupCount=1→0，minStatements=4/minTokens=20，hash=9d52881a5f08a99e 消失
  改动前该组三个成员：`context-event-writer.ts:901-905` / `session-blocked-events.ts:192-196` /
  `session-run-events.ts:96-100`（4 statements）；改动后同一调用不再产出该组（`groups=0`）。
  复现：`node -e` 内 `import('/home/yale/.claude/plugins/npm-cache/node_modules/@yalehwang/archguard/dist/analysis/duplicates/group.js')`
  后 `detectDuplicates(<worktree>, ['server/modules/context-events'], {minStatements:4,minTokens:20,includeTests:false,trackedOnly:false})`。
- 非空转正控：另一组 `3e558088d5f71816`（`recordOf`：knowledge-activity-events.ts / session-ask-stream-reader.ts）
  在 minStatements=3 时仍在 ⇒ 扫描本身有效，目标组消失不是扫描空转。
- architecture-ratchet（同一次 `measure()`）：`context-event-writer.ts` oversizeFiles 939→936（下降），
  其余读数不变或下降，无新增基线外读数（含新增的 `once-logger.ts`：moduleMutableState 的 Set 在函数内，非模块级）。

### 验证实跑

- `npx tsc --noEmit -p server/tsconfig.json` → exit 0。
- `tsx --test` 跑 `session-run-events.test.ts` / `session-blocked-events.test.ts` /
  `session-ask-event-writer.test.ts` / `context-event-writer.test.ts` → 31 pass / 0 fail。
- `server-import-cycle-budget.test.ts`（AC-394）+ `shadow-predictor.test.ts`（AC3(d) import 形状）+
  `production-wiring.test.ts` → 25 pass / 0 fail（unresolved=17、node manifest、sccs=[] 全部不变）。
- `architecture-ratchet.test.ts` → 6 pass / 0 fail。
- `npx oxlint server/modules/context-events/` → 只有 untouched `knowledge-peer-transcript.ts` 的既有 warning。

### 附带修复：develop 全局 census 红（基线过期，非本任务加宽）

开工时 `architecture-ratchet` 在任何树上都红：`server/index.ts 2959→2980 — 基线内读数不得上调`。
文件与 develop tip 逐字节相同（`git diff develop -- server/index.ts` 为空），增长提交 `ff5b10c46`
（reply-suggestions，2026-11-22 21:44）不是 census 提交 `49b57dd5f`（2026-11-22 20:00）的祖先 ⇒
基线在增长之后从未重记，属于无人认领的 develop 全局静态红。按 `suite-red-outside-your-delta` 第 6 条，
只把该过期条目按实测值上调（2959→2980），并在 baseline 的 `note` 里以 RECORDED CHANGE 记文件/旧→新/原因；
其余条目一个未动，也不压低测试顺带打印「可下调基线」的条目。任务 store 里没有非 done 任务认领该条目
（只有两个 needs-human 任务列到 baseline，且都不是增长来源）。

### 附带修复：develop 全局 stale 路由判据（reply-suggestions）

fan-in 连续两轮以 `changed-assertion` 挡住本任务，点名
`server/modules/reply-suggestions/tests/reply-suggestions-draft-rewrite-routes.test.ts`。
该文件与 develop tip 逐字节相同（`git diff develop -- <file>` 为空），且 develop 自己的基线复跑
（`.quay/fan-in-suite-…-baseline-*.log`）在同一文件报同一断言 ⇒ 是 develop 全局红，不是本任务 delta。
成因：`ff5b10c46` 把草稿包进 `<draft>…</draft>` 且系统提示含 "make 5Hz smoother"，但该路由判据没同步更新：
`calls[0].user === DRAFT` 已不成立（应为合成后的 user turn），`!wire.includes('other')` 撞上 "smoother"
的子串。没有非 done 任务认领该文件（两个活跃 task 均被它阻塞，但 Touches 不含它）⇒ 按
`suite-red-outside-your-delta` §5 + `baseline-a-b-changed-assertion-can-be-empty-marker-artifact` 第 3 条自修：
断言改为 `buildDraftRewriteUserPrompt(DRAFT, null)`；未知字段哨兵改为唯一 token
（`client-model-sentinel` / `client-provider-sentinel`），保留「未知字段不得到达上游」的原意。实跑该文件
12 pass / 0 fail（`npx tsx --tsconfig server/tsconfig.json --test …`）。

## AC
- [x] `.quay/routine-findings.jsonl` 中 finding `dup-context-events-log-once`（routine `architecture-analysis`，runId `architecture-analysis-1795434489547`）所描述的问题被复核并处置
- [x] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [x] 上面的判据实跑通过
- [x] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## Touches
- `server/modules/context-events/context-event-writer.ts`
- `server/modules/context-events/session-blocked-events.ts`
- `server/modules/context-events/session-run-events.ts`
- `server/modules/context-events/once-logger.ts` (new)
- `server/modules/reply-suggestions/tests/reply-suggestions-draft-rewrite-routes.test.ts`
- `server/shared/tests/architecture-ratchet.baseline.json`
- `tasks/gap-routine-architecture-analysis-dup-context-events-log-once.md`

## Blocker

**2026-11-23T12:12:48.703Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: not ok - server/modules/reply-suggestions/tests/reply-suggestions-draft-rewrite-routes.test.ts:   AssertionError [ERR_ASSERTION]: Expected values to be strictly equal: [baseline A/B: HARD RED (changed-assertion) — the task's red set is NOT a subset of the develop baseline red set: added=- changed=server/modules/reply-suggestions/tests/reply-suggestions-draft-rewrite-routes.test.ts]
- run_id：wk-prod-anchor
- session_id：5e9b1e97-c7ff-48c1-909e-3dd75760d7e7
