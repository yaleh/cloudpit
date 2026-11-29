---
id: gap-routine-architecture-analysis-dup-readoptions
title: "architecture-analysis: Byte-identical
  JSON.parse→object-non-array→Record<string,unknown> else {} reader declared
  twice in the same package's services (archgroup hash 9e58b558, 11 s"
status: needs-human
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
- 2026-11-29 第三轮复验（merge develop `54c6b6e69` 后的 worktree `96803d41a`）：`scheduled-messages.test.ts` → `tests 13 / pass 13 / fail 0`，EXIT=0；`grep -rn readOptions server/ src/ shared/` 仍只剩上述 context-events 测试本地 helper；anti-drift `2 actual file(s), all within declared Touches (3 glob(s))` exit 0；`git diff --stat develop...HEAD` 恰为两个 service 文件（+4/−26）。

## ADR-007 暗轴记录
- L_G archguard: duplicateGroups=34 (develop 对照 35), targetGroup=9e58b558f69bf88b removed, controlGroupCount=1, minStatements=4, minTokens=0, scope=server/src/shared
- 说明：本任务只折叠同一模块内重复的 options 读取器、改走既有共享 util，不改变文档/代码线比例等其它轴，故只记 L_G 这一条 dup 轴读数。

## Touches
- `server/modules/scheduled-messages/services/scheduled-message-dispatcher.service.ts`
- `server/modules/scheduled-messages/services/scheduled-messages.service.ts`
- `tasks/gap-routine-architecture-analysis-dup-readoptions.md`

## Blocker

**2026-11-29T12:23:20.199Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: __PERFILE__ duration_ms=15342 typecheck passed=false end_ms=1795954780749 [baseline A/B: HARD RED (changed-assertion) — the task's red set is NOT a subset of the develop baseline red set: added=typecheck,typecheck changed=server/modules/voice-realtime/tests/voice-realtime-uplink-vad-arm-point.test.ts]
- run_id：wk-prod-anchor
- session_id：952c34d3-98bb-4605-979e-aab2d8ef9326

**2026-11-29T12:48:18Z — worker 主动 park needs-human（两条红都在 develop 侧、都在本任务 Touches 之外；执行侧无法自修）**

本轮已在 worktree `96803d41a`（已 merge develop `54c6b6e69`）复核：

- 任务自身判据全绿：`scheduled-messages.test.ts` 13/13 EXIT=0（merge develop 后复跑）；两个 service 均为 `readJsonRecord(row.options) ?? {}`；anti-drift `2 actual file(s), all within declared Touches (3 glob(s))`；delta 恰为两个 service 文件。
- AC/DoD 仍 2/2、2/2（`task_check` gate ok）。

阻塞红（逐条实测，均与任务 delta 无关）：

1. **`typecheck`（stage 红）**：`shared/asr/list/sensevoice-core/index.ts(24,38)/(25,64)` → `TS2307 Cannot find module '@falcon/sensevoice/node-production'`；本机 `ls node_modules/@falcon` = ENOENT、`package.json` 未声明该包，`npm run typecheck` exit 2。修复归 `gap-ac332-typecheck-red-sensevoice-core-falcon-import`（其分支已有 d.ts + 惰性 import 方案，未落地）。`typecheck` 是 stage 而非测试文件：baseline A/B 的 `rerun_command` 只复跑**测试文件**，基线侧永远不会有 `typecheck` 签名 ⇒ 只要它红，本任务必判 `added=typecheck`。
2. **`voice-realtime-uplink-vad-arm-point.test.ts` / `voice-realtime-uplink-vad.test.ts`（文件级红、内部用例全 ✔）**：真因是共享 `node_modules/webrtcvad` 原生 addon 在**进程退出**时崩溃 —— `node -e "require('webrtcvad'); console.log('ok')"` 先打印 `ok`，随后 `Segmentation fault (core dumped)`，exit 139（Node 24.21.0）。worktree 的 `node_modules` 是指向主检出 `/data/home/yale/work/claudecodeui/node_modules` 的软链，per-task worker 不得写主检出 ⇒ 只能交 native-binding 修复通道（`gap-ac-024-criterion-green-after-native-binding-repair`）。
3. **判红形态不会自愈**：driver 自己的基线复跑日志 `.quay/fan-in-suite-...~baseline-1795954983385-23556d.log` 在**纯 develop 检出**上同样得到这两个 voice 文件红；arm-point 的 TAP 明细带每轮 timing（任务侧 `(0.792002ms)` vs 基线侧 `(1.928246ms)`），`compareFailureSignatures` 逐字比较 ⇒ 永远判 `changed-assertion`；suite 日志里 0 条 `AssertionError:` ⇒ `judgeRetryExemption` 走 fileRecurrence ⇒ `unrelated-flaky-exempt` ⇒ 重试上限不计数，纯 exit 会无限重派。

收口路径（不需要重做本任务）：先落地 `gap-ac332`（清 typecheck）并完成 webrtcvad 原生 binding 修复（清两个 voice 文件），再把本任务 promote 回 `ready`；届时 worker 只需 merge develop + 复验本轮读数 + exit。
