---
id: gap-discussion-lane-real-entry-anchor
title: 讨论 lane 入口在真实应用中不可达：assistant 行只有 forkAnchorId、无
  transcriptAnchorId，AC-478 人工验收无对象
status: needs-human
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

- [x] AC1 `npx vitest run src/modules/discussions/tests/discussionLaneEntryRealProvider.test.tsx` 退出码 0，tests>0、fail=0；用例的行来自真实 provider 归一化（assistant 行带 `forkAnchorId`、不带 `transcriptAnchorId`），断言真实 `MessageComponent` 渲染出 `[data-action="start-discussion"]` 且锚等于回复行 uuid。
- [x] AC2 负控：把 `discussionAnchorId` 改回读 assistant 行的 `transcriptAnchorId`（或移除入口渲染）时 AC1 必须红；记录两臂输出。
- [x] AC3 `npx vitest run src/modules/discussions/tests/discussionLaneWiring.test.tsx` 退出码 0；其 assistant 夹具已改为真实形状（仅 `forkAnchorId`），不再依赖生产不存在的 `transcriptAnchorId`。
- [x] AC4 在 goal/GOAL-057 worktree 真跑 `node scripts/verify-discussion-lane-acceptance.mjs --worktree . --out tmp/discussion-acceptance --json` 退出码 0，记录 `laneEntryVisible: true` 与 `discussionCreated: true`；`docs/evidence/discussion-lane-candidate.json` 的 `candidateSha` 等于本次提交、`buildSha` 与 `/health` 一致；记录与截图含真实浏览器证据。
- [x] AC5 `npm run typecheck`、`npm run lint` 退出码 0；`git diff --name-only goal/GOAL-057...HEAD` 只含本任务 Touches 的路径（goal 分支既有落地不计）。
- [ ] AC6 用户实际使用候选并通过后，由用户本人写入 `docs/evidence/discussion-lane-human-acceptance.json`（`approved: true`、40 位十六进制 `candidateSha`、非空 `approvedBy`）；该记录由用户裁定，执行者只提供候选、URL、测试账号与读数，不预填、不代写。

## DoD

- [x] 真实应用可达：goal 分支候选上，一条已结束回合的 assistant 回复渲染讨论入口；真实浏览器点击后 fork 出只读讨论并导航到它，而不是仅有 vitest 假形状。
- [x] 锚是真实 transcript 行 id（服务端 `ANCHOR_ROW_TYPES` 接受、fork 按它切），`transcriptAnchorId` 仍只属于 user 行，编辑/outline/aroundId 的语义未被移动。
- [x] 候选记录以本次提交重建，candidate SHA 与 buildSha 绑定；改动集合与 Touches 一致。
- [x] 机械工作完成后任务 park needs-human，等待 AC6 的用户裁定；在此之前不翻 done、不申请合回 develop。

## 执行记录（证据）

**AC1（正臂）** — `npx vitest run src/modules/discussions/tests/discussionLaneEntryRealProvider.test.tsx`：

```
✓ src/modules/discussions/tests/discussionLaneEntryRealProvider.test.tsx (2 tests) 693ms
Test Files  1 passed (1)
     Tests  2 passed (2)
```

用例 1 的行来自 `ClaudeSessionsProvider.fetchHistory`（tsx 子进程读 fixture JSONL）：user 行 `transcriptAnchorId=<prompt uuid>`、无 `forkAnchorId`；assistant 行 `forkAnchorId=<reply uuid>`、`transcriptAnchorId === undefined`。用例 2 把该 `NormalizedMessage[]` 经 shipped `normalizedToChatMessages` 转成 `ChatMessage[]`，挂载 shipped `MessageComponent`，断言 `button[data-action="start-discussion"]` 存在、点击后 `startDiscussion` 收到 reply uuid（且不等于 user uuid）。

**AC2（负控臂）** — 把 `discussionAnchorId` 改回 `message.transcriptAnchorId ?? null` 后同一命令：

```
× the real MessageComponent renders the discussion entry on that reply, anchored at its uuid
AssertionError: the assistant answer must offer the discussion entry; DOM: <div data-message-timestamp="…" data-message-style="assistant" …>
  Expected: true
  Received: null
Test Files  1 failed (1)
     Tests  1 failed | 1 passed (2)
```

改回 `forkAnchorId` 后两臂全绿（上面 AC1 的读数）。

**AC3** — `npx vitest run src/modules/discussions/tests/discussionLaneWiring.test.tsx` → `3 passed`；`ANSWER_ROW` 现在只带 `forkAnchorId: ANSWER_ANCHOR`（`PROMPT_ROW` 仍带 user 行真实的 `transcriptAnchorId`）。

**AC4** — 探针在 goal/GOAL-057 worktree 真跑（真实 systemd 隔离实例 + 真实 Chromium；探针本身修掉一处真 bug：`page.waitForFunction` 的字符串形式按表达式求值、不绑定实参，导致 `discussionCreated` 在导航前就被记为 false，见 `scripts/verify-discussion-lane-acceptance.mjs` 的 `waitForUrlChange`）：

```json
{"ok":true,"real":true,"candidateSha":"c356131d81178cb8e2868c6295f6e4b4705ea91e","goalRef":"goal/GOAL-057",
 "unit":"cloudpit-acceptance-cf7ad7ec784187b5","url":"http://127.0.0.1:19419","port":19419,
 "buildSha":"c356131d81178cb8e2868c6295f6e4b4705ea91e","laneEntryVisible":true,"discussionCreated":true,
 "discussionUrl":"http://127.0.0.1:19419/session/94e6c286-e273-4a2c-820a-179b43dffeee",
 "screenshots":["docs/evidence/discussion-lane-candidate/login.png","docs/evidence/discussion-lane-candidate/session.png","docs/evidence/discussion-lane-candidate/discussion-created.png"],
 "contentSha256":"50a73973b589060e4f90320c60e27a97ba9370fbe85148f3724cff6c903c70cf","stopped":true}
```

记录自检：`instance.buildSha == instance.health.buildSha == candidate.sha == c356131d8…`；`candidate.clean == true`；探针停实例后 residual 全 0；`docs/evidence/discussion-lane-human-acceptance.json` 仍不存在（执行者未创建）。

**AC5** — `npm run typecheck` → exit 0（tsconfig + server/tsconfig + scripts/tsconfig）；`npm run lint` → exit 0（0 error）；anti-drift Touches → `ANTI-DRIFT OK … 10 actual file(s), all within declared Touches (14 glob(s))`；`git diff --name-only goal/GOAL-057...HEAD` 只含：`docs/evidence/discussion-lane-candidate{,.json,/session.png,/discussion-created.png}`、`scripts/verify-discussion-lane-acceptance.mjs`、`src/modules/chat/index.ts`、`src/modules/chat/transcript/MessageComponent.tsx`、`src/modules/discussions/tests/discussionLaneEntryRealProvider.test.tsx`、`src/modules/discussions/tests/discussionLaneWiring.test.tsx`、`tasks/gap-discussion-lane-real-entry-anchor.md`。合并 develop 后复跑 typecheck / lint / 两条判据 / `frontend-import-cycle-budget`（15 pass, 0 fail）全绿。

- L_G archguard: cycles=0 entities=1532 relations=7197 (scope=src, `archguard query --scope src --cycles` -> "No dependency cycles detected")

**AC6（未完成，park needs-human）** — 机械工作已交付候选；人工通过记录必须由用户实际使用后写入。⛔ 注意：候选点击入口后**确实**创建讨论并导航到 `/session/<discussionSessionId>`，但该讨论会话没有 `sessions` 行（`POST /api/discussions` 只写讨论记录与 fork transcript，不注册 app 会话；`discussion-lane.service.ts` 的 `startOrResume` 也没有 HTTP 入口），所以聊天面板落空（侧栏 Discussions 集合可见）。入口与创建是真实可达的；「打开讨论能看到只读对话」属于讨论 lane 的会话装配（read-only launch 接线）另一机制，超出本任务 Touches，需另立任务或由用户裁定是否接受当前候选。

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

## Needs-Human

**2026-11-30 — 机械工作已完成，park needs-human 等待 AC6 的人工裁定（执行者不得代写）**

- 交付物：候选在 goal/GOAL-057 上 `laneEntryVisible: true`、`discussionCreated: true`（candidate SHA `c356131d81178cb8e2868c6295f6e4b4705ea91e`，buildSha 与 `/health` 一致），记录与截图在 `docs/evidence/discussion-lane-candidate{,.json,/login.png,/session.png,/discussion-created.png}`；入口实现为 `MessageComponent` 的 `discussionAnchorId = message.type === 'assistant' && !message.isThinking ? message.forkAnchorId ?? null : null`。
- 未勾项：仅 AC6。其记录 `docs/evidence/discussion-lane-human-acceptance.json` 必须由用户实际使用候选后本人写入（`approved: true`、40 位十六进制 `candidateSha`、非空 `approvedBy`）；执行者不预填、不代写，也不自行追加「（待外部）」。
- 人工裁定步骤：1) 在候选上运行 `node scripts/verify-discussion-lane-acceptance.mjs --worktree <本工作树> --out tmp/discussion-acceptance --keep-running` 保留隔离实例；2) 用夹具测试账号登录，打开 fixture 会话，点击 assistant 回复上的「开始讨论」；3) 若接受，本人写入 `docs/evidence/discussion-lane-human-acceptance.json`，再把本任务 promote 回 ready 以走落地流程；4) 若还要求「打开讨论能看到只读对话」，那属于讨论 lane 的会话装配（read-only launch 接线）另一机制，超出本任务 Touches，需另立任务裁定。
- 已知限制（如实记录）：点击入口确实创建讨论并导航到 `/session/<discussionSessionId>`，但该讨论会话没有 `sessions` 行（`POST /api/discussions` 只写讨论记录与 fork transcript，不注册 app 会话），聊天面板为空，侧栏 Discussions 集合可见。

### 本轮（2026-11-30，合并 develop 后）复验读数

合并 `develop`（`c9e97aac5`）进工作树（merge commit `9b996ba5`）后在合并树上逐条复验；`git diff --stat c356131d8..HEAD` 只有 `docs/evidence/*` 与 `tasks/*`，产品代码与候选生成时逐字相同。

- AC1（正臂）：`npx vitest run src/modules/discussions/tests/discussionLaneEntryRealProvider.test.tsx src/modules/discussions/tests/discussionLaneWiring.test.tsx` → `Test Files 2 passed (2)` / `Tests 5 passed (5)`，exit 0。
- AC2（负控）：把 `discussionAnchorId` 改回 `message.transcriptAnchorId ?? null` 后 `npx vitest run src/modules/discussions/tests/discussionLaneEntryRealProvider.test.tsx` → `Tests 1 failed | 1 passed (2)`（`the assistant answer must offer the discussion entry`）；随后 `git checkout --` 还原，文件与还原前逐字相同。
- AC3：同上合并运行，`discussionLaneWiring.test.tsx` 3 passed（assistant 夹具只带 `forkAnchorId`）。
- AC5：`npm run typecheck` exit 0；`npm run lint` exit 0（仅既有 warning）；anti-drift `ANTI-DRIFT OK … 10 actual file(s), all within declared Touches (14 glob(s))`；`git diff --name-only goal/GOAL-057...HEAD` 仍只含本任务 Touches 路径（10 个文件）。
- AC4 本轮未重跑探针：产品代码自候选提交 `c356131d8` 起未变（上面 diff 只有文档与任务文件），记录中的 candidateSha / buildSha 绑定仍对应同一份构建产物。
- L_G archguard: cycles=0 entities=1532 relations=7197

## Blocker

**2026-11-29T18:33:28.243Z — worker 未落地（exited-not-landed）**

- 未落地原因：AC 未全勾（checked 9/10，剩余未勾 1）——续做只需验证并勾选 AC
- run_id：wk-prod-anchor
- session_id：ba0d4b88-2ef3-40c2-bd9d-1e34a8ff7cc4
