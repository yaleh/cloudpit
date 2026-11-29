---
id: gap-routine-architecture-analysis-dup-readoptions
title: "architecture-analysis: Byte-identical
  JSON.parse→object-non-array→Record<string,unknown> else {} reader declared
  twice in the same package's services (archgroup hash 9e58b558, 11 s"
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
Byte-identical JSON.parse→object-non-array→Record<string,unknown> else {} reader declared twice in the same package's services (archgroup hash 9e58b558, 11 savable lines); re-surfaced after last round's rate cap, still present.

载体记录（逐字来源）：`.quay/routine-findings.jsonl` · routine `architecture-analysis` · probe `architecture-analysis` · runId `architecture-analysis-1795520909231` · ts `2026-11-24T11:48:29.231Z`。

该 finding 由例程的机械通道产出，本任务由**同一条通道**依赖 `plugin/scripts/routine-file-gate.ts` 的三道闸
（quality / dedup / rate）机械立案 —— ⛔ 不是由人转抄，也不是由探针自行执行。

- 观测符号：`readOptions`
- 涉及文件：
- `server/modules/scheduled-messages/services/scheduled-message-dispatcher.service.ts:36`
- `server/modules/scheduled-messages/services/scheduled-messages.service.ts:20`
- kind：`duplicate-code`
- verdict：`confirmed`

## Requested action
Keep one readOptions in an existing scheduled-messages util module and import it in both services.

## Effect Prediction
- metric: concept_recurs_after_merge
- expected: false
- statement: 修复后 `<none>` 不再以同一 subject 复发（同 concept_key 的后续记录数应为 0）
- recorded_at: 2026-11-24T11:48:29.231Z

## 处置结论
复核：两处 `readOptions(raw)`（`scheduled-message-dispatcher.service.ts` 与 `scheduled-messages.service.ts`）函数体逐字相同（JSON.parse → 非 null 对象且非数组 → `Record<string, unknown>`，否则 `{}`），确认是精确克隆。
处置：两处本地定义都已删除，两个调用点改为复用**已存在**的共享读取器 `readJsonRecord`（`@/shared/utils.js`，其实现 `readJsonRecord(value) ?? {}` 与旧函数语义等价：字符串走 JSON.parse、失败/非对象/数组回退到 `{}`）。没有新增模块——共享 util 里本就有同一读取器，直接 import 即可，故无需另建 scheduled-messages util 文件。

## AC
- [x] `.quay/routine-findings.jsonl` 中 finding `dup-readoptions`（routine `architecture-analysis`，runId `architecture-analysis-1795520909231`）所描述的问题被复核并处置
- [x] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [x] 上面的判据实跑通过
- [x] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## 验证记录
- `tsc --noEmit -p server/tsconfig.json`：exit 0（当时树）。
- `server/modules/scheduled-messages/tests/scheduled-messages.test.ts`：13 tests / 13 pass / 0 fail（含「the composer settings it was scheduled with travel with it」options 往返用例）。
- archguard `detectDuplicates`（scope=server,src,shared，minStatements=4/minTokens=0）before=develop `c55048d10` / after=本 worktree：
  - develop：groupCount=35，目标组 `9e58b558f69bf88b`（readOptions ×2）在列。
  - worktree：groupCount=34，目标组已消失（`scheduledMsgGroups=0`）；minStatements=6 对照组 groupCount 1→1 稳定。
- 2026-11-29 复验（合并 develop `58540917f` 后）：`grep -rn readOptions server/ src/ shared/` 只剩 `server/modules/context-events/tests/knowledge-activity-events.test.ts` 里一个**测试本地** helper（不同包、不同签名，不在本 finding 范围）；两个 service 均为 `readJsonRecord(row.options) ?? {}`；`scheduled-messages.test.ts` 仍 13/13 绿。

## ADR-007 暗轴记录
- L_G archguard: duplicateGroups=34 (develop 对照 35), targetGroup=9e58b558f69bf88b removed, controlGroupCount=1, minStatements=4, minTokens=0, scope=server/src/shared
- 说明：本任务只折叠同一模块内重复的 options 读取器、改走既有共享 util，不改变文档/代码线比例等其它轴，故只记 L_G 这一条 dup 轴读数。

## Touches
- `server/modules/scheduled-messages/services/scheduled-message-dispatcher.service.ts`
- `server/modules/scheduled-messages/services/scheduled-messages.service.ts`
- `tasks/gap-routine-architecture-analysis-dup-readoptions.md`

## Blocker

**2026-11-24T12:31:12.620Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: not ok - server/modules/providers/tests/claude-resident-cli-contract.test.ts:   AssertionError [ERR_ASSERTION]: the real `claude` binary must be resolvable — the criterion may not skip or run empty
- run_id：wk-prod-anchor
- session_id：e1bd3e31-9c8e-4deb-83b5-84070d5be7aa

**2026-11-29 — 复验：上一轮的 17 红是环境（缺 `claude` 二进制），不是本任务 delta；现已消失**

- 真因：`/home/yale/.nvm/versions/node/v24.21.0/bin/claude` 的 mtime 是 **2026-11-29 20:09**，而失败 suite 跑在 **2026-11-24 20:12** —— 当时该二进制**尚未安装**（两个 attempt 的日志首行都是 `claudeBinary= claudeVersion=`，`which claude` 与 PATH 直扫都为空；其余 16 条红全部是 SDK 报 `Claude Code process exited with code 1` / resident host 起不来，同一个成因）。
- 实测（本 worktree，合并 develop `58540917f` 后，并发 4，逐文件 rc）：16 个 claude 依赖文件全部 `rc=0`，含 `claude-resident-cli-contract.test.ts`（真二进制 4 场景 + 篡改自检全绿，mockRequests=20 agentRequests=8）、`claude-resident-merged-queued-turn.test.ts`、`resident-server-restart.test.ts`。
- ⛔ 结论：**不要再为这 16 个文件改代码** —— 它们与「二进制不在 PATH」同因，不是回归。

**2026-11-29 — 仍挡 fan-in 的是 develop 既有红（都不在本任务 delta 内，已由兄弟任务在管）**

- `typecheck` (`npm run typecheck`) exit 2：`shared/asr/list/sensevoice-core/index.ts(24,38)/(25,64): TS2307 Cannot find module '@falcon/sensevoice/node-production'` —— 由 2026-11-26 落地的 develop 提交 `124914255` 引入；修复在 `gap-ac332-typecheck-red-sensevoice-core-falcon-import`（分支上有 `cb9cbb8e2`，status ready）。其它已落地任务的做法是 cherry-pick 该 commit 并逐文件写进 `## Touches`（见 `gap-isolated-acceptance-environment` 的记录）。
- `server/modules/providers/tests/provider-models.service.test.ts`：`codex-catalog OPTIONS=8 visible=10`（账号目录新增 `gpt-6.2-astra` / `gpt-6.2-sol`，树内 `CODEX_PREDEFINED_MODELS` 仍 8 条）—— 2026-11-29 实测复现，确定红。
- `server/modules/voice-realtime/tests/voice-realtime-uplink-vad{,-arm-point}.test.ts`：arm-point 实测 `silenceMs=1500` 对 `expected: /silenceMs=800\b/`（宿主 settings 值泄漏），2026-11-29 实测复现。
- 以上三组签名已在 `.quay/baseline-red-rounds.jsonl` 里跨 ≥2 个任务记录（`gap-client-device-preferences-scope-and-migration`、`gap-isolated-acceptance-environment`、`gap-routine-architecture-analysis-dup-taskmaster-status-response-block`），按 driver 的 `judgeAttributionForExemption` 应判 `unrelated-flaky-exempt`（count-and-retry，不是 stop-terminal 死锁）。
- 本任务**不**把这些修复塞进自己的 diff：它们各自有 owner 任务，扩张 delta 会污染 delta 判定；本任务的功能改动（2 个 service 文件）已验证完成。
