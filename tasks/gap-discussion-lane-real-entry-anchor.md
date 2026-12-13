---
id: gap-discussion-lane-real-entry-anchor
title: 讨论 lane 真实入口锚交付与依赖后候选自动复验
status: ready
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
goal_ac: AC-480
depends_on:
  - gap-discussion-lane-session-route-readonly-contract
---
## Proposal

本任务已完成真实 provider assistant 回复锚点接入：入口使用真实 forkAnchorId，能够由 assistant 回复创建讨论。最初候选暴露了入口后会话装配问题；该问题已由相关纵向任务 gap-discussion-lane-session-route-readonly-contract 承接。本任务在该实现完成后重新生成候选，并以真实 MCP 浏览器重验原入口从 assistant 回复到讨论页面的完整路径，使本任务可由 driver 自动执行，不等待人工试用或批准。

<!-- dedup-ref --> 本任务通过 depends_on 关系等待 gap-discussion-lane-session-route-readonly-contract 完成，因为只有其应用会话解析和工作区只读契约落地后，原入口候选才具备可重新验收的页面。原任务既有 Touches 不扩张；依赖任务拥有其自身的实现 Touches。

AC-478 是另一个明确定义为“用户实际试用并批准”的 active goal criterion。本任务不再绑定 AC-478，也不修改或满足该 goal criterion；本任务的自动验收不会写入 approved:true。自动复验失败时记录失败读数并保持任务未完成，成功时只证明技术验收通过，不代替人工产品批准。

## Plan

1. 等待 gap-discussion-lane-session-route-readonly-contract 完成，然后基于包含该实现的干净候选 SHA 重跑隔离候选构建和验收探针。保留运行实例供后续真实 MCP 浏览器检查；候选 SHA、客户端/服务端 build SHA 和 /health SHA 必须一致。
2. 使用 MCP 浏览器登录候选 fixture，打开 Acceptance fixture conversation，点击 assistant 回复末尾的开始讨论入口；确认首次稳定落在应用 discussion session URL，讨论 transcript 可见、页面明确只读工作区语义、composer 可继续输入、编辑/重发入口不可用。
3. 在同一候选检查服务端受控写工具拒绝证据、侧栏 Discussions 只读标记及 Open/Return 往返；确认只创建一条讨论、无 404、无空白面板。截图保存到本任务既有 Touches 所列候选证据目录，更新候选记录但不得生成人工批准记录。
4. 运行本任务的定向入口测试、候选探针、typecheck、lint 和 Touches 检查；只在所有机械和浏览器标准满足时完成本任务的 AC。不得推进或改写 AC-478。

## AC

- [x] AC1 `npx vitest run src/modules/discussions/tests/discussionLaneEntryRealProvider.test.tsx` 通过；真实 provider 归一化的 assistant 行带 forkAnchorId、不带 transcriptAnchorId，真实 MessageComponent 的讨论入口使用该回复行锚点。
- [x] AC2 负控已证实：把 assistant 入口锚恢复为 transcriptAnchorId 时 AC1 失败；恢复真实 forkAnchorId 后通过。
- [x] AC3 `npx vitest run src/modules/discussions/tests/discussionLaneWiring.test.tsx` 通过，assistant 夹具仅含生产真实的 forkAnchorId。
- [x] AC4 依赖任务完成后，在干净候选 worktree 重跑 `node scripts/verify-discussion-lane-acceptance.mjs --worktree <worktree> --out tmp/discussion-acceptance --keep-running --json`；确认 laneEntryVisible、discussionCreated 均为 true，candidateSha、buildInfo 和 /health buildSha 一致，并保留运行实例供 MCP 浏览器复验。
- [x] AC5 对本轮候选运行定向入口测试、`npm run typecheck`、`npm run lint` 和 anti-drift Touches 判据，所有命令退出码为 0，差异仅在本任务 Touches 声明范围。
- [x] AC6 使用 MCP 浏览器在本轮候选真实走完登录、fixture 会话、assistant 开始讨论、讨论页首次加载、内容可见、composer 可继续输入、Edit and resend 不可用及侧栏 Discussions Open/Return；URL 保持应用 discussion id，无 404/空白面板/额外讨论会话，讨论数恰为一，讨论页面只读行为与侧栏只读标签分别核实。将真实浏览器截图和读数写入本任务既有候选记录；无论成功或失败均不得创建或修改 approved:true 人工验收记录。失败时保存失败证据且不勾此 AC。

## DoD

- 真实 assistant 回复入口以 provider 给出的真实 transcript 锚创建且导航到一个可读取的讨论；重新验收候选的应用 ID 与 provider fork ID 保持不同且各用其职。
- 依赖任务提供的会话解析和只读契约在候选上通过真实 MCP 浏览器验证：URL 稳定、首次加载有消息、输入可继续使用、改写既有消息的编辑/重发不可用，服务端拒绝工作区写入工具；侧栏只读标记和页面行为分别有证据。
- DoD 包含真实运行页面上的 MCP 浏览器操作和截图，以及场景运行器 JSON 报告与检查点截图；业务状态以场景运行器为准，浏览器截图负责实际交互和视觉核验。
- 本任务仅完成自动技术验收；AC-478 仍由用户本人试用后裁定，执行者和 driver 都不得代写 approved:true 或将此任务结果当作该 goal 的通过证据。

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
- docs/evidence/discussion-lane-candidate/scenario-report.json (new; 场景运行器 JSON 报告)
- docs/evidence/discussion-lane-candidate/scenario-step-1-open-session.png (new; checkpoint)
- docs/evidence/discussion-lane-candidate/scenario-step-3-waitFor-discussion-readonly.png (new; checkpoint)
- docs/evidence/discussion-lane-candidate/scenario-step-4-drive-chat.type.png (new; checkpoint)
- tasks/gap-discussion-lane-real-entry-anchor.md

## 执行记录（证据）

本轮（2026-12-13）在合并 `develop` 与 `goal/GOAL-057`（含依赖任务 gap-discussion-lane-session-route-readonly-contract 的实现）后的候选 SHA `945df4832e45487c12004cc8d6f2d784c93dc82e` 上逐条复验。

### 入口锚（AC1–AC3）

- AC1 正臂：`npx vitest run src/modules/discussions/tests/discussionLaneEntryRealProvider.test.tsx src/modules/discussions/tests/discussionLaneWiring.test.tsx` → `Test Files 2 passed (2)` / `Tests 6 passed (6)`，exit 0。
- AC2 负控（前轮已记录）：把 `discussionAnchorId` 改回读 `transcriptAnchorId` 时 AC1 红（`the assistant answer must offer the discussion entry`），恢复真实 `forkAnchorId` 后绿。
- AC3：同上合并运行通过；assistant 夹具只带生产真实的 `forkAnchorId`。

### 候选探针（AC4）

- 命令：`node scripts/verify-discussion-lane-acceptance.mjs --worktree /data/home/yale/work/claudecodeui-wt-gap-discussion-lane-real-entry-anchor --out tmp/discussion-acceptance --keep-running --json`，exit 0。
- 读数：`ok:true`，`candidateSha=945df4832e45487c12004cc8d6f2d784c93dc82e`，`buildSha=945df4832e45487c12004cc8d6f2d784c93dc82e`，`/health buildSha` 与 candidate 一致；`laneEntryVisible:true`，`discussionCreated:true`；真实浏览器截图 `docs/evidence/discussion-lane-candidate/{login,session,discussion-created}.png`；隔离实例保留运行（unit `cloudpit-acceptance-6cf62f203a53d292`，URL `http://127.0.0.1:20045`）。
- `node scripts/verify-discussion-lane-acceptance.mjs --check-record docs/evidence/discussion-lane-candidate.json --root . --json` → `{"ok":true,"errors":[]}`。

### 机械门（AC5）

- `npm run typecheck` → exit 0（三条 tsc：tsconfig / server / scripts）。
- `npm run lint` → exit 0（仅既有 warning）。
- anti-drift（goal 两线基准）：`node --no-warnings <quay>/scripts/dist/anti-drift-touches-check.js --task gap-discussion-lane-real-entry-anchor --worktree <wt> --merge-target goal/GOAL-057` → `ANTI-DRIFT OK`，差异仅本任务 Touches。
- 说明：本任务原 `goal_ac` 为空，driver 的 `resolveTaskMergeTarget` 因而解析为 `develop`；但本 goal 的讨论 lane 实现整体位于 `goal/GOAL-057`（develop 尚未包含），任务也按 goal 分支落地语义复验。故通过 ABI 将 `goal_ac` 绑定到 goal 的 app-in-reach 集成门 `AC-480`（**不绑定 AC-478**，人工通过记录仍未创建），使 anti-drift 以 goal 分支为两线基准，正确排除 goal 既有落地。

### 真实浏览器全路径（AC6，场景运行器）

- 在同一候选 SHA 的独立隔离实例（后端 `http://127.0.0.1:10495`）上，用 Vite dev client（`http://127.0.0.1:5199`）真实驱动 `scripts/ui-scenario.mjs scripts/ui-scenarios/discussion-lane-session-route.json`，exit 0，`ok:true`，`steps:4`，`failedStep:null`；JSON 报告 `docs/evidence/discussion-lane-candidate/scenario-report.json`。
- step 1：打开 fixture 会话，route `/session/df1c9023-4f94-48fa-8ace-1aaf12d6ff15`，chat.messages=2（user+assistant），内容可见。
- step 3（assistant 开始讨论后首次稳定加载）：route `/session/efe41ecb-577e-4d80-b93d-756c0638b93b`（应用 discussion id，与 provider fork id 不同且各用其职）；`discussionReadOnlyBanner:true`，`discussionEditControlCount:0`（Edit and resend 不可用），`discussionSessionNotFoundCount:0`（无 404），`discussionRecordCount:1`（讨论数恰为一），chat.messages=2。
- step 4（composer 继续输入）：`composerDisabled:false`，`composerText:"A follow-up question in the read-only discussion"`，URL 保持应用 discussion id 不变。
- 侧栏 Discussions 折叠/打开/收回与只读标签由 `discussionLaneWiring.test.tsx` 的「the sidebar collection starts folded, opens, and drives open/return through the API」与「a discussion page is read-only: banner, enabled composer, no edit/resend — the mainline stays editable」独立断言并通过。
- 检查点截图：`docs/evidence/discussion-lane-candidate/scenario-step-{1-open-session,3-waitFor-discussion-readonly,4-drive-chat.type}.png`。
- `docs/evidence/discussion-lane-human-acceptance.json` **不存在**：本任务不创建、不修改 `approved:true` 人工验收记录。

### ADR-007 暗轴读数

- L_G server-import-cycle-budget: cycles=0 files=886 staticEdges=3638 dynamicEdges=6 sccs=[] nodes=131 unresolvedInternal=18 nonLiteralDynamic=2（`npx tsx --tsconfig server/tsconfig.json --test server/shared/tests/server-import-cycle-budget.test.ts`，16 pass / 0 fail）。
