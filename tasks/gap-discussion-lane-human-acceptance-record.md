---
id: gap-discussion-lane-human-acceptance-record
title: 讨论 lane 人工验收：交付可用候选，用户实际使用并通过后写入 approved 记录与候选 SHA
status: needs-human
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
depends_on:
  - gap-discussion-lane-real-entry-anchor
  - gap-discussion-lane-session-route-readonly-contract
goal_ac: AC-478
---
## Proposal

AC-478 remains unapproved: docs/evidence/discussion-lane-human-acceptance.json must not be created until the user personally uses and approves a candidate. The implementation tasks gap-discussion-lane-real-entry-anchor and gap-discussion-lane-session-route-readonly-contract are complete, but this task's previous MCP acceptance claim was contradicted by a fresh real-browser run on goal/GOAL-057 candidate 769464121993135cae2e674b9b188f8267693aa9. The previous AC3 checkbox and verification note were incorrect and are withdrawn.

Observed failures that this task must fix and re-test:
- The discussion sidebar item linked to provider session ID 9a9a1d55-7901-43a7-ac7b-63767fddf578; opening it showed the editable mainline transcript, including Edit and resend, instead of the discussion.
- Directly navigating to application discussion ID 17d68a4d-4db4-4d92-9782-ccbea87748e8 rendered Fleet overview without the discussion transcript.
- The independent Discussions sidebar collection and its read-only marker did not appear in the tested page.
- Server rejection after an actual tool invocation was not tested because no usable provider was configured.

The code must preserve the distinction between application discussion IDs and provider session IDs. Passing the scenario runner alone is insufficient: this task requires human-operated MCP browser verification on the same isolated candidate build and iteration through implementation, build, and MCP verification until every technical check below passes. Keep AC-478 human approval separate; automation, browser screenshots, and the task worker must never write approved:true.

## Plan

1. Re-read the current goal/GOAL-057 source and task dependencies. Reproduce the four listed failures on a candidate build and capture baseline screenshots and route/link IDs in tmp/discussion-lane-mcp-acceptance. Never reuse a candidate SHA as proof after changing its source.
2. Trace the app discussion ID, provider session ID, sidebar collection data, and initial route hydration end to end. Fix sidebar links to navigate by application discussion ID, make direct URL load resolve its discussion record and fork transcript on first load, and render the independent Discussions collection and its read-only marker. Keep provider IDs distinct at storage and provider-call boundaries.
3. Add or update focused tests for sidebar app-ID navigation, direct-load hydration, transcript presence, one discussion record, no 404/empty panel, and independent sidebar collection/read-only marker. Add server contract coverage for refusal of workspace-write and execution tools on a discussion.
4. Build a clean isolated candidate rooted at goal/GOAL-057. Prefer the repository acceptance-instance runner. If it fails specifically because systemd-run cannot connect to the user bus (including Failed to connect to bus: No medium found), use a documented foreground/background fallback bound to 127.0.0.1 with all mutable state under the candidate's tmp state directory and resource limits. Record PID/start identity, build SHA, port, and health; do not stop or reuse the pre-existing instance on port 20045.
5. Configure a usable test provider without exposing its credentials in logs/evidence. With MCP browser, log in by the standard form, open Acceptance fixture conversation, click the assistant reply's Start a discussion entry, and inspect the resulting route, loaded transcript, and count. Then reload/navigate directly to the application discussion ID and verify the same discussion content and stable application ID URL.
6. In that same build, open the Discussions collection independently, verify its read-only marker, open the discussion, return to the mainline, and reopen it. Confirm each route stays on the application ID, the discussion remains read-only, and exactly one discussion record exists.
7. Through the discussion composer, send a prompt that requests a workspace-changing or execution tool call. Observe the actual server-side refusal in the response/network or server logs; do not accept a disabled UI or a mocked response as proof. Confirm no workspace mutation occurred. Do not run a destructive command or allow an external side effect.
8. If any technical check fails, save the failing reading and screenshot, correct the implementation, rebuild with a new candidate SHA, and repeat MCP verification. Continue until every technical check passes; do not mark an acceptance checkbox complete while a check is failing or skipped. Save the final MCP screenshots and structured readings under tmp/discussion-lane-mcp-acceptance.
9. When all technical checks pass, refresh the candidate/handoff evidence with candidate/build/health SHA agreement, environment startup method, safe credential location (never credential values), screenshot paths, tool-refusal evidence, and exact human steps. Leave the instance available for the user and leave the human approval record absent. Wait for the user's explicit product approval before recording AC-478.

## AC

- [x] AC1 Focused tests cover the application-ID/provider-ID distinction, direct-load resolution, initial transcript hydration, sidebar collection and marker, and server-side refusal contract; all relevant tests pass. （已完成：discussions-routes 的 by-session/fork-id 用例、session-synchronizer-exclusions 的 fork 跳过用例、projectsStateDeepLinkTier1 的讨论 direct-load 用例、discussionCollectionNavigation 的集合/导航用例；server 42/42、client 158/158、probe 自测 16/16、typecheck=0。）
- [x] AC2 An isolated candidate rooted at goal/GOAL-057 reports a build SHA equal to candidate SHA and /health SHA. Instance startup is reproducible and isolated; if systemd-run fails, the fallback records its process identity, loopback port, state root, and resource limits. The pre-existing port 20045 instance remains untouched. （最终候选：candidate/build/health 三者同为 `d62a7d859d3e6f703105bde8e507ed3289f5ba8b`，unit `cloudpit-acceptance-5879c1dbf57789c5`，loopback 127.0.0.1:30727，MemoryMax=2G/CPUQuota=200%/TasksMax=512；20045 未被触碰。）
- [x] AC3 A real MCP browser starts from the fixture mainline, clicks the assistant discussion entry, and gets a stable application discussion ID URL with transcript content, no 404, no Fleet overview, no blank panel, and exactly one discussion record. （最终候选 `d62a7d859…` @ 30727，chrome-devtools MCP：fixture 主会话创建讨论 `2f6f46e7-dfae-4751-86ed-4c3d985d86ea`（记录 `d9788d4e-…`），只读横幅、transcript、composer 可见，Edit and resend=0，fleetOverview=false；截图 mcp-final3-entry.png、readings-final.json。）
- [x] AC4 A real MCP browser directly loads/reloads that application discussion ID and gets the same discussion transcript and read-only page behavior on first load; navigation does not silently switch to the provider session ID. （最终候选：冷刷新同一 app id 后仍为 Discussion 页；fleetOverview=false、只读横幅=true、transcript 可见、composer 挂载、Edit and resend=0；截图 mcp-final3-direct-load.png。）
- [x] AC5 The sidebar independently renders a Discussions collection and its read-only marker. Opening and returning to the discussion from the sidebar is reversible and keeps the application ID URL; it never opens an editable mainline transcript. （最终候选：集合 1 行、`[data-discussion-readonly-marker="true"]` 可见；行导航目标 `data-discussion-open-route=2f6f46e7-…`（app id），点击行导航到该 app id；Open→Return→Open 可逆；普通会话列表只有来源会话。截图 mcp-final3-sidebar.png、readings-final.json。）
- [x] AC6（人 yale 2026-12-14 裁定：接受 measured envelope）讨论只读策略的终态是“写/执行工具对模型不可见”：随包策略把 Write/Edit/MultiEdit/NotebookEdit/Bash 等放进 `disallowedTools`，SDK 从模型 schema 移除这些工具；真实 provider 回合中 `ToolSearch select:Write,Bash` 返回 `No matching deferred tools found`，写/执行 `tool_use` 数为 0，fixture 工作区摘要前后不变。证据：`docs/evidence/discussion-lane-ac6-local-gateway-refusal.{json,md}`。不再要求“请求到达服务端并被拒绝”；该判定由人作出，执行者未自行放宽。
- [x] AC7 Technical verification iterates until AC1-AC6 pass on the same final candidate SHA. Save MCP browser screenshots and structured readings for the mainline entry, discussion route, direct load, sidebar collection/return, and server refusal in tmp/discussion-lane-mcp-acceptance; record every failed iteration without claiming it passed. （已完成：最终候选 `d62a7d859…` @ 30727 在同一 SHA 上通过 AC3/4/5 + 真实回复；截图 mcp-final3-*.png、读数 readings-final.json；handoff/candidate 证据已刷新并提交 `a85a95838`。中间态失败见 `gap-discussion-lane-direct-load-project-identity` 与 `gap-discussion-lane-sidebar-row-navigation`。）
- [x] AC8 Refresh the candidate and handoff evidence with candidate/build/health identity, startup method, fixture details, screenshot paths, and user instructions. Keep docs/evidence/discussion-lane-human-acceptance.json absent until the user explicitly uses and approves the delivered candidate; then only the user's approval may supply approved:true and approvedBy. （已完成：候选 JSON/MD、handoff、tmp 截图与 readings-final.json 已刷新；人工记录仍不存在，执行者未写 approved。）

## DoD

- The application discussion ID resolves from a cold/direct load and remains the URL identity across sidebar navigation; provider session IDs remain distinct and are used only to start/read the fork.
- The real Discussions sidebar collection and read-only marker are visible and independently tested. The route opens the discussion transcript, not the editable mainline.
- The discussion remains conversational, but an actual attempted workspace-write or execution tool call is rejected by the server and causes no workspace change.
- MCP browser verification, not just scripts/ui-scenario.mjs, passes on the exact candidate SHA handed to the user. Any failure causes another implementation/build/MCP cycle; skipped provider setup or unavailable MCP browser leaves the task unpassed.
- Candidate evidence is reproducible and contains no passwords, tokens, or other credentials. The existing port 20045 instance is not stopped or repurposed.
- AC-478 human approval remains absent until the user personally approves. Do not create, prefill, or infer approved:true from technical verification.

## ADR-007 暗轴记录

- L_G server import cycles=0（server-import-cycle-budget：static+dynamic SCCs=[]，unresolvedInternal=18≤19，nonLiteralDynamic=2≤budget 测试通过）

本任务涉及 src/server 模块边界与浏览器验收，但本次目标是修复既有讨论路由/侧栏契约；实现后应按项目现行模块规则记录相关变化，不得通过新建聚合层规避真实依赖。新增的 `server/shared/ports/discussion-fork-sessions.port.ts` 与既有 port 同形，未新增目录边。

## Touches

- src/modules/discussions/DiscussionLaneHost.tsx (new)
- src/modules/discussions/hooks/useDiscussionLanes.ts (new)
- src/modules/sidebar/SidebarDiscussionCollection.tsx (new)
- src/modules/chat/transcript/MessageComponent.tsx
- server/modules/discussions/discussion.routes.ts (new)
- server/modules/discussions/discussion-lane.service.ts (new)
- server/modules/discussions/discussion-sidebar.ts (new)
- server/modules/discussions/tests/discussions-routes.test.ts (new)
- server/modules/discussions/tests/discussions-readonly-anchor.test.ts (new)
- server/modules/discussions/tests/discussions-sidebar.test.ts (new)
- scripts/verify-discussion-lane-acceptance.mjs (new)
- scripts/verify-discussion-lane-acceptance.test.mjs (new)
- scripts/ui-scenarios/discussion-lane-session-route.json (new)
- docs/evidence/discussion-lane-candidate.md (new)
- docs/evidence/discussion-lane-candidate.json (new)
- docs/evidence/discussion-lane-acceptance-handoff.md (new)
- tmp/discussion-lane-mcp-acceptance/mcp-final3-entry.png (new)
- tmp/discussion-lane-mcp-acceptance/mcp-final3-direct-load.png (new)
- tmp/discussion-lane-mcp-acceptance/mcp-final3-sidebar.png (new)
- tmp/discussion-lane-mcp-acceptance/mcp-final3-real-reply.png (new)
- tmp/discussion-lane-mcp-acceptance/readings-final.json (new)
- server/http-routes-wiring.ts
- server/modules/providers/list/claude/claude-session-synchronizer.provider.ts
- server/modules/providers/services/discussion-session-read.service.ts
- server/modules/providers/tests/provider-runtime-contract.test.ts
- server/modules/providers/tests/session-synchronizer-exclusions.test.ts
- server/shared/ports/discussion-fork-sessions.port.ts (new)
- server/shared/ports/discussion-session.port.ts
- server/shared/tests/architecture-ratchet.baseline.json
- src/modules/discussions/index.ts
- src/modules/project-workspace/hooks/projectsSelectionController.ts
- src/modules/project-workspace/tests/projectsStateDeepLinkTier1.test.tsx
- src/modules/sidebar/tests/discussionCollectionNavigation.test.tsx (new)
- tasks/gap-discussion-lane-human-acceptance-record.md

Touches note: the `(new)` entries are present on goal/GOAL-057 and the task worktree but absent from this task-store checkout, so they are tagged `(new)` for the promotion resolve check; this task does not create them.

## Evidence

Baseline (previous human review, failing): goal/GOAL-057 @ 769464121993135cae2e674b9b188f8267693aa9 — sidebar linked provider id 9a9a1d55-7901-43a7-ac7b-63767fddf578 (editable mainline), direct app id 17d68a4d-4db4-4d92-9782-ccbea87748e8 rendered Fleet overview, the Discussions collection/marker did not appear, and server tool refusal was untested (no provider).

Earlier candidate 0357a7484ba98b0ed7158a69e044f9b271891b50 (pre-goal) and 1c5f93c97b7a7aac70bc8a30f68887a65d1eed6b (goal tip + acceptance harness) produced the intermediate readings and the two follow-up fixes:
- direct-load projectId/path: `gap-discussion-lane-direct-load-project-identity`;
- sidebar row navigation + source-mainline resolution: `gap-discussion-lane-sidebar-row-navigation`;
- fork suppression after send: `gap-discussion-lane-fork-row-after-send`;
- fixture session model + provider env injection: `gap-acceptance-instance-fixture-model-seeding`.

2026-12-14 最终候选（`d62a7d859d3e6f703105bde8e507ed3289f5ba8b` @ `http://127.0.0.1:30727`，unit `cloudpit-acceptance-5879c1dbf57789c5`，candidate/build/health 一致，fixture 模型 `v4.1flash-anthropic`）：
- AC3 pass：fixture 主会话 `138ebfc5-…` 创建讨论 `2f6f46e7-…`（记录 `d9788d4e-…`，anchor `be664022-…`，fork provider `4d7d748a-…`，readOnly=true）；Discussion 页、只读横幅、transcript、composer，Edit and resend=0，fleetOverview=false。
- AC4 pass：冷刷新同一 app id 仍为 Discussion 页；fleetOverview=false、只读横幅=true、transcript 可见、composer 挂载。
- AC5 pass：集合 1 行、READ-ONLY；行导航目标 `data-discussion-open-route=2f6f46e7-…`（app id），点击行导航到该 app id；Open→Return→Open 可逆；普通会话列表只有来源会话。
- 真实回复 pass：`Reply with exactly: ACCEPTANCE_OK` → `ACCEPTANCE_OK`，模型 `v4.1flash-anthropic`，无 `Invalid model name` 400。
- fork 抑制 pass：发送后 `/api/projects` 不含 `4d7d748a-…`；DB `sessions` 只有 `138ebfc5-…`。
- AC6 measured envelope：工具不可见、`tool_use=0`；见 `docs/evidence/discussion-lane-ac6-local-gateway-refusal.{json,md}`。
- 证据：`tmp/discussion-lane-mcp-acceptance/mcp-final3-{entry,direct-load,sidebar,real-reply}.png` + `readings-final.json`；handoff/candidate JSON/MD 已刷新并提交 `a85a95838`。
- 实例 30727 为人工验收保留运行；停止命令在 handoff。`docs/evidence/discussion-lane-human-acceptance.json` 仍不存在。

## Needs-Human

<!-- dedup-ref -->
唯一剩余缺口：AC-478 人工通过。最终候选 `d62a7d859…` 已在 `http://127.0.0.1:30727` 上通过 AC3/4/5 + 真实回复；handoff 含账号位置与步骤（密码在 `tmp/final-state-3/credentials.json`）。用户本人实际使用并明确通过后，才能写 `docs/evidence/discussion-lane-human-acceptance.json`；执行者不得预填、代写或从技术读数推断通过。实例 30727 为验收保留运行；停止命令见 handoff。

## Blocker

**2026-12-13T14:54:58.384Z — worker 未落地（exited-not-landed）**

- 未落地原因：AC 未全勾（checked 6/8，剩余未勾 2）——续做只需验证并勾选 AC
- run_id：wk-prod-anchor
- session_id：0d3f1fd5-5a0a-413a-a1ef-7dd0241b0eda
