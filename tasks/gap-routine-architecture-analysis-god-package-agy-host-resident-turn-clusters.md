---
id: gap-routine-architecture-analysis-god-package-agy-host-resident-turn-clusters
title: "architecture-analysis: Fresh scope bcc56acf:
  modules/providers/list/agy/host = 12 direct files / 53 entities (just over the
  50 floor) / fanIn 15 / fanOut 144, tripping all three th"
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
Fresh scope bcc56acf: modules/providers/list/agy/host = 12 direct files / 53 entities (just over the 50 floor) / fanIn 15 / fanOut 144, tripping all three thresholds; the internal graph is two one-way clusters — resident-state+resident-launch are the hub (5 dependents each), turn-failure/turn-model-resolution/turn-settings/host-model-mode/host-update-router import them but are never imported back, and turn-settings imports permission-modes (so that leaf must travel with it).

载体记录（逐字来源）：`.quay/routine-findings.jsonl` · routine `architecture-analysis` · probe `architecture-analysis` · runId `architecture-analysis-1797351818981` · ts `2026-12-15T16:23:38.981Z`。

该 finding 由例程的机械通道产出，本任务由**同一条通道**依赖 `plugin/scripts/routine-file-gate.ts` 的三道闸
（quality / dedup / rate）机械立案 —— ⛔ 不是由人转抄，也不是由探针自行执行。

- concept_key：`architecture-analysis|god-package-agy-host-resident-turn-clusters`
- 观测符号：`AgyHostDriver`、`AgyHostUpdateRouter`、`AgyResidentSession`、`applyAgyTurnSettings`
- 涉及文件：
- `server/modules/providers/list/agy/host/agy-host-driver.provider.ts:131`
- `server/modules/providers/list/agy/host/agy-host-update-router.ts:81`
- `server/modules/providers/list/agy/host/agy-resident-state.ts:1`
- `server/modules/providers/list/agy/host/agy-turn-settings.ts:1`
- kind：`god-package`
- verdict：`confirmed`

## Requested action
Extract host/resident/ (agy-resident-state.ts, agy-resident-launch.ts) and host/turn/ (agy-turn-*.ts, agy-host-model-mode.ts, agy-host-update-router.ts, agy-permission-modes.ts) as leaves, leaving host-driver/edit-fork/builtin-models/profile-catalog at the root; AC: no child imports the host root, host direct fileCount<10, and package SCC count stays 0.

## Effect Prediction
- metric: concept_recurs_after_merge
- expected: false
- statement: 修复后 `architecture-analysis|god-package-agy-host-resident-turn-clusters` 不再以同一 concept_key 复发（同 routine + concept_key 的后续记录数应为 0）
- recorded_at: 2026-12-15T16:23:38.981Z

## Disposition

复核：archguard（server scope，`--no-cache` 全新 work-dir，修复前树）逐字复现了 finding 的 size 读数：
`modules/providers/list/agy/host` files=12 / entities=53；`query --cycles` 为 "No dependency cycles detected"（cycles=0）。

处置（已修掉，不是「已注意到」）：
- `resident/` leaf：`agy-resident-state.ts`、`agy-resident-launch.ts`
- `turn/` leaf：`agy-turn-failure.ts`、`agy-turn-model-resolution.ts`、`agy-turn-settings.ts`、`agy-host-model-mode.ts`、`agy-host-update-router.ts`、`agy-permission-modes.ts`
- `catalog/` leaf：`agy-profile-catalog.ts`、`agy-builtin-models.ts`
- host 根只保留 `agy-host-driver.provider.ts` + `agy-edit-fork.service.ts`（2 direct files / 3 entities；原 12 / 53）

与 Requested action 的必要偏离：requested action 想把这 2 个 catalog 模块留在 root，但 `resident/agy-resident-launch.ts`
从 `agy-profile-catalog` 读取 4 个符号、从 `agy-builtin-models` 读取 2 个符号；留在 root 就是 child → root 回边，
既违反本任务自己的 AC「no child imports the host root」，也会闭合出 host ↔ resident 目录 SCC。因此把这两个模块下沉到
最低层 `catalog/` leaf（root → catalog、resident → catalog 单向），root 仍有 2 个直接文件（<10）。

读数（同一仪器，before → after）：
- archguard package stats（server scope）：host 12 files / 53 entities → 2 files / 3 entities；resident 2 / 22；turn 6 / 18；catalog 2 / 10（全部子包均 <50 entities floor）
- archguard `query --cycles`：cycles=0 → cycles=0（包级 SCC 数保持 0）
- AC-394 server-import-cycle-budget：`files=940 staticEdges=3840 dynamicEdges=7 sccs=[]`，`nodes=133`；`host/{resident,turn,catalog}` 已在 MANIFEST_PIN 与 baseline directoryManifest/nodeCount（130 → 133）同批登记
- 无 child → root 回边：host → {resident,turn,catalog}、turn → resident、resident → catalog、catalog → acp
- 受影响的 shipping import（agy.provider、agy-models.provider、agy-profile-model-catalog、agy-model-repair.service、provider-capabilities.service、agy-private-store-fork）与 13 个测试文件的说明符已随搬移更新；catalog 的源码扫描判据（`agy-builtin-models.test.ts` 的 CONSTANT_PATH）同步改到新路径

残余（如实）：fanIn/fanOut 是 entity-relation 口径，拆目录只会把包内关系变成跨包关系，不会降低总耦合，故没有声称 relation 阈值转绿；
size 维度（fileCount/entityCount）与 SCC 维度是本任务的可核交付。

ADR-007 暗轴记录：
- L_G server-import-cycle-budget: cycles=0 nodes=134 files=942 staticEdges=3843 dynamicEdges=7
- L_G archguard: cycles=0 (scope=server, host fileCount=2, host entityCount=3)

证据（本 worktree 实跑）：
- `npx tsx --tsconfig server/tsconfig.json --test server/shared/tests/server-import-cycle-budget.test.ts` → 19/19 pass（含 goal-exit-gate 同跑），`sccs=[]`
- `npx tsx --tsconfig server/tsconfig.json --test server/shared/tests/cloudpit-goal-exit-gate.test.ts` → 3/3 pass
- `npx tsx --tsconfig server/tsconfig.json --test server/shared/tests/architecture-ratchet.test.ts server/shared/tests/architecture-ratchet-pin-freshness.test.ts` → 13/13 pass（line-budget census 三处已按原读数重键；合并 develop 后按 AC-394 RECORDED CHANGE 约定将 `server/modules/llm-gateway/llm-protocols.ts` 363→367、`totalLines` 313994→313998 —— develop 6b67ebfec 的截断诊断 +4 行，见 Blocker 续做轮记录）
- `npm run typecheck` → exit 0（root / server / scripts 三段）
- 13 个受影响 provider 测试 → 98/98 pass（catalog/builtin 表、model routing/repair、permission modes、resident ACP、routes）
- provider test LOC 棘轮（`provider-runtime-contract.test.ts`）：合并树实测 107,452，按该文件既有 RECORDED CHANGE 约定重钉 107,451 → 107,452（+1，来自 `agy-builtin-models.test.ts` 的 `'catalog'` 路径段）；单跑该判据 pass
- `npx oxlint server/ src/ scripts/` → 仅既有 warning，无 error

**合并 develop 后复测（2026-12-16，收拾上一轮 fan-in 红）**：上一轮 suite 红是全局 lineBudget 棘轮（pin=313994 / measured=313998）与 261 行新文件越限；根因是 worktree 只合并到旧 develop。本轮把 develop（领先 73 个提交）重新并入 worktree，解 4 处冲突（`agy-host-update-router.ts` 取 resident/turn 路径 + develop 新增 `createAgyTurnKeyMinter`；`provider-runtime-contract.test.ts` LOC 预算取 note 并集 107,715→107,716；`architecture-ratchet.baseline.json` 以 develop 为底重钉三处 host 搬运路径、totalLines 重算；`server-import-cycle-budget.baseline.json` 取目录并集 nodeCount 131→134）后复测：
- `architecture-ratchet.test.ts` + `architecture-ratchet-pin-freshness.test.ts` + `server-import-cycle-budget.test.ts` + `cloudpit-goal-exit-gate.test.ts` → 32/32 pass；实测 files=942 staticEdges=3843 dynamicEdges=7 nodes=134 cycles=0，unresolved internal=18 budget=19，totalLines 实测 314319 = pin
- `provider-runtime-contract.test.ts` → 10/10 pass（LOC 预算 107,716 内）
- 13 个受影响 provider 测试 → 88/88 pass
- `npm run typecheck` → exit 0（root / server / scripts）
- `npx oxlint server/ src/ scripts/` → 仅既有 warning，无 error
- anti-drift-touches-check → 40 个实际文件全部在声明的 Touches 内

**suite 未完成的真因与修复（2026-12-16，第三轮 fan-in 红）**：读 `.quay/fan-in-suite-...~1797389952747-52a1af.log` 与 `.quay/suite-logs/20261216T110253-3573051` 的逐文件产物：643 个计划文件里 642 个已产出结果（637 rc=0、5 rc=1），唯一缺失的是 `server/modules/oauth/tests/oauth-consent-page.test.ts`；其 `.out` 显示 leg (l) `browserType.launch: Executable doesn't exist at /tmp/quay-suite-mfigapro-*/quay-run-mfigapro/home/.cache/ms-playwright/chromium_headless_shell-1243/...`，随后事件循环仍 pending（`Promise resolution is still pending but the event loop has already resolved`），整文件 369.9s 后 cancelled；runner 的 silence watchdog 在 240s 无输出后把整轮判成 incomplete（`# pass 2 / # fail 1 / # cancelled 644`）。
根因是 quay full-suite-runner 的默认 `QUAY_SUITE_HOME_MODE=isolated`：HOME/XDG_CACHE_HOME 指向 `<tmp>/quay-run-<id>/home`，而 runner 只 seed 凭据/配置文件、不 seed `~/.cache/ms-playwright`；Playwright 按 HOME 解析 registry，因此找不到 chromium。该测试在 develop 上自 2026-11-02 未改，属 develop-wide 的隔离不兼容，不是本任务拆分引入。
修复（`scripts/test.sh` prelude，已在 `## Touches` 声明）：当 `PLAYWRIGHT_BROWSERS_PATH` 未设置、隔离 HOME 下无浏览器缓存、而 passwd 记录的 operator home 有缓存时，只读复用 operator 缓存并导出该变量（不安装、不拷贝、不写盘）；operator 缓存也不存在时保持原行为（不制造 green）。复现与验证（本 worktree 实跑）：
- 隔离 HOME 复现：`HOME=<tmp>/home XDG_CACHE_HOME=<tmp>/home/.cache bash scripts/test.sh server/modules/oauth/tests/oauth-consent-page.test.ts` → 90s timeout 挂死（EXIT=124）
- 同一隔离 HOME + 修复 → `test.sh: PLAYWRIGHT_BROWSERS_PATH -> /home/yale/.cache/ms-playwright ...`，`__PERFILE__ ... passed=true`，1/1 pass
- 正常 HOME + 修复 → 仍 1/1 pass（该块不触发）
- `quay-test-script.test.ts`（test.sh 的既有 pin）→ 20/20 pass
- 本轮再次并入 develop（a273ac745，领先 46 个提交，无冲突）后：ratchet + cycle-budget + goal-exit-gate → 32/32 pass；13 个 provider 测试 + provider-runtime-contract → 98/98 pass；`npm run typecheck` → exit 0（root / server / scripts）

## AC
- [x] `.quay/routine-findings.jsonl` 中 finding `god-package-agy-host-resident-turn-clusters`（routine `architecture-analysis`，runId `architecture-analysis-1797351818981`）所描述的问题被复核并处置
- [x] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [x] 上面的判据实跑通过
- [x] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## Touches
- `scripts/contraction-candidates/dead-exports-baseline.json`
- `scripts/test.sh`
- `server/modules/providers/agy/agy-profile-model-catalog.ts`
- `server/modules/providers/agy/index.ts`
- `server/modules/providers/list/agy/agy-models.provider.ts`
- `server/modules/providers/list/agy/agy.provider.ts`
- `server/modules/providers/list/agy/host/agy-edit-fork.service.ts`
- `server/modules/providers/list/agy/host/agy-host-driver.provider.ts`
- `server/modules/providers/list/agy/host/catalog/agy-builtin-models.ts`
- `server/modules/providers/list/agy/host/catalog/agy-profile-catalog.ts`
- `server/modules/providers/list/agy/host/resident/agy-resident-launch.ts`
- `server/modules/providers/list/agy/host/resident/agy-resident-state.ts`
- `server/modules/providers/list/agy/host/turn/agy-host-model-mode.ts`
- `server/modules/providers/list/agy/host/turn/agy-host-update-router.ts`
- `server/modules/providers/list/agy/host/turn/agy-permission-modes.ts`
- `server/modules/providers/list/agy/host/turn/agy-turn-failure.ts`
- `server/modules/providers/list/agy/host/turn/agy-turn-model-resolution.ts`
- `server/modules/providers/list/agy/host/turn/agy-turn-settings.ts`
- `server/modules/providers/list/agy/sessions/agy-private-store-fork.ts`
- `server/modules/providers/services/agy-model-repair.service.ts`
- `server/modules/providers/services/provider-capabilities.service.ts`
- `server/modules/providers/tests/agy-builtin-models.test.ts`
- `server/modules/providers/tests/agy-cross-profile-restore-evidence.test.ts`
- `server/modules/providers/tests/agy-custom-endpoint.test.ts`
- `server/modules/providers/tests/agy-direct-edit-send.test.ts`
- `server/modules/providers/tests/agy-model-catalog-refresh.test.ts`
- `server/modules/providers/tests/agy-model-catalog.test.ts`
- `server/modules/providers/tests/agy-model-repair.test.ts`
- `server/modules/providers/tests/agy-permission-mode.test.ts`
- `server/modules/providers/tests/agy-profile-launch-restore.test.ts`
- `server/modules/providers/tests/agy-resident-acp.test.ts`
- `server/modules/providers/tests/agy-route-fallback.test.ts`
- `server/modules/providers/tests/agy-turn-model-advertisement.test.ts`
- `server/modules/providers/tests/provider-runtime-contract.test.ts`
- `server/modules/providers/tests/provider.routes.test.ts`
- `server/modules/settings/agy-custom-endpoint.store.ts`
- `server/shared/tests/architecture-ratchet.baseline.json`
- `server/shared/tests/cloudpit-goal-exit-gate.baseline.json`
- `server/shared/tests/cloudpit-goal-exit-gate.test.ts`
- `server/shared/tests/server-import-cycle-budget.baseline.json`
- `server/shared/tests/server-import-cycle-budget.test.ts`
- `tasks/gap-routine-architecture-analysis-god-package-agy-host-resident-turn-clusters.md`

## Needs-Human

**执行 2026-12-15T21:22:36.917Z — 连续修满重试上限仍不合格（标 needs-human）**

- 阻碍原因：worker-driver 连续 3 次 exited-not-landed 未落地（重试上限）
- 失败步/判词：step=ff: fan-in-ff-merge: working tree not clean in /data/home/yale/work/claudecodeui — the merge-mode ff must run on a clean checkout (found uncommitted changes):
fan-in-ff-merge:    M server/modules/quay/task-history-generation.model.ts
fan-in-ff-merge:    M server/modules/quay/tests/task-history-generation.test.ts
- run_id：wk-prod-anchor
- session_id：0a3aa363-1762-4acb-8e7b-c4ae7d155925
- fan-in 日志：/data/home/yale/work/claudecodeui/.quay/fan-in-gap-routine-architecture-analysis-god-package-agy-host-resident-turn-clusters-wk-prod-anchor.log

## Blocker

**2026-12-16T03:24:56.385Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: incomplete suite (643/643 files) — recovery exhausted at floor concurrency 16 — no declared rung produced a complete verdict (16); needs a code/config fix, see plugin/scripts/full-suite-runner.ts
- run_id：wk-prod-anchor
- session_id：90ea6907-0341-4982-843f-dc2dbfa1f569

## Needs-Human

**执行 2026-12-16T03:24:58.180Z — 连续修满重试上限仍不合格（标 needs-human）**

- 阻碍原因：worker-driver 连续 3 次 exited-not-landed 未落地（重试上限）
- 失败步/判词：step=suite: incomplete suite (643/643 files) — recovery exhausted at floor concurrency 16 — no declared rung produced a complete verdict (16); needs a code/config fix, see plugin/scripts/full-suite-runner.ts
- run_id：wk-prod-anchor
- session_id：90ea6907-0341-4982-843f-dc2dbfa1f569
- suite 日志：/data/home/yale/work/claudecodeui/.quay/fan-in-suite-gap-routine-architecture-analysis-god-package-agy-host-resident-turn-clusters~wk-prod-anchor~1797389952747-52a1af.log
- fan-in 日志：/data/home/yale/work/claudecodeui/.quay/fan-in-gap-routine-architecture-analysis-god-package-agy-host-resident-turn-clusters-wk-prod-anchor.log
