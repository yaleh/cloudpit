---
id: gap-routine-architecture-analysis-dup-session-input-readers
title: "architecture-analysis: Both validate args.session as a non-empty string
  and throw McpToolError(INVALID_ARGUMENT,'\"session\" is required and must be a
  non-empty string.') with identi"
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
Both validate args.session as a non-empty string and throw McpToolError(INVALID_ARGUMENT,'"session" is required and must be a non-empty string.') with identical text/shape; only the returned input type name differs (archgroup hash e21fe63d, 10 savable lines), still present after the last round.

载体记录（逐字来源）：`.quay/routine-findings.jsonl` · routine `architecture-analysis` · probe `architecture-analysis` · runId `architecture-analysis-1795520909231` · ts `2026-11-24T11:48:29.231Z`。

该 finding 由例程的机械通道产出，本任务由**同一条通道**依赖 `plugin/scripts/routine-file-gate.ts` 的三道闸
（quality / dedup / rate）机械立案 —— ⛔ 不是由人转抄，也不是由探针自行执行。

- 观测符号：`readSessionStartInput`、`readSessionInterruptInput`
- 涉及文件：
- `server/modules/mcp-gateway/tools/sessions/mcp-session-host-control.ts:160`
- `server/modules/mcp-gateway/tools/sessions/mcp-session-lifecycle.ts:337`
- kind：`duplicate-code`
- verdict：`confirmed`

## Requested action
Share readRequiredSession(args) in an existing tools/sessions file (not a new tools/<x>/ dir — AC-394 leaf rule) and wrap its result per input type.

## Effect Prediction
- metric: concept_recurs_after_merge
- expected: false
- statement: 修复后 `<none>` 不再以同一 subject 复发（同 concept_key 的后续记录数应为 0）
- recorded_at: 2026-11-24T11:48:29.231Z

## AC
- [x] `.quay/routine-findings.jsonl` 中 finding `dup-session-input-readers`（routine `architecture-analysis`，runId `architecture-analysis-1795520909231`）所描述的问题被复核并处置
- [x] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [x] 上面的判据实跑通过
- [x] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## Evidence

- archguard `detectDuplicates(root, ['server'], {minStatements:4, minTokens:20})`（runtime `@yalehwang/archguard` 0.1.45，`dist/analysis/duplicates/group.js`，不落 `.archguard`）A/B：
  - develop（修复前）：`groupCount=18`，命中 `hash=e21fe63d4d66933d statements=4 tokens=65 lines=10 savable=10`，成员 `server/modules/mcp-gateway/tools/sessions/mcp-session-host-control.ts:160-169 readSessionStartInput` 与 `server/modules/mcp-gateway/tools/sessions/mcp-session-lifecycle.ts:337-346 readSessionInterruptInput` —— 逐字复现 finding 的 archgroup hash（e21fe63d）与「10 savable lines」。
  - worktree（修复后）：`groupCount=17`，`e21fe63d…` 组消失；两个 reader 变成一行 wrapper，`readRequiredSession` 是唯一实现。
- `readRequiredSession(args)` 落在既有文件 `server/modules/mcp-gateway/tools/sessions/mcp-session-send.ts`（该文件不 import 任何同目录模块，是 family 的 sink，托管共享读不会闭合环；未新建 `tools/<x>/` 目录）。`grep -rn '"session" is required and must be a non-empty string' server/modules/mcp-gateway/` 只剩该定义处 1 条；8 处同形校验（host-control 的 start/close、lifecycle 的 interrupt、send、background、cancel-queued、reconfigure、draft）全部改为委托它。
- `npx tsc --noEmit -p server/tsconfig.json` 通过（修复轮当时树）；`npx oxlint server/modules/mcp-gateway/tools/sessions/` 无告警。
- 相关单测 51/51 pass：`mcp-session-host-control` / `mcp-session-lifecycle` / `mcp-draft` / `mcp-session-background` / `mcp-cancel-queued` / `mcp-session-reconfigure` / `mcp-session-send`。
- 2026-11-29 合并 develop（54c6b6e69）后复验：`grep -rn '"session" is required and must be a non-empty string' server/modules/mcp-gateway/` 本树 1 处（仅 `readRequiredSession` 定义），`git grep develop` 8 处 / 7 文件；两个命名 reader 仍是一行 wrapper；上述 7 个测试文件重跑 51/51 pass；anti-drift Touches 检查 7 actual files 全在声明内。
- 2026-11-29 第二轮（上一轮 exited-not-landed = `added=typecheck,typecheck`）根因与处置：
  - 该红不是本任务 delta 造成：`shared/asr/list/sensevoice-core/index.ts` 的 TS2307 两行是 develop 既有红（`git log -- shared/asr/list/sensevoice-core/index.ts` 当时只有 `124914255`，本分支未碰）。fan-in 的 baseline A/B 结构上测不到 static stage：baseline 侧用失败文件清单跑 `bash scripts/test.sh <files>`，而 `scripts/test.sh` 有位置参数时不跑 typecheck/lint ⇒ task 侧任何 typecheck 红都判 `added`（同名 2 条 = 该文件的两行 TS2307）。
  - 另一条红 `server/modules/providers/tests/provider-models.service.test.ts`（`[codex-models] model/list discovery empty-or-failed visible=0`）在 `.quay/develop-red-set.json` 中（key `server/modules/providers/tests/provider-models.service.test.ts::`），baseline 树隔离复跑逐字复现同一断言文本 ⇒ exempt，非本任务引入。
  - 处置（按 `green-baseline-typecheck-gates-every-landing`）：`git cherry-pick -x cb9cbb8e2`，把 parked 任务 `gap-ac332-typecheck-red-sensevoice-core-falcon-import` 已验证的修复（`shared/asr/list/sensevoice-core/falcon-sensevoice.d.ts` 本地类型声明 + `installSenseVoiceCore` 内调用时 `await import`，无 `@ts-ignore`/`@ts-expect-error`/`as any`）带到本分支，并把其 3 个文件登记进 `## Touches`。
  - 读数：`npm run typecheck` → **exit 0**，29.0s（`tsconfig.json` / `server/tsconfig.json` / `scripts/tsconfig.json` 三条 tsc 全过；本分支 cherry-pick 前后差别仅为此修复）。
  - 本任务测试 + 新修复测试经 `bash scripts/test.sh <8 files>` 一次跑：`mcp-session-host-control` / `mcp-session-lifecycle` / `mcp-draft` / `mcp-session-background` / `mcp-session-reconfigure` / `mcp-session-send` / `mcp-session-send-delivery` / `src/shared/asr/tests/sensevoiceCoreAdapter.test.ts` → `# tests 8 / # pass 8 / # fail 0`（全绿）。
  - `grep -rn '"session" is required and must be a non-empty string' server/modules/mcp-gateway/` 本树仍 1 处（`mcp-session-send.ts:461` 的 `readRequiredSession` 定义），8 处委托点仍在 ⇒ develop 合并未回退本任务修复。
  - 收尾合并时 develop 已独立带入同一修复（`1a36b6b68 fix(asr): load @falcon/sensevoice node-production lazily`，与本分支 cherry-pick 的内容逐字等价），所以本分支相对 develop 的 delta 回到本任务 7 个文件；再跑 `npm run typecheck` → exit 0、上述 8 文件 → 8/8 pass、`npx oxlint server/modules/mcp-gateway/tools/sessions/ shared/asr/list/sensevoice-core/ src/shared/asr/tests/sensevoiceCoreAdapter.test.ts` → exit 0；anti-drift：`8 actual file(s), all within declared Touches (11 glob(s))`（随后 develop 再前进并在合并后复跑为 `7 actual file(s)`）。Touch 表保留 3 个 sensevoice 文件是因为本分支仍带该 cherry-pick 提交，声明覆盖其写面。
- L_D archguard/phase-declare: docLines=0 codeLines=101 ratio=0.000 verdict=PASS（`git diff --numstat develop...HEAD`：本任务 7 个文件，38+/63-；doc 行 0）

## Touches
- `server/modules/mcp-gateway/tools/sessions/mcp-session-host-control.ts`
- `server/modules/mcp-gateway/tools/sessions/mcp-session-lifecycle.ts`
- `server/modules/mcp-gateway/tools/sessions/mcp-session-send.ts`
- `server/modules/mcp-gateway/tools/sessions/mcp-session-background.ts`
- `server/modules/mcp-gateway/tools/sessions/mcp-session-cancel-queued.ts`
- `server/modules/mcp-gateway/tools/sessions/mcp-session-reconfigure.ts`
- `server/modules/mcp-gateway/tools/sessions/mcp-draft.ts`
- `shared/asr/list/sensevoice-core/index.ts`
- `shared/asr/list/sensevoice-core/falcon-sensevoice.d.ts`
- `src/shared/asr/tests/sensevoiceCoreAdapter.test.ts`
- `tasks/gap-routine-architecture-analysis-dup-session-input-readers.md`

## Blocker

**2026-11-29T12:57:39.010Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: __PERFILE__ duration_ms=15783 typecheck passed=false end_ms=1795956855915 [baseline A/B: HARD RED (task-introduced-red) — the task's red set is NOT a subset of the develop baseline red set: added=typecheck,typecheck changed=-]
- run_id：wk-prod-anchor
- session_id：c589a153-6e60-4887-aea6-13b2ccea5896
- 处置：见 Evidence「第二轮」——typecheck 红为 develop 既有、本任务分支已带等价修复且 develop 收尾时也已独立带入同一修复（`1a36b6b68`），交付树 `npm run typecheck` exit 0。