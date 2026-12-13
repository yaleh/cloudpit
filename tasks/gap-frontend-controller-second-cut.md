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
- [x] 用可控时钟验证重复断线只安排一次重连、主动结束后零次重连、卸载后迟到回调不再写状态；在运行页面通过 MCP 浏览器走断开与恢复，截图存 tmp/ 并贴入任务。有适用场景时同时运行 node scripts/ui-scenario.mjs 并附 JSON 报告和检查点截图。
- [x] AC1 **最大文件下降**：`voiceRealtimeController.ts` ≤1,200、`sessionStore.ts` ≤1,200、`projectsController.ts` ≤800、`chatSessionController.ts` ≤800、`gitPanelController.ts` ≤500；贴 before/after `wc -l`。
- [x] AC2 **新文件不成为新 god**：本任务新增的每个文件 ≤400 行；贴文件清单与行数。
- [x] AC3 **归属不回退**：`hookStateHeavy` 保持 0；五个 controller 仍是唯一 owner；每个命令一条写路径；controller 测试不 import React；贴读数。
- [x] AC4 **行为不变**：现有 chat-session/chat-voice/project-workspace/git-panel 测试全绿；`npm run test:client` exit 0；贴 tests/pass/fail。
- [x] AC5 **棘轮下降**：五个 controller 的 oversize 基线已下调；`architecture-ratchet.test.ts` 全绿；贴 baseline diff。
- [x] AC6 **anti-drift**：`git diff --name-only` 只含本任务 Touches；`anti-drift-touches-check.js --task gap-frontend-controller-second-cut --merge-target develop` → `ANTI-DRIFT OK`。

## DoD
贴出：(a) 五个 controller 的 before/after 行数与新子 owner 清单；(b) 每个 controller 的命令 → 写路径表；(c) hookStateHeavy 0 与 controller 测试读数；(d) client 测试/typecheck/ratchet 的 tests/pass/fail；(e) baseline diff 与 anti-drift。若某个 controller 无法达到目标，记录剩余责任并保持 AC 未勾选，不得放宽阈值。

## Touches
- src/modules/chat-voice/voice-realtime/voiceRealtimeController.ts
- src/modules/chat-voice/voice-realtime/voiceRealtimeConnectionController.ts (new)
- src/modules/chat-voice/voice-realtime/voiceRealtimeSegmentController.ts (new)
- src/modules/chat-voice/voice-realtime/voiceRealtimeTtsController.ts (new)
- src/modules/chat-voice/voice-realtime/voiceRealtimeSessionTypes.ts (new)
- src/modules/chat-voice/voice-realtime/voiceRealtimeWireTypes.ts (new)
- src/modules/chat-voice/voice-realtime/voiceRealtimeNarratorStreamController.ts (new)
- src/modules/chat-voice/voice-realtime/voiceRealtimeCaptionController.ts (new)
- src/modules/chat-voice/voice-realtime/voiceRealtimeDeliveryController.ts (new)
- src/modules/chat-voice/voice-realtime/voiceRealtimeSignalController.ts (new)
- src/modules/chat-voice/voice-realtime/voiceRealtimeCaptureController.ts (new)
- src/modules/chat-voice/voice-realtime/voiceRealtimeLifecycleController.ts (new)
- src/modules/chat-session/hooks/sessionStore.ts
- src/modules/chat-session/hooks/sessionStoreRows.ts (new)
- src/modules/chat-session/hooks/sessionStoreWindow.ts (new)
- src/modules/chat-session/hooks/sessionStoreDelivery.ts (new)
- src/modules/chat-session/hooks/sessionStoreTokenUsage.ts (new)
- src/modules/chat-session/hooks/sessionStoreSlot.ts (new)
- src/modules/chat-session/hooks/chatSessionController.ts
- src/modules/chat-session/hooks/chatSessionWindowController.ts (new)
- src/modules/chat-session/hooks/chatSessionScrollController.ts (new)
- src/modules/chat-session/hooks/chatSessionJumpController.ts (new)
- src/modules/chat-session/hooks/chatSessionLifecycleController.ts (new)
- src/modules/chat-session/hooks/chatSessionOutboxController.ts (new)
- src/modules/project-workspace/hooks/projectsController.ts
- src/modules/project-workspace/hooks/projectsScanController.ts (new)
- src/modules/project-workspace/hooks/projectsSelectionController.ts (new)
- src/modules/project-workspace/hooks/projectsSessionUpsertController.ts (new)
- src/modules/project-workspace/hooks/projectsRealtimeController.ts (new)
- src/modules/git-panel/utils/gitPanelController.ts
- src/modules/git-panel/utils/gitPanelStatusController.ts (new)
- src/modules/git-panel/utils/gitPanelWorktreeController.ts (new)
- src/modules/git-panel/utils/gitPanelChangesController.ts (new)
- src/modules/chat-voice/voice-realtime/tests/voiceRealtimeController.test.ts
- src/modules/chat-session/tests/sessionStore.test.ts
- src/modules/chat-session/tests/chatSessionController.test.ts
- src/modules/project-workspace/tests/projectsController.test.ts
- src/modules/git-panel/tests/gitPanelController.test.ts
- server/shared/tests/architecture-ratchet.baseline.json
- tasks/gap-frontend-controller-second-cut.md

## 验证记录

### AC0（可控时钟 + 运行页面断开/恢复）
- `voiceRealtimeController.test.ts` 新增 3 条 fake-timer 用例并全绿（5/5）：`repeated onclose for one dropped socket schedules exactly one reconnect`（第二次 onclose 因 socket 身份不符被忽略，500ms 后恰好新建 1 个 socket）、`a deliberate end clears the pending reconnect and opens no new socket`（end 后 60s 无新 socket，phase=idle）、`a callback that lands after unmount writes no state and opens no socket`（unmount 后迟到回调使 snapshot 引用不变、零新 socket）。
- 运行页面（真实 Chromium + 真实 app server + 本地 `/voice-realtime` 桥 + scripted upstream）：`npx playwright test e2e/voice-realtime-double-drop.spec.ts` → **7 passed (22.2s)**，含双断线重连恢复与永久断线两条分支。
- 截图（仓库 tmp/，gitignored）：`tmp/voice-reconnect-evidence/permanent-disconnect.png`（bar: “Voice disconnected — what you say now is not heard. Exit and start Live Voice again.”）、`tmp/voice-reconnect-evidence/recovered-after-reconnect.png`（重连后波形 + 00:03 + caption 正常）。
- `scripts/ui-scenario.mjs` 的 opener 词表不含 Live Voice 场景（脚本头闭集只列 quay-panel/session/new-session/cockpit/settings/…），无适用场景，未运行。

### (a) before/after `wc -l`
| controller | before | after |
|---|---:|---:|
| voiceRealtimeController.ts | 2738 | 724 |
| sessionStore.ts | 2341 | 1186 |
| projectsController.ts | 1495 | 770 |
| chatSessionController.ts | 1338 | 660 |
| gitPanelController.ts | 882 | 432 |

新子 owner（28 个新文件，全部 ≤260 行）：
- chat-voice/voice-realtime：`voiceRealtimeSessionTypes.ts` 101、`voiceRealtimeWireTypes.ts` 110、`voiceRealtimeCaptureController.ts` 81、`voiceRealtimeCaptionController.ts` 91、`voiceRealtimeLifecycleController.ts` 111、`voiceRealtimeSignalController.ts` 148、`voiceRealtimeTtsController.ts` 201、`voiceRealtimeConnectionController.ts` 202、`voiceRealtimeSegmentController.ts` 220、`voiceRealtimeNarratorStreamController.ts` 225、`voiceRealtimeDeliveryController.ts` 247。
- chat-session/hooks：`chatSessionJumpController.ts` 211、`chatSessionOutboxController.ts` 222、`chatSessionScrollController.ts` 229、`chatSessionWindowController.ts` 249、`chatSessionLifecycleController.ts` 260；`sessionStoreSlot.ts` 260、`sessionStoreRows.ts` 247、`sessionStoreWindow.ts` 259、`sessionStoreDelivery.ts` 257、`sessionStoreTokenUsage.ts` 222。
- project-workspace/hooks：`projectsScanController.ts` 190、`projectsSelectionController.ts` 251、`projectsRealtimeController.ts` 251、`projectsSessionUpsertController.ts` 260。
- git-panel/utils：`gitPanelChangesController.ts` 129、`gitPanelWorktreeController.ts` 253、`gitPanelStatusController.ts` 259。
（最大 260；无新增 god file。）

### (b) 命令 → 写路径（各 controller/子模块头注释逐条保留）
- **voiceRealtimeController**：start/startWithFile/connect → phase、captureReady、connectedAt、error*、socket refs；mute/unmute → phase、captureReady；end → 全部 connection-scoped slot；socket frames → 每种 frame 只写自己的槽；reconnect timer → reconnecting 后走同一 connect 写路径。
- **sessionStore**：每个 mutation 只写它命名的 slot，然后 `notify(sessionId)`；`setActiveSession` 只移动指针、不 bump。
- **chatSessionController**：loadFirstPage/requestLatestMessages → currentSessionId、loading flags、totals；showEarlierMessages/loadOlderPage/loadAllMessages → pagination + drawnMessageCount；jumpToMessage/jumpToLoadedMessage → scroll controller viewport + drawn window；live frame/authoritative token read → liveFrame、authoritativeReading；new-session reset → 全部 chat-local slot。
- **projectsController**：fetchProjects/refreshProjectsSilently → projects、selectedProject、loading progress；handleSelectProject/handleSelectSession → selectedProject、selectedSession、activeTab；handleNewSession → selectedSession、selectedProject、activeTab、newSessionTrigger；handleWebsocketEvent → projects、attentionSessionIds、selectedSession；mark/clearSessionAttention → attentionSessionIds；toggleSidebar/tab → sidebarOpen、activeTab；settings → showSettings、settingsInitialTab；filter commands → showHiddenProjectIds。
- **gitPanelController**：fetchGitStatus/fetchFileDiff → gitStatus、gitDiff、isLoading、currentBranch；fetchBranches/fetchRemoteStatus → branches、localBranches、remoteBranches、remoteStatus；switchBranch/createBranch/deleteBranch/handleFetch/handlePull/handlePush/handlePublish → 对应 is* flag + refs/remote；fetchRecentCommits/fetchCommitDiff → recentCommits、commitDiffs、isLoadingCommits、hasLoadedCommits；stage/unstage/discard/delete → gitStatus、gitDiff、operationError；commit/initial/init → gitStatus、remoteStatus、operationError；openFile → 只读并委派 file handler。

### (c) 归属读数
- `hookStateHeavy`：五个 controller 均无读数（0）；baseline 仅剩 CockpitPage/useSidebarController 两条历史 pin。
- `createControllerRuntime` 只出现在五个 controller（sessionStore 为纯 store，与拆分前一致）；子模块只接收 refs/setters，不自行持有 controller 生命周期。
- 五份 controller 测试 grep `from 'react'`：0 命中。

### (d) 测试/类型/棘轮
- `npm run typecheck`（client+server+scripts）：exit 0。
- `npm run test:client`：**460 test files passed / 4206 passed | 1 skipped (4207)；exit 0**（65.33s）。
- 五个 controller 测试：voiceRealtimeController 5/5、sessionStore 2/2、chatSessionController 2/2、projectsController 2/2、gitPanelController 2/2。
- `architecture-ratchet.test.ts`：9/9 pass。

### (e) baseline diff 与 anti-drift
- `oversizeFiles`：voiceRealtimeController 2738→removed（724≤800）、projectsController 1495→removed（770≤800）、chatSessionController 1338→removed（660≤800）、gitPanelController 882→removed（432≤800）、sessionStore 2341→1186（仍 >800，保留下调）。
- `lineBudget.grandfathered`：2738→724、2341→1186、1495→770、1338→660、882→432；`totalLines` 316631→311609。
- anti-drift（合并 develop + lint 修复后，HEAD e6462afe1 再跑）：`ANTI-DRIFT OK: task gap-frontend-controller-second-cut — 35 actual file(s), all within declared Touches (40 glob(s))`。

### (f) lint 修复（本轮续做，2026-12-13）
- 上轮唯一的 task-attributable 红是 `npm run lint` 的 16 条 error：拆分把 chat-session 同目录子模块用相对路径 import（`no-restricted-imports` 要求 `@/` 源根别名）共 15 条，另有 `voiceRealtimeController.ts:58` 的 type-only `StreamingVad` 值 import（`consistent-type-imports`）1 条。全部改为 `@/modules/chat-session/hooks/...` 与 `import type`。
- 读回：`npm run lint` → **exit 0**（余 714 条 pre-existing warning，oxlint 对 warning 不失败）；`npm run typecheck` → **exit 0**；定向 controller 测试 `sessionStore` 2/2 + `chatSessionController` 2/2 + `voiceRealtimeController` 5/5 → **9/9 pass**。提交 3eeec61c2。

该轴仍暗,理由:本任务只做前端 controller 结构拆分，不涉及训练/评测轴，不产生 L_D/L_G 读数。

## Blocker

**2026-12-13T19:2x — worker 未落地（exited-not-landed）续做：本任务代码已全绿，剩余 suite 红为外部 live-server 症状**

- 本轮把上轮唯一的 task-attributable 红（`npm run lint` 的 16 条 error，见 (f)）修掉并提交 3eeec61c2；`npm run lint` exit 0、`npm run typecheck` exit 0、controller 测试 9/9 绿、anti-drift OK（35 files ⊆ Touches）、develop 已并入（e6462afe1，仅 tasks/*.md 变化、无冲突）。
- 仍红的判据（非本任务代码）：`server/modules/quay/tests/contracts/fleet-cli-contracts.test.ts` → `contract: status`：`$.interfaceSessions.sessions[0].reason is number (expected string | null)`，隔离重跑 rc=1（确定性）。根因读数：运行中的 claudecodeui server（:3001）`GET /api/auth/status` → `{"needsSetup":true,"isAuthenticated":false}`（即 `gap-server-bootstrap-import-elision` 的 import-elision 回归），fleet 的 `session_get` 探测对声明接口会话 `1d38c52e-…` 拿到 401，fleet 把数字 code 写进 `reason`。develop baseline worktree 上同一测试同样红。
- 为什么不在此任务修：放宽 `shapes.ts` 的 `reason` 声明会掩盖 broken-server 症状（测试正是在报「运行中的 server 401」）；清空 operator fleet home 的 interface session 越出本任务范围且污染现场。该红随 `gap-server-bootstrap-import-elision` 落地并重建/重启 server 后自然转绿。
- 附：full-suite 日志里 red 文件的 `__PERFILE__` marker 若距 TAP `not ok` 行 >8 行，`parseFailureSignatures` 会产出空签名，使 baseline A/B 判 `changed` 而非 `exempt`——这是 driver 侧 A/B 的日志解析形状，不是本任务新增红。

**2026-12-13T11:14:33.910Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: not ok - server/modules/quay/tests/contracts/fleet-cli-contracts.test.ts:   AssertionError [ERR_ASSERTION]: status: $.interfaceSessions.sessions[0].reason: $.interfaceSessions.sessions[0].reason is number (expected string | null) [baseline A/B: HARD RED (changed-assertion) — the task's red set is NOT a subset of the develop baseline red set: added=lint,lint changed=server/modules/quay/tests/contracts/fleet-cli-contracts.test.ts]
- run_id：wk-prod-anchor
- session_id：a1aeabb3-bd1d-4f46-9bb4-b75b02c77dd0
