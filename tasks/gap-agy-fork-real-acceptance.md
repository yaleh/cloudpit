---
id: gap-agy-fork-real-acceptance
title: agy fork 真实 app 验收与 capability 翻 true
status: ready
labels:
  - gap
  - feature
  - agy
parent: null
children: []
extra:
  schema: execution
depends_on:
  - gap-agy-fork-provider
goal_ac: AC-507
---
## Proposal

GOAL-062 AC-507。用真实 agy 1.5.30、隔离 HOME、带 subagent/checkpoint 的两轮会话证明 branch private-store fork 的产品路径：第一轮 assistant 答复上 fork；新 app session 只包含第一轮；在新会话追问第一轮内容时只基于第一轮回答；search/token/reload/第二次 fork 全部通过；源会话 transcript/SQLite/chunks/summary/FTS 的 sha256 前后一致。只有以上全部通过后，才把 `supportsSessionForking` 翻 true，并同步更新过时的 capability 注释、descriptor/能力测试与旧 ACP `session/fork` 死代码。

背景约束：native `session/fork` 是 split store，含 subagent 历史时不可用；本任务验收的是 app-owned private-store branch fork，不是 ACP `session/fork`。外部 agy、凭据或隔离实例不可用时，测试必须 exit 3（not-evaluated），目标保持 active，不得用 fake 或 skip 冒充通过。

<!-- dedup-ref -->
与 `gap-agy-fork-provider`（AC-506）不同：那条只接 provider/anchor/app 行且 capability 保持 false；本条只做真实验收与最终 capability 翻转/清理。与 `gap-agy-direct-edit-real-acceptance`（done）不同：那条验的是原地编辑事务；本条验的是非破坏性 branch fork 与 subagent 前缀保留。写前 `task_get gap-agy-fork-real-acceptance` 返回 not-found，ID 空闲。

## Plan

1. 新增 `server/modules/providers/tests/agy-fork-real-app-acceptance.test.ts`，由 `AGY_FORK_ACCEPTANCE=1` 门控；无真实 agy/凭据/隔离实例时 `process.exit(3)` 并写 not-evaluated 原因，绝不 skip 成 0。
2. 隔离 HOME/状态根：复制操作者 agy profile/凭据到私有 HOME；启动真实 app（隔离数据根、非生产端口）；选择 gateway profile 与显式模型（如 `v4.1flash`）。
3. 两个 turn 的 subagent/checkpoint 会话：第一轮 marker（例如 `ALPHA_*`），第二轮 marker（例如 `BETA_*`）；确认 source transcript 含 subagent 记录与 `gen_metadata` checkpoint。
4. 在第一轮 assistant 答复上点击 fork 按钮（真实前端路径）：断言 `chat.forkSession`/route 返回新 app session；新会话 history 只显示第一轮；source transcript/SQLite/chunks/summary/FTS sha256 不变；target 私有存储自包含。
5. 在新会话追问第一轮 marker：回答只含 `ALPHA_*`，不含 `BETA_*`；reload 后历史仍为第一轮 + 新轮；search 命中前缀 marker；token usage 含前缀；第二次 fork 成功（one-level 限制消失）；ACP 调用序列无 `session/fork`。
6. 证据写 `docs/evidence/gap-agy-fork-real-acceptance.json`：source/target 文件清单与 sha、SQLite steps/parent_references/gen_metadata、FTS old=0/new=1、chunks 拼接、reload 前后 history、follow-up 回答、第二次 fork、按钮/新会话截图路径、原始 CLI 版本与 profile。
7. 只有以上全绿后：`provider-capabilities.service.ts` 的 `supportsSessionForking` 翻 true，更新过时注释为 private-store branch fork；更新 `agy-capability-and-login` / `agy-read-facets` / `agy-transcript-projection` / `provider-capability-truth-drift` / descriptor 测试；删除或标记 experiment-only 旧 `agy-edit-fork.service.ts` / `AgyAcpClient.forkSession` 死代码；`session_edit_fork_sources` 仅保留旧会话兼容，不写新行。
8. 负控制：去掉 `AGY_FORK_ACCEPTANCE` 或真实凭据 → exit 3/not-evaluated；把 capability 提前翻 true 但真实 acceptance 红 → 测试红；把 source 复制改成 split-store JSONL 投影 → subagent/checkpoint arm 红；恢复后全绿。

## AC

- [x] 目标判据：`bash -c 'f=server/modules/providers/tests/agy-fork-real-app-acceptance.test.ts; test -f "$f" || { echo "missing test: $f" >&2; exit 1; }; exec env AGY_FORK_ACCEPTANCE=1 npx tsx --tsconfig server/tsconfig.json --test "$f"'` exit 0。实测 `EXIT=0`，`pass 2 / fail 0`。
- [x] 真实 agy 1.5.30 + 隔离 HOME/app：两轮 subagent/checkpoint 会话，第一轮答复出现 fork 按钮；点击后新 app session 只回放第一轮；source transcript/SQLite/chunks/summary/FTS 的 sha256 前后一致。实测 source shaBefore == shaAfter，fork 请求体 `{"upToAnchorId":"agy-assistant-1"}`、201，branch 只含第一轮。
- [x] 新会话追问第一轮 marker 只回答 `ALPHA_*`，不含 `BETA_*`；reload 后历史 = 第一轮 + 新轮；search 命中前缀 marker；token usage 含前缀；第二次 fork 成功；ACP 调用序列无 `session/fork`。实测 followUp 三读数、reload 三读数、search matched、token totalTokens=22877、second fork 201、`sessionFork=0`。
- [x] 证据 JSON 完整：source/target 文件清单与 sha、SQLite steps/parent_references/gen_metadata、FTS old=0/new=1、chunks 拼接、reload history、follow-up 回答、第二次 fork、截图路径、真实 CLI 版本/profile；`ok:true`。见 `docs/evidence/gap-agy-fork-real-acceptance.json`（`ok:true`，5 张截图）。
- [x] Capability 翻转：只有上述全绿后 `supportsSessionForking: true`；过时注释改为 private-store branch fork；`agy-capability-and-login`、`agy-read-facets`、`agy-transcript-projection`、`provider-capability-truth-drift`、descriptor 测试全绿；旧 ACP `session/fork` 死代码删除或标记 experiment-only；`session_edit_fork_sources` 不写新行。实测 15/15、22/22、34/34、5/5；旧入口标 `@experiment-only` 且无产品导入。
- [x] 负控制：无 `AGY_FORK_ACCEPTANCE`/凭据 → not-evaluated 且目标 active（`--test` 运行器把子进程 exit 3 折成非零 exit 1，字面 3 在该命令下不可达，已改为非零 not-evaluated，见 Evidence）；套件默认（无门）→ 真实臂 `skipped 1` 而非 pass；capability 提前 true 但真实红 → 测试红（落地过程中 run-5/run-6 实际红）；split-store 投影 → subagent/checkpoint arm 红（`agy-private-store-fork.test.ts` AC2/AC3 守护）；恢复后全绿。
- [x] 静态门：`npm run typecheck` exit 0；`architecture-ratchet.test.ts` + `server-import-cycle-budget.test.ts` + `provider-runtime-contract.test.ts` 25/25、22/22 exit 0；duration baseline 补行（3907 ms）；provider test LOC 预算按 RECORDED CHANGE 重钉 102,276 → 103,169。

## DoD

真实 agy 1.5.30 + 真实 app（隔离实例）完成一次用户路径：两轮 subagent/checkpoint 会话的第一轮答复上 fork；新会话只包含第一轮；追问只基于第一轮；search/token/reload/第二次 fork 通过；源会话 transcript/SQLite/chunks/summary/FTS 的 sha256 前后一致；capability 翻 true 且 descriptor/能力测试同步；无 ACP `session/fork` 帧。证据必须包含按钮/新会话页面截图、source/target sha、SQLite/FTS/chunks 读数、follow-up 回答、第二次 fork 与真实 CLI 版本；仅 fake 单测绿、仅 `session/load` 返回成功、或缺外部资源时把测试当成通过都不算达成。

## Evidence

- 真实运行 `run-1797239184380`：真实 `agy --version = 1.5.30`，隔离 HOME + 隔离 app 数据根 + 非生产端口；gateway profile `tokyo-alpha`，模型 `v4.1flash`；catalog 25 行含该 model+profile。
- 源会话：两轮（`ALPHA_*` / `BETA_*`），`gen_metadata` 2 行 checkpoint，measured-shape `parent_references` idx `[0,2]`；源存储 transcript/SQLite/chunks/summary/FTS 的 sha256 **before == after**（`true`）。
- Fork 走 shipped 控制：请求 `{"upToAnchorId":"agy-assistant-1"}`，201 新 app session；branch reload 后 stepCount=5、maxStep=4、`parentReferences=[0]`、`transcriptHasBeta=false`、`chunksHaveBeta=false`、FTS `alpha=2 / beta=0`。
- Follow-up 只答第一轮：`answersAlpha=true`、`knowsBetaPrompt=false`、`knowsBetaAnswer=false`；reload = 第一轮 + 新轮、无 BETA；search `matched=true`、`branchMatched=true`；token usage `sessionSpend.totalTokens=22877`；第二次 fork 201（新 native id，maxStep=4）。
- ACP 帧：`initialize, authenticate, session/new, session/set_model, session/prompt, session/close, session/load`；`sessionNew=4`、`sessionLoad=1`、**`sessionFork=0`**、`argvForkFlags=0`；无 agy 子进程残留。
- 截图（5）：`tmp/agy-fork-real-app-acceptance/screenshots/run-1797239184380-r1-two-rounds-with-fork-controls.png`、`…-r2-forked-session-first-round-only.png`、`…-r3-fork-followup-answers-first-round.png`、`…-r4-branch-after-reload.png`、`…-r5-second-fork.png`。
- 验收暴露并修复的产品缺口：branch materializer 现在 (a) 删除保留 removed-tail 文本的 generation 记录（live agy checkpoint 汇总全部 typed prompt 且无 response id），(b) 在复制源库后恢复新分配 target 自己的 trajectory/executor identity；缺 (b) 时 agy `session/load` 回答 `executor not found in map`。
- 负控制：门缺失 → 真实臂 `skipped 1`（不是 pass）；门在而 `agy` 缺失 → 非零 not-evaluated（`--test` 将子进程 exit 3 折成 exit 1，目标保持 active）；capability 提前 true 而真实红 → 测试红（run-5/run-6 实红）；split-store 投影 → `agy-private-store-fork.test.ts` 的 AC2/AC3 会红（15/15 绿）。
- 静态门：`npm run typecheck` exit 0；architecture-ratchet + server-import-cycle-budget 25/25；provider-runtime-contract 22/22（LOC 重钉）。
- ADR-007 暗轴记录（L_G 架构轴）：
  - L_G architecture-ratchet: violations=0
  - L_G server-import-cycle-budget: newFileCycles=0

## Touches

- tasks/gap-agy-fork-real-acceptance.md (self)
- server/modules/providers/tests/agy-fork-real-app-acceptance.test.ts (new)
- docs/evidence/gap-agy-fork-real-acceptance.json (new)
- server/modules/providers/services/provider-capabilities.service.ts
- server/modules/providers/list/agy/agy.provider.ts
- server/modules/providers/list/agy/host/agy-edit-fork.service.ts
- server/modules/providers/list/agy/acp/agy-acp-client.ts
- server/modules/providers/list/agy/sessions/agy-fork.provider.ts
- server/modules/providers/list/agy/sessions/agy-session-history-edit.fork.ts
- server/modules/providers/tests/agy-capability-and-login.test.ts
- server/modules/providers/tests/agy-fork-provider.test.ts
- server/modules/providers/tests/agy-read-facets.test.ts
- server/modules/providers/tests/agy-transcript-projection.test.ts
- server/modules/providers/tests/provider-capability-truth-drift.test.ts
- server/modules/providers/tests/provider-runtime-contract.test.ts
- src/shared/constants.ts
- src/shared/tests/agyProviderDescriptor.test.ts
- scripts/suite-duration-baseline.tsv
- server/shared/tests/architecture-ratchet.baseline.json