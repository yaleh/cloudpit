---
id: gap-discussion-lane-real-entry-anchor
title: 讨论 lane 入口在真实应用中不可达：assistant 行只有 forkAnchorId、无
  transcriptAnchorId，AC-478 人工验收无对象
status: ready
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
goal_ac: AC-478
---
## Proposal

AC-478（人工验收记录）仍为红：`quay goal gate AC-478 --dry-run` 在判据 worktree `/data/home/yale/work/claudecodeui-worktrees/goal-GOAL-057` 返回 `verdict: fail`，reason `missing or unreadable docs/evidence/discussion-lane-human-acceptance.json`；`payload.treeSha = 22a7b7b4…` 与 `goal/GOAL-057^{tree}`（goal tip `414dc8ff4`）逐字相同 ⇒ 不是陈旧评测树，记录确实不存在（`ls` ENOENT）。记录不存在的根因不是用户尚未验收，而是**候选在真实应用里没有入口可实际使用**。

### 为什么此前的修法没有成立

- `gap-discussion-lane-app-integration`（goal_ac AC-480，done）的 wiring 测试虽然挂载了真实组件树，却 `vi.mock` 了 `@/modules/chat-session/hooks/useChatSessionState`，直接喂入手写的 `ANSWER_ROW`：它给 **assistant** 行塞了 `transcriptAnchorId: 'a2-uuid'`（`src/modules/discussions/tests/discussionLaneWiring.test.tsx`）。真实 Claude provider 从不产生这个形状，所以测试是绿的，产品入口却不存在。
- 真实 provider 只在 **user** 行盖 `transcriptAnchorId`（`server/modules/providers/list/claude/claude-sessions.provider.ts` 的 `normalizeMessage`）；assistant 行只在回合末尾的文本行盖 `forkAnchorId`（同文件 `fetchHistory` 经 `collectClaudeForkAnchorUuids` 写入；Codex 侧 `codex-sessions.provider.ts` 同样写 `forkAnchorId`）。
- `src/modules/chat/transcript/MessageComponent.tsx` 的 `discussionAnchorId` 对 assistant（非 thinking）行读的是 `message.transcriptAnchorId`，生产中恒为 null ⇒ `data-action="start-discussion"` 按钮从不渲染。
- 人工验收探针的真实 Chromium 读数因此是 `laneEntryVisible: false`（`docs/evidence/discussion-lane-candidate.md`），用户没有任何入口可实际使用；`docs/evidence/discussion-lane-human-acceptance.json` 不可能由用户写出，AC-478 恒红。

### 修法

讨论入口必须以 provider 真正盖在 assistant 回复上、且服务端锚点校验接受的 transcript 行 id 为锚。`forkAnchorId` 就是「从这条回答分支」应切在的行 id：Claude 是回合末尾 assistant 行的 `uuid`，Codex 是 turnId；服务端 `discussion-lane.service.ts` 的 `ANCHOR_ROW_TYPES = ['user','assistant']` 接受它，fork 也按它切。最小修法是让 `MessageComponent` 的 `discussionAnchorId` 改读 `message.forkAnchorId`；不要把职责塞回 `transcriptAnchorId`（它被编辑/outline/aroundId 共用，且刻意只属于 user 行）。若发现 `forkAnchorId` 不足以表达「每条 assistant 回复都可讨论」，可在 `NormalizedMessage` 上新增一个专门的 assistant 回复锚字段并同步 provider 与 `useChatMessages`，但锚必须是真实 transcript 行 id，绝不是合成 id。

修好后重跑验收探针，产出一个入口真实可达、可实际创建只读讨论的候选，供用户人工使用并写出 AC-478 记录。<!-- dedup-ref --> 相关任务：`gap-discussion-lane-app-integration`（done，接线但用了生产不存在的假形状）与 `gap-discussion-lane-acceptance-package`（done，候选探针已如实记录 `laneEntryVisible=false`）；两者都未修真实 provider 的 assistant 锚。以本任务 Touches 运行 granularity advice，`peers: []`、`mentions: []`，无共享 Touches 的在飞任务。

## Plan

1. 修真实入口锚：`MessageComponent` 的 `discussionAnchorId` 在 assistant（非 thinking）行读取 provider 真实盖的回复锚（首选 `forkAnchorId`）；`data-action="start-discussion"` 因此在真实 transcript 上出现。
2. 把 `discussionLaneWiring.test.tsx` 的 assistant 夹具改成真实形状（只有 `forkAnchorId`、无 `transcriptAnchorId`），并新增 `discussionLaneEntryRealProvider.test.tsx`：行来源是真实 provider 对 fixture JSONL 的归一化结果（`fetchHistory` 产物），喂给真实 `MessageComponent`，断言入口出现且锚等于回复行 uuid；负控：把锚改回读 assistant 行的 `transcriptAnchorId` 时必须红。
3. 在 goal/GOAL-057 worktree 真跑 `node scripts/verify-discussion-lane-acceptance.mjs --worktree . --out tmp/discussion-acceptance --json`，重新生成候选记录与截图；要求 `laneEntryVisible: true`、`discussionCreated: true`，candidate SHA 绑定本次提交、`/health` buildSha 一致。
4. `npm run typecheck`、`npm run lint`、anti-drift（merge target goal/GOAL-057）。
5. 用户实际使用候选并通过后，由用户本人写入 `docs/evidence/discussion-lane-human-acceptance.json`（AC6）；执行者在机械工作完成后 park needs-human，不预填、不代写。

## AC

- [ ] AC1 `npx vitest run src/modules/discussions/tests/discussionLaneEntryRealProvider.test.tsx` 退出码 0，tests>0、fail=0；用例的行来自真实 provider 归一化（assistant 行带 `forkAnchorId`、不带 `transcriptAnchorId`），断言真实 `MessageComponent` 渲染出 `[data-action="start-discussion"]` 且锚等于回复行 uuid。
- [ ] AC2 负控：把 `discussionAnchorId` 改回读 assistant 行的 `transcriptAnchorId`（或移除入口渲染）时 AC1 必须红；记录两臂输出。
- [ ] AC3 `npx vitest run src/modules/discussions/tests/discussionLaneWiring.test.tsx` 退出码 0；其 assistant 夹具已改为真实形状（仅 `forkAnchorId`），不再依赖生产不存在的 `transcriptAnchorId`。
- [ ] AC4 在 goal/GOAL-057 worktree 真跑 `node scripts/verify-discussion-lane-acceptance.mjs --worktree . --out tmp/discussion-acceptance --json` 退出码 0，记录 `laneEntryVisible: true` 与 `discussionCreated: true`；`docs/evidence/discussion-lane-candidate.json` 的 `candidateSha` 等于本次提交、`buildSha` 与 `/health` 一致；记录与截图含真实浏览器证据。
- [ ] AC5 `npm run typecheck`、`npm run lint` 退出码 0；`git diff --name-only goal/GOAL-057...HEAD` 只含本任务 Touches 的路径（goal 分支既有落地不计）。
- [ ] AC6 用户实际使用候选并通过后，由用户本人写入 `docs/evidence/discussion-lane-human-acceptance.json`（`approved: true`、40 位十六进制 `candidateSha`、非空 `approvedBy`）；该记录由用户裁定，执行者只提供候选、URL、测试账号与读数，不预填、不代写。

## DoD

- [ ] 真实应用可达：goal 分支候选上，一条已结束回合的 assistant 回复渲染讨论入口；真实浏览器点击后 fork 出只读讨论并导航到它，而不是仅有 vitest 假形状。
- [ ] 锚是真实 transcript 行 id（服务端 `ANCHOR_ROW_TYPES` 接受、fork 按它切），`transcriptAnchorId` 仍只属于 user 行，编辑/outline/aroundId 的语义未被移动。
- [ ] 候选记录以本次提交重建，candidate SHA 与 buildSha 绑定；改动集合与 Touches 一致。
- [ ] 机械工作完成后任务 park needs-human，等待 AC6 的用户裁定；在此之前不翻 done、不申请合回 develop。

## Touches

- src/modules/chat/transcript/MessageComponent.tsx
- src/modules/chat/index.ts (barrel export so the criterion can mount the real row component instead of a copy)
- src/modules/chat-session/hooks/useChatMessages.ts (only if a dedicated assistant reply-anchor field is chosen)
- server/shared/types/provider-launch.ts (only if a dedicated assistant reply-anchor field is chosen)
- server/modules/providers/list/claude/claude-sessions.provider.ts (only if a dedicated assistant reply-anchor field is chosen)
- src/modules/discussions/tests/discussionLaneWiring.test.tsx (new)
- src/modules/discussions/tests/discussionLaneEntryRealProvider.test.tsx (new)
- scripts/verify-discussion-lane-acceptance.mjs (new)
- docs/evidence/discussion-lane-candidate.md (new)
- docs/evidence/discussion-lane-candidate.json (new)
- docs/evidence/discussion-lane-candidate/login.png (new)
- docs/evidence/discussion-lane-candidate/session.png (new)
- docs/evidence/discussion-lane-candidate/discussion-created.png (new)
- tasks/gap-discussion-lane-real-entry-anchor.md
