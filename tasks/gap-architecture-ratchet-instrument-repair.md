---
id: gap-architecture-ratchet-instrument-repair
title: P0 架构棘轮仪器修复：provider 分支认识新 provider、可变状态只计写、260 行新文件上限与总
  burn-down、god-package 防搬迁
status: ready
labels:
  - gap
  - P0
  - architecture
parent: null
children: []
extra:
  schema: execution
depends_on: []
---
## Proposal
<!-- dedup-ref --> 2026-12-13 只读核对：`gap-archguard-duplication-and-file-size-ratchet`该任务已 superseded；其 duplicateGroups 维度已折叠进本条（Plan 7 / AC7），不再单独依赖。（同一对 ratchet 文件）；`gap-architecture-ratchet-census`（done）建立了五个维度，本条修复它们的仪器；`gap-service-line-ratchet-module-standard`（done）只把 260 行规则写进标准，本条把它变成可执行判据；`gap-service-line-ratchet-module-standard` 与 `gap-architecture-ratchet-census` 都不是重复。无 open 任务认领本机制。

四个已实测的投影塌缩：
1. `server/shared/tests/architecture-ratchet.test.ts:179-180` 的 provider 正则只认 `claude|codex|cursor|opencode`，`:72` 只豁免 `providers/list/`；当前非测试代码在 `providers/list/` 之外有 **85** 处 provider 相等分支，其中 **67** 处是 agy/codebuddy/dsh，判据完全看不见（只报 46）。
2. `:159` 把所有 `const X = new Map|Set|WeakMap` 计为 moduleMutableState；112 条里 29 条是容器构造，大量是 `ALLOWED_ENV_KEYS` 这类只读查找表。这个数不是「112 个状态机」。
3. `:68` 的 `OVERSIZE_LIMIT = 800` 与标准「约 260 行」差 3 倍；当前 560 个非测试文件 >260 行，占 313,453 行（约 71%），而 >800 行只有 74 个。`PlantUmlGraph.tsx` 拆到 794 行就刚好通过。
4. god-package 的 fileCount/entityCount 可以靠 `git mv` 满足；`claude` 的 `size-retrigg` 已经复发一次，`PlantUmlGraph` 1,820→794 后 viewport 仍有 27 文件、fanOut 338。

范围：只修测量逻辑与基线，不重构产品代码；不改变既有 legacy 800 行围栏；duplicateGroups 维度由本条同批承接（见 Plan 7 / AC7）；不做全仓 re-key。

2026-12-13 优先级调整：原依赖的 `gap-archguard-duplication-and-file-size-ratchet` 已折叠进本条；`duplicateGroups` 维度与仪器修复同批落地，不再等待一个未开工的 P2。折叠后的重复维度仍只降不升，且不改变默认 6/50 的检测实现。

## Plan
本轮第一阶段，与组合根收口并行。以新增 provider、只读集合、真实写入和超限文件迁移四类正反例核对仪器，再发布可复测基线。
1. provider 分支：从 `LLMProvider` / `PROVIDER_DESCRIPTORS` 派生 id 集；把 `providers/list/**` 与 provider 自有目录的豁免规则写成一条明确规则；当前 85 条作为一次性 RECORDED CHANGE 写入基线，之后只降不升。
2. 可变状态：只计声明之外的 `.set/.add/.delete/.clear` 与重新赋值；`new Set([...])`/`new Map([...])` 只读常量表不计；重算基线并记录 112→N。
3. 文件规模：新增文件 260 行硬上限（或 300，需在任务里写明）；legacy 800 行条目保留；增加确定性的总 burn-down 字段（每轮落地 pinned 总行数必须下降一个 human 指定的额度），只降不升。
4. god-package：给 top 10 包加 fanOut/fanIn 读数与基线；增加「只搬迁」假形态：fileCount 下降但 fanOut/行数不降 → 红。
5. shape smell：不新增棘轮；把同概念平行 union（`ArchitectureEntityKind` / `ArchitectureReadoutKindBucket` / `SemanticEntityKind`）列为只读 triage 项。
6. 为每条新读数加 false-form fixture：新 provider 分支、只读 Set vs `.set()`、261 行新文件、只搬迁拆分。
7. duplicateGroups：从 committed deterministic snapshot 读取 server/src/shared 的 duplicate group 计数（当前默认 6/50 口径为 server=0、src=0、shared=0）；baseline 记录该读数；measured > baseline 红，measured < baseline 绿并提示可下调；快照缺失 = `not-evaluated` + reason，不得静默当 0。

## AC
- [x] AC1 **provider 分支能看见新 provider**：fixture 中 `agy/codebuddy/dsh` 相等分支使判据红；真实树以一次性基线转绿；贴 baseline 与读数。
  - 证据：`architecture-ratchet-instrument-repair.test.ts` (AC1) fixture legacy ids=1、derived ids=4；对 legacy pin(`1`) 红 `providerNameBranches <fixture> 1→4`。provider id 集由 `server/shared/types/provider-message.ts` 的 `LLMProvider` 派生（agy,claude,codebuddy,codex,cursor,dsh,opencode）。豁免规则一条：`server/modules/providers/list/**` + `server/modules/providers/<providerId>/**`。真实树 baseline `providerNameBranches` total=82（35 files）；任务立案读数是 85，develop 漂移 + agy 自有包(`providers/agy/**`, 7 条)按规则豁免，实测 82，一次性 RECORDED CHANGE 已写入 baseline note。第二轮补：重录 seam 不再丢掉跌破 800 行的 legacy pin（`previousOversizeFiles` 前向保留），false-form `(AC1) a baseline re-record keeps legacy oversize pins…` 覆盖（instrument test 5→6 条，本次 6/6 绿）。
- [x] AC2 **可变状态语义修正**：只读 `new Set([...])` fixture 不计；`.set()` fixture 计；基线重算并贴 112→N。
  - 证据：fixture readOnlySet=0、readOnlyMap=0、mutatedMap=1、mutatedSet=1、letMutable=1。基线重算：moduleMutableState entries **109→68**，per-file sum **141→83**（任务原文 112 为立案近似值）。
- [x] AC3 **260 行新文件上限 + burn-down**：261 行新文件 fixture 红；既有 pinned 条目不变；burn-down 字段由确定性测试强制执行。
  - 证据：261-line new file → `ratchet: lineBudget server/modules/example/new-261.ts 基线外→261 — 新文件不得超过 260 行`；grandfathered 300-line file violations=0；burn-down drop=99<100 → 红 `本轮仅下降 99 行，低于必须下降的 100 行`，drop=100 → 绿。真实树 baseline `lineBudget` total=317864 pinned=317864 newFileLimit=260 burnDownPerRound=1000 grandfathered=565，判据绿；legacy 800 围栏未改。第二轮：merge develop 带来 lint 修复 `36ba99e4e`，`server/modules/providers/index.ts` 416→422（+6 行），已在 baseline note 按 RECORDED CHANGE 记录（total 317858→317864），阈值与 260 上限不变。
- [x] AC4 **god-package 防搬迁**：只降 fileCount、不降 fanOut/行数的 fixture 红；top 10 fanOut/fanIn 基线已记录。
  - 证据：fixture only-move `directFiles 2→1 但 lines(300→300)/fanOut(1→1) 未下降 — 只搬迁不算拆分`；real-split directFiles 2→1、lines 300→180 → violations=0。真实树 baseline `godPackages` 10 包已记录 (direct/files/lines/entities/fanOut/fanIn)，例如 voice-realtime lines=27225 fanOut=17 fanIn=2；claude fanOut=207 fanIn=30；src/shared fanIn=963。
- [x] AC5 **既有门全绿**：`architecture-ratchet.test.ts`、`server-import-cycle-budget.test.ts`、`frontend-import-cycle-budget.test.ts` 全绿；既有五维阈值未改；duplicateGroups 的变化只按 AC7 记账；贴 tests/pass/fail。
  - 证据（第二轮修复 + merge develop 后复跑）：architecture-ratchet.test.ts 9/9 与 `cloudpit-goal-exit-gate.test.ts` 3/3 同跑 12/12 绿；server-import-cycle-budget 16/16 + frontend-import-cycle-budget 15/15（同跑 31/31）；instrument-repair 6/6；`npm run lint` exit 0（develop 的 lint 修复已并入，0 errors）；`npm run typecheck` 全绿。OVERSIZE_LIMIT=800 与 HOOK_HEAVY_THRESHOLD=20 未改。
- [x] AC6 **anti-drift**：`git diff --name-only` 只含本任务 Touches；`anti-drift-touches-check.js --task gap-architecture-ratchet-instrument-repair --merge-target develop` → `ANTI-DRIFT OK`；未改 800 行 legacy 围栏。
  - 证据：实现 commit `384cac69c` + 第二轮修复 commit `0215ab0cf` + develop 吸收 commit `c853514c0`，只改 Touches 内文件（含 `scripts/suite-duration-baseline.tsv` 一条 duration row，因为新 criterion file 被 suite 收集，已同步声明在 Touches）；`anti-drift-touches-check.js` 读回 `ANTI-DRIFT OK … 6 actual file(s), all within declared Touches (9 glob(s))`；`OVERSIZE_LIMIT = 800` 保持不变。
- [x] AC7 **duplicateGroups 接入且 fail-closed**：baseline 增加 `duplicateGroups`（server=0、src=0、shared=0，附来源与日期）；measured > baseline 红、measured < baseline 绿；缺失快照 = `not-evaluated` 而非 0；贴 baseline JSON、正臂/负臂/false-form 读数。
  - 证据：baseline `duplicateGroups={"measuredAt":"2026-12-13","source":"archguard default 6/50 …","scopes":{"server":0,"src":0,"shared":0}}`，源快照提交为 `fixtures/architecture-ratchet-duplicates.json`（`.archguard/` 在任务 worktree 被 exclude，故用 committed snapshot）。growth 0→2 → 红 `duplicateGroups server 0→2`；fall 3→0 → 绿 + `可下调基线`；missing → `not-evaluated` + fail-closed violation `duplicateGroups not-evaluated — snapshot missing …（fail-closed，不得当作 0）`；malformed → `not-evaluated`。

## DoD
- (a) 四个新读数与旧读数 before/after：providerNameBranches 46→82（35 files）；moduleMutableState entries 109→68 / sum 141→83；oversize（800）files 仍 75（measured；baseline 另含 8 条已跌破 800 行的 legacy pin）；lineBudget 新增 total=317864（develop lint 修复 +6 已记 RECORDED CHANGE）、grandfathered=565、newFileLimit=260、burnDownPerRound=1000；godPackages 10 包已 pin；duplicateGroups server=0/src=0/shared=0。
- (b) 每个 false-form fixture 的红/绿读数：AC1 legacy=1→repaired=4（红）；AC2 readOnly=0 / mutated=1（绿）；AC3 261-line 红、300-line grandfathered 绿、99<100 burn-down 红、100 绿；AC4 only-move 红、real-split 绿；AC7 growth 红、fall 绿、missing/malformed not-evaluated；AC1 legacy-pin 重录保留（measured 900 覆盖、stale 116 保留）。
- (c) baseline diff 的 RECORDED CHANGE 说明：已追加到 baseline.note（`gap-architecture-ratchet-instrument-repair` 段），说明 provider id 派生、可变状态语义修正、三个新维度，800 围栏未改、无 800-line 条目上调；另记录 develop 侧 lint 修复使 `providers/index.ts` 416→422、pinned total 317858→317864；重录时前向保留已跌破 800 行的 legacy `oversizeFiles` pin（另一个 criterion 读该 ceiling），可下调但不再被静默丢弃。
- (d) 既有 ratchet/cycle 的 tests/pass/fail：architecture-ratchet 9/9、server-cycle 16/16、frontend-cycle 15/15、goal-exit-gate 3/3、instrument-repair 6/6、lint exit 0、typecheck 绿。
- (e) anti-drift 与未改阈值的证据：实现树仅 Touches 文件；`OVERSIZE_LIMIT=800`、`HOOK_HEAVY_THRESHOLD=20` 未改；`anti-drift-touches-check.js` 见 AC6。

## Touches
- server/shared/tests/architecture-ratchet.test.ts
- server/shared/tests/architecture-ratchet.baseline.json
- server/shared/tests/fixtures/architecture-ratchet-instrument-repair.json (new)
- server/shared/tests/architecture-ratchet-instrument-repair.test.ts (new)
- server/shared/tests/server-import-cycle-budget.test.ts
- server/shared/tests/frontend-import-cycle-budget.test.ts
- tasks/gap-architecture-ratchet-instrument-repair.md
- server/shared/tests/fixtures/architecture-ratchet-duplicates.json (new)
- scripts/suite-duration-baseline.tsv

## Axes (ADR-007 dark-axis record)
- L_G archguard: cycles=0 (server SCCs=[]; frontend pinned cycles unchanged; both cycle criteria green)
- L_D duplicates: server=0 src=0 shared=0 (committed snapshot, fail-closed)

## Blocker

**2026-12-13T08:57:23.659Z — worker 未落地（exited-not-landed，已在本轮修复）**

- 未落地原因：step=suite: not ok - server/shared/tests/cloudpit-goal-exit-gate.test.ts:   AssertionError [ERR_ASSERTION]: architecture-ratchet.baseline.json.oversizeFiles['server/shared/utils.ts'] must be a positive integer [baseline A/B: HARD RED (task-introduced-red) — the task's red set is NOT a subset of the develop baseline red set: added=lint,server/shared/tests/cloudpit-goal-exit-gate.test.ts,lint,server/shared/tests/cloudpit-goal-exit-gate.test.ts changed=-]
- 真因与修复：本任务的重录 seam 只从实测值重建 `oversizeFiles`，把 8 条已跌破 800 行的 legacy pin（含 `server/shared/utils.ts`:116）静默丢掉，而 `cloudpit-goal-exit-gate.test.ts` 把该条目当 committed ceiling 读。commit `0215ab0cf` 让 `baselineFrom()` 前向保留 `previousOversizeFiles`，重录仍以实测覆盖（允许下调），并加 false-form；本轮复跑 goal-exit-gate 3/3、ratchet 9/9、cycle 31/31、instrument 6/6、lint exit 0、typecheck 绿。
- 同一 suite 的 `lint` 红（`server/modules/voice-realtime/connection/voice-realtime-transport-errors.ts:1:1 warning importx(order)`）在 develop 与任务 worktree 上完全相同（`npm run lint` 两树均 exit 1、719 warnings / 23 errors），不是本任务 delta 引入；该文件不在本任务 Touches，且由活跃任务 `gap-voice-realtime-connection-lint-order` 承接。本轮 merge develop 已吸收该任务的 lint 修复（`36ba99e4e`），`npm run lint` 现 exit 0。
- run_id：wk-prod-anchor
- session_id：53489a15-ffe4-47df-8f02-45d33e5714ed
