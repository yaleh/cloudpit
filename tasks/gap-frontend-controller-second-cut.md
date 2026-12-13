---
id: gap-frontend-controller-second-cut
title: P1 前端 controller 第二刀：把 2,738/2,341/1,495/1,338/882 行的五个 React-free owner
  按关注点再拆，最大文件 ≤1,200（两个 ≤800）
status: ready
labels:
  - gap
  - P1
  - architecture
parent: null
children: []
extra:
  schema: execution
depends_on:
  - gap-architecture-ratchet-instrument-repair
  - gap-provider-host-driver-second-cut
---
## Proposal
<!-- dedup-ref --> 2026-12-13 只读核对：`gap-frontend-chat-state-owners`（done）已完成第一刀——hooks 2,833/1,304/1,457/845 → 32/19/18/18 行、hookStateHeavy 62/32/23/21 → 0；本条认领它留下的第二刀：五个 controller 成了新的 800+ god file（voiceRealtimeController 2,738、sessionStore 2,341、projectsController 1,495、chatSessionController 1,338、gitPanelController 882），已按 RECORDED CHANGE 写入 `architecture-ratchet.baseline.json`。`gap-transcript-viewport-controller-single-owner`（done）是 controller 单一 owner 的先例；无 open 任务认领这五个 controller 的再分解。

现状：状态归属已经正确（每个 controller 是唯一 owner、命令写路径单一、测试不 import React），但职责没有分解。当前 800 行棘轮只允许下降、不要求下降，所以这五个文件可以永久停在基线。本任务以 instrument repair 的 260 行新文件上限和 pinned 总行数 burn-down 为依据，做第二刀。

范围：只拆这五个 controller 与它们的 selectors/sub-owner；不改聊天协议、不改视觉行为、不改后端；不重写已经正确的 hook 绑定。

## Plan
先完成语音重连这一片并单独留证，再推进下列其余职责。由连接子控制器集中持有 timer、重试次数、主动结束与卸载状态，注入时钟，通过既有 snapshot 和命令接回页面。
1. `voiceRealtimeController.ts` 2,738 → 连接生命周期 / segmenter+caption 排序 / reconnect-backoff / TTS 播放 / interrupt，各自 ≤600。
2. `sessionStore.ts` 2,341 → rows+merge、history window/pagination、delivery snapshot、token usage 四个纯模块 + selectors。
3. `chatSessionController.ts` 1,338 → draw window、history paging、scroll intent。
4. `projectsController.ts` 1,495 → project scan、selection、session upsert。
5. `gitPanelController.ts` 882 → status、diff、worktrees。
6. 每个子 owner 保留命令 → 写路径表；controller 对外 facade 不变；新增文件 ≤400 行。
7. 降低 `architecture-ratchet.baseline.json` 中这五个文件的行数；跑 ratchet、client 测试、typecheck、anti-drift。

## AC
- [ ] 用可控时钟验证重复断线只安排一次重连、主动结束后零次重连、卸载后迟到回调不再写状态；在运行页面通过 MCP 浏览器走断开与恢复，截图存 tmp/ 并贴入任务。有适用场景时同时运行 node scripts/ui-scenario.mjs 并附 JSON 报告和检查点截图。
- [ ] AC1 **最大文件下降**：`voiceRealtimeController.ts` ≤1,200、`sessionStore.ts` ≤1,200、`projectsController.ts` ≤800、`chatSessionController.ts` ≤800、`gitPanelController.ts` ≤500；贴 before/after `wc -l`。
- [ ] AC2 **新文件不成为新 god**：本任务新增的每个文件 ≤400 行；贴文件清单与行数。
- [ ] AC3 **归属不回退**：`hookStateHeavy` 保持 0；五个 controller 仍是唯一 owner；每个命令一条写路径；controller 测试不 import React；贴读数。
- [ ] AC4 **行为不变**：现有 chat-session/chat-voice/project-workspace/git-panel 测试全绿；`npm run test:client` exit 0；贴 tests/pass/fail。
- [ ] AC5 **棘轮下降**：五个 controller 的 oversize 基线已下调；`architecture-ratchet.test.ts` 全绿；贴 baseline diff。
- [ ] AC6 **anti-drift**：`git diff --name-only` 只含本任务 Touches；`anti-drift-touches-check.js --task gap-frontend-controller-second-cut --merge-target develop` → `ANTI-DRIFT OK`。

## DoD
贴出：(a) 五个 controller 的 before/after 行数与新子 owner 清单；(b) 每个 controller 的命令 → 写路径表；(c) hookStateHeavy 0 与 controller 测试读数；(d) client 测试/typecheck/ratchet 的 tests/pass/fail；(e) baseline diff 与 anti-drift。若某个 controller 无法达到目标，记录剩余责任并保持 AC 未勾选，不得放宽阈值。

## Touches
- src/modules/chat-voice/voice-realtime/voiceRealtimeController.ts
- src/modules/chat-voice/voice-realtime/voiceRealtimeConnectionController.ts (new)
- src/modules/chat-voice/voice-realtime/voiceRealtimeSegmentController.ts (new)
- src/modules/chat-voice/voice-realtime/voiceRealtimeTtsController.ts (new)
- src/modules/chat-session/hooks/sessionStore.ts
- src/modules/chat-session/hooks/sessionStoreRows.ts (new)
- src/modules/chat-session/hooks/sessionStoreWindow.ts (new)
- src/modules/chat-session/hooks/sessionStoreDelivery.ts (new)
- src/modules/chat-session/hooks/sessionStoreTokenUsage.ts (new)
- src/modules/chat-session/hooks/chatSessionController.ts
- src/modules/chat-session/hooks/chatSessionWindowController.ts (new)
- src/modules/chat-session/hooks/chatSessionScrollController.ts (new)
- src/modules/project-workspace/hooks/projectsController.ts
- src/modules/project-workspace/hooks/projectsScanController.ts (new)
- src/modules/project-workspace/hooks/projectsSelectionController.ts (new)
- src/modules/git-panel/utils/gitPanelController.ts
- src/modules/git-panel/utils/gitPanelStatusController.ts (new)
- src/modules/git-panel/utils/gitPanelWorktreeController.ts (new)
- src/modules/chat-voice/voice-realtime/tests/voiceRealtimeController.test.ts
- src/modules/chat-session/tests/sessionStore.test.ts
- src/modules/chat-session/tests/chatSessionController.test.ts
- src/modules/project-workspace/tests/projectsController.test.ts
- src/modules/git-panel/tests/gitPanelController.test.ts
- server/shared/tests/architecture-ratchet.baseline.json
- tasks/gap-frontend-controller-second-cut.md