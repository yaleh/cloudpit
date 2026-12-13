---
id: gap-discussion-lane-human-acceptance-record
title: 讨论 lane 人工验收：交付可用候选，用户实际使用并通过后写入 approved 记录与候选 SHA
status: ready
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

- [ ] AC1 Focused tests cover the application-ID/provider-ID distinction, direct-load resolution, initial transcript hydration, sidebar collection and marker, and server-side refusal contract; all relevant tests pass.
- [ ] AC2 An isolated candidate rooted at goal/GOAL-057 reports a build SHA equal to candidate SHA and /health SHA. Instance startup is reproducible and isolated; if systemd-run fails, the fallback records its process identity, loopback port, state root, and resource limits. The pre-existing port 20045 instance remains untouched.
- [ ] AC3 A real MCP browser starts from the fixture mainline, clicks the assistant discussion entry, and gets a stable application discussion ID URL with transcript content, no 404, no Fleet overview, no blank panel, and exactly one discussion record.
- [ ] AC4 A real MCP browser directly loads/reloads that application discussion ID and gets the same discussion transcript and read-only page behavior on first load; navigation does not silently switch to the provider session ID.
- [ ] AC5 The sidebar independently renders a Discussions collection and its read-only marker. Opening and returning to the discussion from the sidebar is reversible and keeps the application ID URL; it never opens an editable mainline transcript.
- [ ] AC6 With a usable real provider configured, a real MCP browser sends a prompt that causes an actual workspace-write or execution tool invocation. The server rejects it; evidence shows the rejection and confirms no workspace mutation. No mock-only or UI-disabled substitute counts.
- [ ] AC7 Technical verification iterates until AC1-AC6 pass on the same final candidate SHA. Save MCP browser screenshots and structured readings for the mainline entry, discussion route, direct load, sidebar collection/return, and server refusal in tmp/discussion-lane-mcp-acceptance; record every failed iteration without claiming it passed.
- [ ] AC8 Refresh the candidate and handoff evidence with candidate/build/health identity, startup method, fixture details, screenshot paths, and user instructions. Keep docs/evidence/discussion-lane-human-acceptance.json absent until the user explicitly uses and approves the delivered candidate; then only the user's approval may supply approved:true and approvedBy.

## DoD

- The application discussion ID resolves from a cold/direct load and remains the URL identity across sidebar navigation; provider session IDs remain distinct and are used only to start/read the fork.
- The real Discussions sidebar collection and read-only marker are visible and independently tested. The route opens the discussion transcript, not the editable mainline.
- The discussion remains conversational, but an actual attempted workspace-write or execution tool call is rejected by the server and causes no workspace change.
- MCP browser verification, not just scripts/ui-scenario.mjs, passes on the exact candidate SHA handed to the user. Any failure causes another implementation/build/MCP cycle; skipped provider setup or unavailable MCP browser leaves the task unpassed.
- Candidate evidence is reproducible and contains no passwords, tokens, or other credentials. The existing port 20045 instance is not stopped or repurposed.
- AC-478 human approval remains absent until the user personally approves. Do not create, prefill, or infer approved:true from technical verification.

## ADR-007 暗轴记录

本任务涉及 src/server 模块边界与浏览器验收，但本次目标是修复既有讨论路由/侧栏契约；实现后应按项目现行模块规则记录相关变化，不得通过新建聚合层规避真实依赖。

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
- tmp/discussion-lane-mcp-acceptance/fixture-mainline.png
- tmp/discussion-lane-mcp-acceptance/discussion-entry.png
- tmp/discussion-lane-mcp-acceptance/sidebar-provider-route.png
- tmp/discussion-lane-mcp-acceptance/direct-app-id-load.png
- tasks/gap-discussion-lane-human-acceptance-record.md

Touches note: the `(new)` entries are present on goal/GOAL-057 and the task worktree but absent from this task-store checkout, so they are tagged `(new)` for the promotion resolve check; this task does not create them.

## Evidence

Baseline MCP candidate: goal/GOAL-057 @ 769464121993135cae2e674b9b188f8267693aa9. Screenshots and MCP evidence are in tmp/discussion-lane-mcp-acceptance: fixture-mainline.png, discussion-entry.png, sidebar-provider-route.png, direct-app-id-load.png. Observed app discussion route: 17d68a4d-4db4-4d92-9782-ccbea87748e8; sidebar/provider route: 9a9a1d55-7901-43a7-ac7b-63767fddf578. This is a failing baseline, not acceptance evidence. The acceptance-instance runner failed to start because systemd-run could not connect to the user bus; a restricted isolated-state workaround was used and later stopped. The existing 20045 instance was not touched.

## Needs-Human

The technical candidate must first pass AC1-AC7 and be handed off with a stable SHA, running isolated URL, credentials.json location, and screenshots. Then the user personally tests the candidate and decides whether it meets product intent. Only after an explicit user approval may the human acceptance record be written; until then AC-478 stays unapproved. No worker or assistant may infer that approval from technical checks.