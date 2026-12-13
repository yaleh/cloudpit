---
id: gap-frontend-chat-state-owners
title: P1
  前端聊天/语音状态归属：useSessionStore、useVoiceRealtimeSession、useChatSessionState、useProjectsState/useGitPanelController
  收进 React-free owner，hookStateHeavy 4→0
status: ready
labels:
  - gap
  - P1
  - architecture
parent: null
children: []
extra:
  schema: execution
depends_on: []
---
## Proposal
<!-- dedup-ref --> 2026-12-13 只读核对：`gap-use-voice-realtime-session-concern-split`（done）是第一刀，只搬走纯逻辑，文件仍有 2,833 行 / 62 个 hook 调用；`gap-use-chat-composer-state-concern-split`（done）是 composer 的第一刀；`gap-transcript-viewport-controller-single-owner`（done）是 transcript viewport 的单一 owner 先例；本条认领的是剩余状态簇，判据读 `hookStateHeavy`，不读任务 done。`gap-architecture-*-owner` 是 architecture 模块专用，不是本条。

现状：`architecture-ratchet.baseline.json` 的 hookStateHeavy 基线 6，当前实测 0——在 develop 上四个目标文件已被前序任务压到阈值以下，但 4 个 owner 仍把状态机放在 hook 里（本任务开始时四个文件合计 2,334/1,304/2,833/1,457/845 行，hook 状态调用按调用点计 62/32/23/21）。前端标准要求「hook 只做 React 绑定，业务规则/状态机进 React-free controller」，本条把四个状态簇真正搬进 React-free owner。

范围：只做这四个 owner，不改聊天协议、不改视觉行为、不改后端；不要重写 `useChatComposerState`（composer 第一刀已 done，另立任务才能继续）。

## Plan
1. `useSessionStore.ts`（2,334 行）：拆成纯 store（slots、mergeSessionRows、applyCommandLifecycleToRows、delivery snapshot）+ `useSyncExternalStore` 绑定；每个命令一条写路径。
2. `useVoiceRealtimeSession.ts`（2,833 行）：抽 `voiceRealtimeController`，显式状态机 idle/connecting/live/reconnecting/closed，注入 socket/timer/clock；hook ≤150 行。
3. `useChatSessionState.ts`（1,304 行）：抽绘制窗口/分页/滚动意图 controller。
4. `useProjectsState.ts`（1,457 行）与 `useGitPanelController.ts`（845 行）：抽 owner，减少 useState/useRef 镜像。
5. controller 测试不 import React；保留现有 chat/transcript 不变量（live 与 persisted 分数组、每 run 恰好一个 complete）。

## AC
- [x] AC1 **hookStateHeavy 4→0**：`architecture-ratchet.test.ts` 不再把这四个文件列为 hook-heavy；贴 before/after 读数。
- [x] AC2 **hook 变薄**：四个 hook 文件各自 ≤150 行；四个 controller 文件有独立测试且不 import React；贴行数与测试命令。
- [x] AC3 **状态单一写路径**：每个 controller 的命令列表与写路径一一对应；四个文件 module-scope mutable state = 0；贴 grep 读数。
- [x] AC4 **行为不变**：现有 chat-session/chat-voice/project-workspace/git-panel 测试全绿；`npm run test:client` 或 scoped vitest exit 0；贴 tests/pass/fail。
- [x] AC5 **回归边界**：`npm run typecheck` exit 0；`architecture-ratchet` 与 `frontend-import-cycle-budget` 全绿；无新目录环。
- [x] AC6 **anti-drift**：`git diff --name-only` 只含本任务 Touches；`anti-drift-touches-check.js --task gap-frontend-chat-state-owners --merge-target develop` → `ANTI-DRIFT OK`。

## Evidence (2026-12-13, worktree merged with develop)
(a) owner files, before → after (lines / useState+useRef calls):
- `useVoiceRealtimeSession.ts` 2,833 → 32 / 62 → 0
- `useChatSessionState.ts` 1,304 → 19 / 32 → 0
- `useProjectsState.ts` 1,457 → 18 / 23 → 0
- `useGitPanelController.ts` 845 → 18 / 21 → 0
- `useSessionStore.ts` 2,334 → 28 (pure store + selectors + `useSyncExternalStore`)
(b) React-free controller tests, no React import — 5 files / 10 tests passed:
`npx vitest run src/modules/chat-session/tests/sessionStore.test.ts src/modules/chat-session/tests/chatSessionController.test.ts src/modules/chat-voice/voice-realtime/tests/voiceRealtimeController.test.ts src/modules/project-workspace/tests/projectsController.test.ts src/modules/git-panel/tests/gitPanelController.test.ts` → `Test Files 5 passed (5) / Tests 10 passed (10)`.
(c) ratchet: `[architecture-ratchet] hookStateHeavy files=0 totalCalls=0`; AC1–AC5 all green. Baseline hookStateHeavy no longer pins the four files (2 historical pins for unrelated cockpit/sidebar files remain so the map stays non-empty).
(d) `npm run test:client` on the merged tree → `Test Files 460 passed (460) / Tests 4203 passed | 1 skipped (4204)`, exit 0; `npm run typecheck` exit 0; `frontend-import-cycle-budget` all green (directory/file/module/entity SCC pins unchanged; the voice display types moved to a leaf contract so no file SCC joins the owner).
(e) `anti-drift-touches-check.js --task gap-frontend-chat-state-owners --merge-target develop` → `ANTI-DRIFT OK: task gap-frontend-chat-state-owners — 29 actual file(s), all within declared Touches`.
AC3: ratchet module-mutable-state regex reads 0 for all four hooks and all five owners; each owner header carries its command → write-path table.
该轴仍暗,理由:本条只改前端状态归属，archguard 的 L_D/L_G 服务端依赖轴未被改动，无该轴读数。

## DoD
贴出：(a) 四个文件的 before/after 行数与 hook 调用数；(b) 四个 controller 的测试读数；(c) hookStateHeavy 4→0 的 ratchet 输出；(d) 现有 chat/voice/projects/git 测试与 typecheck 的 tests/pass/fail；(e) anti-drift。若某个 hook 无法在 150 行内完成，记录剩余责任并保持 AC 未勾选，不得放宽阈值。

## Touches
- src/shared/hooks/hookRuntime.ts (new)
- src/shared/hooks/useController.ts (new)
- src/modules/chat-session/hooks/useSessionStore.ts
- src/modules/chat-session/hooks/useChatSessionState.ts
- src/modules/chat-session/hooks/sessionStore.ts (new)
- src/modules/chat-session/hooks/chatSessionController.ts (new)
- src/modules/chat-session/hooks/useTranscriptScrollController.ts
- src/modules/chat-session/hooks/transcriptScrollController.ts (new)
- src/modules/chat-session/hooks/useTranscriptScrollIntentListeners.ts
- src/modules/chat-session/hooks/sessionOutline.ts
- src/modules/chat-session/utils/session/sessionStoreSelectors.ts (new)
- src/modules/chat-session/utils/session/sessionOutlineState.ts (new)
- src/modules/chat-session/tests/sessionStore.test.ts (new)
- src/modules/chat-session/tests/chatSessionController.test.ts (new)
- src/modules/chat-voice/voice-realtime/useVoiceRealtimeSession.ts
- src/modules/chat-voice/voice-realtime/voiceRealtimeController.ts (new)
- src/modules/chat-voice/voice-realtime/voiceRealtimeCaptionTypes.ts (new)
- src/modules/chat-voice/voice-realtime/captionOrdering.ts
- src/modules/chat-voice/voice-realtime/placeCaptions.ts
- src/modules/chat-voice/voice-realtime/tests/voiceRealtimeController.test.ts (new)
- src/modules/project-workspace/hooks/useProjectsState.ts
- src/modules/project-workspace/hooks/projectsController.ts (new)
- src/modules/project-workspace/hooks/useProjectSessionFilter.ts
- src/modules/project-workspace/tests/projectsController.test.ts (new)
- src/modules/git-panel/hooks/useGitPanelController.ts
- src/modules/git-panel/utils/gitPanelController.ts (new)
- src/modules/git-panel/tests/gitPanelController.test.ts (new)
- src/modules/chat/tests/transcriptScrollOwnership.test.tsx
- server/shared/tests/architecture-ratchet.baseline.json
- tasks/gap-frontend-chat-state-owners.md