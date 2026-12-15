---
id: gap-ac185-empty-server-skips-user-echo-retire
title: AC-185 空历史会话重发仍画出两条同文用户行：computeMerged 在 serverMessages 为空时提前返回、跳过
  removeOptimisticUserEchoes，realtime 里已持久化的回声撤不回乐观行
status: ready
labels:
  - gap
  - defect
parent: null
children: []
extra:
  schema: execution
goal_ac: AC-185
---
## Proposal

### 本轮复验读数（直接测量，不是台账尾巴）

- 判据 `npx playwright test e2e/activity-dock-truthful.spec.ts -g "AC-185"` 在当前 HEAD（tree `24f0fb65076649bab417177721e1cbb938af759e` = 提交 `f3af61105`）连续三次 EXIT=1，红逐字落在 `e2e/activity-dock-truthful.spec.ts:1103`：`Error: the retried text is exactly one user row, never two` / `Expected: 1` / `Received: 2`；stdout `transcript.userRows=[2]`。
- 另外两半已经绿：`send.state.afterSend=send-failed`、`send.text.afterSend="Send failed · server not responding · The message was not sent. Your draft is still in the box — try again."`、`send.latency=929ms`；`draft.beforeSend` 与 `draft.afterSend` 逐字相等。⇒ AC 的「坞说出失败」「草稿不丢」仍成立，只有「重发不产生两条同文用户消息」这一半目前为假。

### 机制（本轮临时诊断逐字读数，诊断已还原）

在 `computeMerged` 入口加临时 `console.error` 后重跑（随后 `git checkout --` 还原，`git status` 干净）：

```
[diag-merge] serverN=0 realtimeN=1 ids=[{"id":"local_…","ts":"…26.809Z","role":"user","kind":"text"}]
send.state.afterSend=send-failed
[diag-merge] serverN=0 realtimeN=2 ids=[{"id":"local_…","ts":"…26.809Z",…},{"id":"4d29415f-…_text_0","ts":"…28.157Z","role":"user","kind":"text"}]
[diag-merge] … 后续每次合并 serverN 仍为 0
transcript.userRows=[2]
```

- 重发确实复用了同一条 optimistic 行（临时日志 `retry reuses {"id":"local_…","text":"…"}`），客户端只有一条 `local_…`；因此画面上两行是「optimistic local 行 + 服务端经 socket 推回的 persisted 回声 `<uuid>_text_0`」，与 `tasks/gap-activity-send-retry-duplicates-user-row.md` 诊断的形状相同。
- 但现在失配不在配对谓词，而在**调用点旁路**：`src/modules/chat-session/store/sessionStoreRows.ts` 的 `computeMerged` 在 `server.length === 0` 时直接 `return groupThinkingBursts(dedupeAdjacentAssistantEchoes(realtime))`，**根本不会走到下一行的 `removeOptimisticUserEchoes(server, realtime, serverWindowStart)`**。本次运行的 REST 历史页在重发回声到达时尚未落到 `slot.serverMessages`（读数 `serverN=0`，而 `/api/providers/sessions/.../messages` 实际返回了 1 条 seeded 用户行），于是已支持 realtime persisted 候选的退休谓词一次也没被调用。
- 探针（已还原）：只把该早退分支改成同样经过 `removeOptimisticUserEchoes(server, realtime, serverWindowStart)`，同一判据 `1 passed (14.5s)`、`transcript.userRows=[1]`、`send-failed` 与草稿读数不变。⇒ 根因就是这条早退。

### 为什么上一轮修复没有撑住

`gap-activity-send-retry-duplicates-user-row`（status done，2026-10-02）修的是**配对谓词**：让 `removeOptimisticUserEchoes` 除 REST 历史页外也在 realtime 的 persisted 行里找 echo，`claimedServerIds` 一对一。这段修复今天仍在、仍然正确。但 `e1bca1e28`（2026-12-13，`refactor(frontend): move chat/voice/workspace state into React-free owners`）把合并逻辑抽成 `computeMerged` 时，在退休步骤之前加了 `server.length === 0` 的提前返回。于是「会话的第一条持久消息」这一形状——历史页为空或尚未落下——直接跳过了上一轮修好的谓词。上一轮只保证了谓词正确，没有保证它一定被调用；本轮补调用点。

### 要做的事（最小、正面修复）

让 realtime-only 分支执行同一退休步骤，例如：
`if (server.length === 0) return groupThinkingBursts(dedupeAdjacentAssistantEchoes(removeOptimisticUserEchoes(server, realtime, serverWindowStart)));`
保持 `removeOptimisticUserEchoes` 的一对一语义（两次真实不同的同文发送、只有一条 persisted echo 时，第二条 local 行必须留存）。不得删/弱化判据里的 `toBe(1)`，不得用 CSS/视图层隐藏、按文本折叠、`skip`、`retries`、延长等待换绿。

<!-- dedup-ref --> 机制去重（本轮实测）：`grep -l '^goal_ac: *AC-185' tasks/*.md` 命中 `gap-ac185-fixture-workspace-missing-temporary-group` 与 `gap-activity-send-unreachable-draft-retry`，status 均 done；连同 `gap-activity-send-retry-duplicates-user-row`（done，无 goal_ac）在飞认领 AC-185 的为 0。`task-granularity-advice --touches src/modules/chat-session/store/sessionStoreRows.ts --touches src/modules/chat/tests/sessionMessageReconciliation.test.ts --json` ⇒ `peers: []`、`mentions: []` ⇒ separate。与 done 的 `gap-activity-send-retry-duplicates-user-row` 不是重复：它修配对谓词（realtime 候选），本条修 `computeMerged` 的提前返回旁路；两者是「谓词正确」与「谓词被调用」的不同机制。

## Plan

1. **红态复现。** 跑 `npx playwright test e2e/activity-dock-truthful.spec.ts -g "AC-185"`，确认 EXIT=1、`transcript.userRows=[2]`、红落在 `:1103`，并保留 `send.state.afterSend=send-failed` 与草稿相等的读数，证明红只在重复行这一半。
2. **调用点修复。** 在 `src/modules/chat-session/store/sessionStoreRows.ts` 的 `computeMerged` 里，让 `server.length === 0` 分支也调用 `removeOptimisticUserEchoes(server, realtime, serverWindowStart)` 后再折叠相邻 assistant 回声；不改变 `removeOptimisticUserEchoes` 的配对规则，不新增文件、保持该文件行数不变（一行替换，不触发 lineBudget 增长）。
3. **单元判据。** 在 `src/modules/chat/tests/sessionMessageReconciliation.test.ts` 增一条空历史形状：`serverMessages=[]`、`realtime` 含一条 `local_…` 乐观行与一条同文 `persisted` 回声 ⇒ 结果只剩 persisted 行。同文件保留/补一条**一对一正控制**：两条真实不同时刻的同文 local 发送、只有一条 persisted echo ⇒ 未配对的那条 local 行必须留存。用真实函数而不是重写谓词。
4. **正控制承重（必须红）。** 临时恢复 `server.length === 0` 的旧早退（或让该分支不调用退休）⇒ 同一判据 EXIT=1、`transcript.userRows=[2]`、`:1103` 红；逐字登记变异 diff、失败行、退出码，随后 `git checkout -- <file>` 还原并复跑绿。
5. **AC 题面假形态仍要红。** 按 AC 记录复核：(i) 发送时保留本地打标（仍在发送前调 `onSessionProcessing`）⇒ 5 秒内 `data-activity-state` 读到回合进行中，判据必须红；(ii) 发送失败后清空草稿 ⇒ `draft.afterSend` 读数必须红。逐条登记变异、失败行与恢复，证明判据没有因为本次修复变成恒真。
6. **不弱化与静态门。** 判据里的 `expect(userRows, 'the retried text is exactly one user row, never two').toBe(1);` 逐字仍在（`grep -c` = 1，diff 无删除）；无 `test.skip`/`retries`/CSS 隐藏；`npm run typecheck`、`npm run lint` 退出 0；`npx vitest run src/modules/chat/tests/sessionMessageReconciliation.test.ts` 退出 0；最终 `git diff --name-only $(git merge-base develop HEAD)` 只落在 Touches。

## AC

- [ ] AC1 判据绿（承重）：`npx playwright test e2e/activity-dock-truthful.spec.ts -g "AC-185"` 退出 0，输出含 `1 passed`、`send.state.afterSend=send-failed`、`transcript.userRows=[1]`；`draft.beforeSend` 与 `draft.afterSend` 两行值逐字相等，`send.latency=` ≤ 5000，`send.wall=` ≤ 20000。记录完整命令与读数。
- [ ] AC2 单元判据：`npx vitest run src/modules/chat/tests/sessionMessageReconciliation.test.ts` 退出 0，且含一条 `serverMessages=[]` + realtime persisted 回声的形状（local 行被退休）与一条一对一正控制（两条真实同文 local、只有一条 echo ⇒ 第二条留存）；记录用例名与通过数。
- [ ] AC3 正控制承重（必须红）：临时恢复 `computeMerged` 的旧 `server.length === 0` 早退（或跳过退休调用）后，同一判据 EXIT=1、`transcript.userRows=[2]`、红逐字落在 `:1103` 的 `Expected: 1 / Received: 2`；逐字登记变异 diff、失败行、退出码，`git checkout --` 还原后复跑绿、`git status` 无残留。
- [ ] AC4 题面假形态（承重）：(i) 临时保留发送时的本地打标 ⇒ 5 秒内坞读到回合进行中，判据红；(ii) 临时在发送失败后清空草稿 ⇒ 草稿读数红。逐条记录变异 diff、失败行与恢复，证明判据仍能识别这两个假形态。
- [ ] AC5 判定面未弱化：`grep -c "expect(userRows, 'the retried text is exactly one user row, never two').toBe(1);" e2e/activity-dock-truthful.spec.ts` = 1，`git diff develop -- e2e/activity-dock-truthful.spec.ts | grep -c '^-.*toBe(1)'` = 0；新增行不含 `retries|repeat-each|test\.skip|test\.only`，产品断言零删除。
- [ ] AC6 静态门与写面：`npm run typecheck` 与 `npm run lint` 均退出 0；`git diff --name-only $(git merge-base develop HEAD)` 只含 `## Touches` 列出的文件（新增文件用 ASCII `(new)`）；`src/modules/chat-session/store/sessionStoreRows.ts` 行数不增（一行替换），不新增非测试文件。

## Notes

（执行者填写：红态与绿态读数、变异与恢复证据、单元用例名、行数核对。）

## DoD

判据在真实浏览器 + 真实 webServer + debug-agent 播种的会话里整条跑绿：`npx playwright test e2e/activity-dock-truthful.spec.ts -g "AC-185"` 退出 0、`1 passed`，且三条产品读数（坞 `send-failed` 且非回合中、草稿逐字仍在、重发后该文本的用户行恰好一条）来自真实 UI 读数而不是 stub；空历史会话的重发形状由生产代码里的合并投影修复，而不是视图隐藏或判据放宽。完成记录须写明：上一轮 `gap-activity-send-retry-duplicates-user-row` 修好的配对谓词仍在，本次回归是 `e1bca1e28` 抽出的 `computeMerged` 在 `serverMessages` 为空时跳过该谓词；并登记正控制与题面假形态的逐字红读数。若判据在净检出上仍稳定红（即修复后仍为产品面假），停手上报置 `needs-human`，不得把假绿写成完成。

## Touches

- src/modules/chat-session/store/sessionStoreRows.ts
- src/modules/chat/tests/sessionMessageReconciliation.test.ts
- tasks/gap-ac185-empty-server-skips-user-echo-retire.md