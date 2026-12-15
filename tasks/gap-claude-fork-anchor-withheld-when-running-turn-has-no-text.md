---
id: gap-claude-fork-anchor-withheld-when-running-turn-has-no-text
title: Claude transcript reader 在运行中回合尚无 assistant 文本时误扣上一轮 fork 锚点：turn walk
  须为每个真实 prompt 保留一个空 turn
status: ready
labels:
  - gap
  - defect
parent: null
children: []
extra:
  schema: execution
---
## Proposal

**现象（人的实测，2026-12-15）**：会话正在推理时，最后一条**已完成**回合的 assistant 回复也没有 "Fork from here" 按钮；不只是正在写的那一轮。上一轮实现 `gap-fork-button-hidden-while-session-running` 修的是客户端把整个会话的 `isProcessing` 套到每一行；本任务确认剩余缺口在服务端读取层。

**实测读数（本会话自己的 transcript，只读）**：
- 文件 `/home/yale/.claude/projects/-data-home-yale-work-claudecodeui/efe3e17a-1ef7-4ea3-8d0e-1c846a4e89c5.jsonl`，723 行，2 条真实 user prompt（第 3 行、第 547 行）。
- 最后一条已完成回答的 uuid 为 `5c148e49-f480-482b-8408-243f6a5ac42d`（第 533 行）。
- 直接调用真实 `collectClaudeForkAnchorUuids(rows, true)` → `[]`；`(rows, false)` → `['5c148e49-f480-482b-8408-243f6a5ac42d']`。
- 同形状活跃会话 `f483c7fb-…` 同样 running `[]` / idle 有锚点；`85475b06-…` 的进行中回合已经写出 assistant 文本，running 仍保留前序锚点——边界条件。

**根因**：`server/modules/providers/list/claude/sessions/transcript.ts` 的 `collectClaudeForkAnchorUuids` 只在 `currentTurnTextRowUuids.length > 0` 时把回合 push 进 `turns`。进行中的回合处于 thinking/tool_use 阶段、尚未写 assistant 文本时，第二个 prompt 打开的回合不在 `turns` 里；`lastTurnIndex` 于是指向上一个**已完成**回合，`running` 跳过它，上一轮锚点被误扣。客户端不是原因：该行不在 `isInFlightTurn` 内，只是没有 `forkAnchorId` 可渲染。

<!-- dedup-ref --> 相关但不同机制：`gap-fork-button-hidden-while-session-running`（done）修的是客户端在会话运行期间把**所有**已结束回合按钮一起隐藏；本任务修的是 Claude reader 的 turn walk 在进行中回合尚无文本时把上一轮当成最后一轮跳过。不做客户端改动。

**方案**：turn walk 对每个真实 prompt 都保留一个 turn 条目（即使该 turn 还没有 assistant 文本）；选锚点时忽略空 turn。这样 `lastTurnIndex` 始终是真正的进行中回合，`running` 跳过它。保持无 prompt transcript 的既有行为；不改变空闲读取与 CodeBuddy/agy 的语义。

## Plan

1. **判据骨架先红**：在 `server/modules/providers/tests/claude-sessions.test.ts` 新增一个专用 fixture（例如 `writeRunningTurnWithoutTextTranscript`），复制现有两回合行后追加第三个 prompt 和 thinking / tool_use / tool_result，**不放 assistant text**；不改动既有 `writeMultiTurnTranscript` 的两回合语义。新增用例断言 `readAnchors(true)` 为 `['a2','a3']`、`readAnchors(false)` 为 `['a2','a3']`。在未改产品代码的树上运行，确认红态为 `['a2']`。
2. **修复 `collectClaudeForkAnchorUuids`**：把“只在有文本时 push”改成“每个 prompt 关闭一个 turn（含空 turn）并开启下一个”；EOF 时若见过 prompt 则 push 当前 turn（可为空），无 prompt 时保留原有“有文本才 push”的行为。选锚点时仍取每个 turn 的最后一个文本 uuid，空数组不产生锚点。
3. **正控制**：在第三个 prompt 后追加 `a4` assistant text，断言 `readAnchors(true)` 仍为 `['a2','a3']`，`readAnchors(false)` 为 `['a2','a3','a4']`，证明修复没有改变“运行中扣最后一轮”的语义。
4. **收尾**：运行 `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/claude-sessions.test.ts` 与 `npx tsc --noEmit -p server/tsconfig.json`；用立案时的真实 transcript 复核 `running` 锚点包含 `5c148e49…`；通过 `task_write` 写完成记录。

## AC

- [x] 红态先行：新增回归用例在未改产品代码的树上失败，实际 `readAnchors(true)` 为 `['a2']`（期望 `['a2','a3']`）；失败输出写入完成记录。
- [x] 修复后转绿：`npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/claude-sessions.test.ts` 退出码 0；新增用例断言 `readAnchors(true)` 为 `['a2','a3']`、`readAnchors(false)` 为 `['a2','a3']`。
- [x] 正控制：第三个 prompt 后追加 `a4` assistant text 后，同一命令仍退出码 0，且断言 `readAnchors(true)` 为 `['a2','a3']`、`readAnchors(false)` 为 `['a2','a3','a4']`。
- [x] 既有语义不变：同一文件既有的 `each turn ends with one fork anchor on its final assistant answer` 与 `a running session withholds the final turn's fork anchor, then restores it` 仍通过；`git diff` 未删除或弱化既有断言行。
- [x] 真实 transcript 读数：用 `/home/yale/.claude/projects/-data-home-yale-work-claudecodeui/efe3e17a-1ef7-4ea3-8d0e-1c846a4e89c5.jsonl` 调真实 `collectClaudeForkAnchorUuids(rows, true)`，输出包含 `5c148e49-f480-482b-8408-243f6a5ac42d`；命令与输出写入完成记录。
- [x] 工具链：`npx tsc --noEmit -p server/tsconfig.json` 退出码 0。

## DoD

真实落地：在真实服务实例（临时 `HOME` + 临时 `DATABASE_PATH`，真浏览器，非 jsdom）里打开一个正在进行 thinking/tool 阶段、且至少有一个已完成回合的会话，读取该会话历史时上一轮回答带有 `forkAnchorId`，页面上该回答出现 "Fork from here" 按钮，点击后新会话出现且源会话不受影响。若环境无法起一个同形状的实时会话，必须用立案时记录的真实 transcript（`efe3e17a-…jsonl`）完成服务端真实读数，并在完成记录里如实写明未在浏览器复现，不得声称看到了按钮。

## Touches

- server/modules/providers/list/claude/sessions/transcript.ts
- server/modules/providers/tests/claude-sessions.test.ts
- server/modules/providers/tests/provider-runtime-contract.test.ts
- tasks/gap-claude-fork-anchor-withheld-when-running-turn-has-no-text.md

## 完成记录

- **红态先行（2026-12-15）**：新增 fixture `writeRunningTurnWithoutTextTranscript`（两回合 + 第三个进行中 prompt + thinking / tool_use / tool_result，无 assistant text）与用例 `a running turn that has written no text is still the turn running withholds`。在**未改产品代码**的树上运行 `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/claude-sessions.test.ts`：`tests 34 / pass 33 / fail 1`，失败输出 `AssertionError: Expected values to be strictly deep-equal: actual: [ 'a2' ] / expected: [ 'a2', 'a3' ]`（`readAnchors(true)`），与立案读数一致。
- **修复后转绿**：同一命令 `tests 34 / pass 34 / fail 0`，退出码 0；新用例断言 `readAnchors(true) = ['a2','a3']`、`readAnchors(false) = ['a2','a3']`。
- **正控制**：`writeRunningTurnWithoutTextTranscript(tempRoot, { finalAnswerText: 'third answer' })`（第三个 prompt 后追加 `a4` assistant text），同一命令 `fail 0`；断言 `readAnchors(true) = ['a2','a3']`、`readAnchors(false) = ['a2','a3','a4']`。
- **既有语义不变**：既有 `each turn ends with one fork anchor on its final assistant answer` 与 `a running session withholds the final turn's fork anchor, then restores it` 仍通过；本任务对测试文件为纯新增（`git diff --numstat develop...HEAD` = `146 0`），未删除或弱化既有断言行。
- **真实 transcript 读数**（`/home/yale/.claude/projects/-data-home-yale-work-claudecodeui/efe3e17a-1ef7-4ea3-8d0e-1c846a4e89c5.jsonl`）：
  - 按立案时的 723 行前缀：`collectClaudeForkAnchorUuids(rows.slice(0,723), true)` = `["5c148e49-f480-482b-8408-243f6a5ac42d"]`，包含 `5c148e49-f480-482b-8408-243f6a5ac42d` = true（立案读数同前缀为 `[]`）；`(rows.slice(0,723), false)` 同为 `["5c148e49-f480-482b-8408-243f6a5ac42d"]`。
  - 读取时文件已增长到 1030 行：`(rows, true)` = `["5c148e49-f480-482b-8408-243f6a5ac42d","6bfa0313-3fa1-4fdc-9ad2-f4a0e8cc5bfb"]`；`(rows, false)` = 上述两个再加 `"649c70d0-89c7-407f-9e33-60b4774466e4"`。
  - 同文件经真实 `ClaudeSessionsProvider.fetchHistory(sessionId, { providerSessionId: sessionId, running: true })`（隔离临时 `DATABASE_PATH`，会话行指向该 transcript）：`["5c148e49-f480-482b-8408-243f6a5ac42d","6bfa0313-3fa1-4fdc-9ad2-f4a0e8cc5bfb"]`，包含 `5c148e49…` = true。
- **工具链**：`npx tsc --noEmit -p server/tsconfig.json` 退出码 0。
- **行预算（2026-12-15 续做轮）**：新增回归用例使 provider 测试语料在本分支实测 106215 行（+146），超过当时 pin 106069；先按 RECORDED CHANGE 重钉为 106_215 并在该文件注释里记录理由。随后合入 develop 中并行的 capability-lookup（基线 106,129）与 artifact-strategy（+165）两个兄弟任务，合并树实测为 106,440（106,129 + 165 + 146），最终 pin 重钉为 106_440；`server/modules/providers/tests/provider-runtime-contract.test.ts` 因此进入 Touches，only-shrinks 仍约束语料。
- **续做轮合并（2026-12-15）**：`git merge develop` 仅在 `provider-runtime-contract.test.ts` 的预算注释/常量处冲突；按语义并集保留本任务的 RECORDED CHANGE 与 develop 的 MERGE NOTE，并把预算钉到合并树实测值 106_440（该文件自身被测量排除）。冲突已 `git add` + `git commit --no-edit` 完成。复验：`claude-sessions.test.ts` 34/34、`provider-runtime-contract.test.ts` 10/10、`tsc --noEmit -p server/tsconfig.json` 退出码 0；真实 transcript `running(true)` 含 `5c148e49-f480-482b-8408-243f6a5ac42d`。`provider-models.service.test.ts` 的 codex 目录断言在本分支复现失败，但该文件与 develop 逐字节一致且不在本任务 delta 内，属 develop 基线红，非本任务引入。
- **DoD 落地说明（如实）**：**未在浏览器中复现**。环境无法起一个同形状的**实时**会话——进行中 thinking/tool 阶段依赖活的 CLI 进程，隔离实例没有该进程，`running` 无法为 true；按 DoD 允许的替代路径，用立案时记录的真实 transcript 完成了服务端真实读数（见上）。**未声称看到或点击页面上的 "Fork from here" 按钮**。
- **ADR-007 暗轴**：该轴仍暗,理由:本任务只改 turn-walk 的锚点选择逻辑与其回归测试，未改动模块/依赖图，无 L_G 读数。

## Blocker

**2026-12-15T07:10:14.851Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=merge-develop: Auto-merging server/modules/providers/tests/provider-runtime-contract.test.ts
CONFLICT (content): Merge conflict in server/modules/providers/tests/provider-runtime-contract.test.ts
Automatic merge failed; fix conflicts and then commit the result.
- run_id：wk-prod-anchor
- session_id：dd8556fa-4850-4933-a528-7c473a46e6a4
- 2026-12-15 续做轮已解除：冲突按语义并集解决并提交（见完成记录）。