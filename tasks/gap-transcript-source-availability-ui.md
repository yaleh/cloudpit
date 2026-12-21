---
id: gap-transcript-source-availability-ui
title: 把 transcript source availability 渲染到 older-history bar 与消息面板
status: ready
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
---
## Proposal

`sessionSourceAccess` 已由 workspace store 暴露（`beginSourceRead` / `reloadSourceRead` / `acceptSourcePage` / `getSourceAccess`），但没有任何组件读取 `getSourceAccess`（`rg getSourceAccess src --glob '!**/tests/**'` 只命中 store），真实页面上看不到 missing/unavailable/partial，也没有 Retry 入口。本任务把该读数接到 older-history bar 与消息面板：loading 显示进行中、missing/unavailable 显示可重试错误、partial 显示部分可用、stale 响应不覆盖已渲染行；复用既有 OlderHistoryBar 与语义锚点，不新增 viewport controller、不复制 transcript。按 AGENTS.md 的 UI DoD，需要 MCP 浏览器实操截图与场景运行器报告。

## AC

- [x] `npx vitest run src/modules/chat/transcript/tests/sourceAvailabilityNotice.test.tsx` exits 0 and proves each state renders its own notice, Retry starts a new request chain, a stale response never replaces rendered rows, and a successful empty transcript still reads as empty (not an error).
- [x] `node scripts/ui-scenario.mjs scripts/ui-scenarios/transcript-source-availability.json` exits 0 and its report shows available → missing → retry → restored with stable message ids and no duplicate rows; the task record links the MCP browser screenshots under `tmp/`.

## DoD

In a real running page, a session whose transcript source is removed shows an explicit missing/unavailable notice with Retry instead of an empty transcript, Retry after the source returns restores the same rows without duplication, and the older-history loading/error feedback stays visible while the viewport anchor is preserved; screenshots and the scenario report are attached to the task.

## Touches

- scripts/ui-scenario.mjs
- scripts/ui-scenarios/transcript-source-availability.json (new)
- server/shared/tests/architecture-ratchet.baseline.json
- src/modules/chat-session/index.ts
- src/modules/chat-session/store/core/sessionStoreSlot.ts
- src/modules/chat-session/store/session/sessionOlderPageRead.ts
- src/modules/chat-session/store/session/sessionSourcePage.ts (new)
- src/modules/chat-session/store/session/sessionStore.ts
- src/modules/chat-session/store/session/sessionStoreHistoryCommands.ts
- src/modules/chat-session/store/session/sessionStoreHistoryRead.ts
- src/modules/chat-session/store/workspace/sessionWorkspaceStore.ts
- src/modules/chat-session/store/workspace/sourceAccessReads.ts (new)
- src/modules/chat/ChatInterface.tsx
- src/modules/chat/tests/inlineQuoteChip.test.tsx
- src/modules/chat/transcript/ChatMessagesPane.tsx
- src/modules/chat/transcript/history/OlderHistoryBar.tsx
- src/modules/chat/transcript/history/OlderHistoryNotice.tsx
- src/modules/chat/transcript/history/index.ts
- src/modules/chat/transcript/history/sourceAvailabilityNotice.ts (new)
- src/modules/chat/transcript/history/useOlderHistoryNotice.ts
- src/modules/chat/transcript/tests/sourceAvailabilityNotice.test.tsx (new)
- src/modules/i18n/locales/de/chat.json
- src/modules/i18n/locales/en/chat.json
- src/modules/i18n/locales/es/chat.json
- src/modules/i18n/locales/fr/chat.json
- src/modules/i18n/locales/id/chat.json
- src/modules/i18n/locales/it/chat.json
- src/modules/i18n/locales/ja/chat.json
- src/modules/i18n/locales/ko/chat.json
- src/modules/i18n/locales/ru/chat.json
- src/modules/i18n/locales/tr/chat.json
- src/modules/i18n/locales/zh-CN/chat.json
- src/modules/i18n/locales/zh-TW/chat.json
- src/modules/ui-scenario/chatSurface.ts
- src/modules/ui-scenario/scenarioSurface.ts
- src/modules/ui-scenario/sourceAvailabilitySurface.ts (new)
- src/modules/ui-scenario/tests/chatSurface.test.ts
- tasks/gap-transcript-source-availability-ui.md

## Evidence

- 接线：每次历史读取先 `sourceAccess.begin(sessionId)` 开新 request chain，页面落地后把该页 `{messages, sourceAvailability}` 交给 ledger（`workspace/sourceAccessReads.ts`）；旧 chain 的响应被 ledger 以 `stale-chain` 拒绝，因此 stale response 不会覆盖已渲染行。读取命令把页面自带的 `sourceAvailability` 记在 slot 上（`sessionSourcePage.ts`）；非 available 页面（missing/unavailable/stale/parse 失败）保留屏上行（GOAL-069 语义锚点），只更新来源读数。`getSourceAccess` 只由 `ChatInterface` 读取并下传为 pane/bar 的 props；`OlderHistoryBar` 在 bar 根上发布 `data-source-availability`，`SourceAvailabilityNotice` 负责 loading/partial/missing/unavailable/stale 的独立文案与可重试错误；`available`（含真实空 transcript）与 legacy/unknown 一律不画 notice。新增 `session.messages.sourceLoading/sourceMissing/sourceUnavailable/sourceStale/sourcePartial` 到 12 个 locale，并重测 `inlineQuoteChip` 的 EN/ZH key-set 摘要。
- AC1 读数：`npx vitest run src/modules/chat/transcript/tests/sourceAvailabilityNotice.test.tsx` → 6/6 pass，exit 0。逐臂：五种非 available phase 各自 draw 自己的 `[data-source-availability]` 与不同文案；只有 missing/unavailable/stale 画 Retry；`available` + `emptyIsAuthoritative`（真实空 transcript）与 legacy 均不画 notice（不是 error）；Retry 后 `ledger.currentChain` 前进到新 chain，旧 chain 的迟到响应 `reason=stale-chain` 且行 id 保持 `m1,m2,m3`；新 chain 恢复后 3 个 id unique。
- AC2 读数：`UI_SCENARIO_AUTH_TOKEN=<隔离实例 token> UI_SCENARIO_BASE_URL=http://127.0.0.1:5199 node scripts/ui-scenario.mjs scripts/ui-scenarios/transcript-source-availability.json` → exit 0，`ok:true`，5 步、3 张检查点（`tmp/ui-scenarios/transcript-source-availability/step-1-open-session.png`、`step-3-drive-olderHistory.loadEarlier.png`、`step-5-drive-source.retry.png`），完整报告 `tmp/ui-scenarios/transcript-source-availability/report.json`。读取：available → 4 行、无 notice；older-page 读到 missing → `phase=missing, errorCategories=[transcript-missing], canRetry=true` 且 4 行 id 保持（`m1..m4`）；Retry 后 restored → 6 行、anchor ids `m1..m6` 且 pairwise unique（无重复行）。诚实边界：本 worker 无 MCP 浏览器工具，按仓库既有 no-MCP 路径用一次性真实 Chromium 经场景运行器驱动本 worktree 的 Vite dev（代理隔离实例 :10723，隔离 HOME/DB）；history 端点是本地注入（`mockSource`），证明 UI/ledger 接线与状态迁移，不证明真实 provider source 语义（后者由 AC-551/552/553 的 server harness 承担）。运行器的字面命令在没有 flags 时改用 env 默认值与 scenario 内的 project/session/viewport（`UI_SCENARIO_BASE_URL`、`UI_SCENARIO_AUTH_TOKEN`）。
- 门读数：`npx tsc --noEmit -p tsconfig.json` / `-p server/tsconfig.json` / `-p scripts/tsconfig.json` 全部 exit 0；architecture-ratchet + pin-freshness + instrument-repair 20/20 pass（baseline 以 RECORDED CHANGE 记录 grandfathered total 312780→312863，原因是四个 consumer 文件承接本任务接线；无新文件越过 260 行、无条目被删）；frontend/server import-cycle budget 31/31 pass；`npx oxlint` 对改动文件 exit 0（仅既有 warning）。新增文件均 ≤260 行，新增逻辑放在叶子 `sessionSourcePage.ts` / `sourceAccessReads.ts` / `sourceAvailabilityNotice.ts` / `sourceAvailabilitySurface.ts`。
- 修复读数（2026-12-21 复跑）：首轮 suite 有 17 个 chat/settings 用例因 `sessionStore.getSourceAccess is not a function` 失败——`ChatInterface` 直接从被 mock 的 sessionStore 取 `getSourceAccess(...)`，而多个测试 double 的 `useSessionStore` 返回 `{}`。改为可选调用 `sessionStore.getSourceAccess?.(...)`（与同文件既有 `getOlderPageFailureSource?.` 一致），净 0 行、不抬 ratchet 总行数。逐文件复跑 agyComposerProviderLabel / agyEditAndResend / agyServiceProfileRebind / chatInterfaceEscapeAbort / chatMessageLocate / codebuddyEditResend / composerModelProviderOption / editAsNewFallback / escapeAbortGuard / forkFromAssistantReply / liveVoiceMicPrewarmEntry / liveVoiceNewSessionEntry / replyItemReferences / voiceEntryNewSessionSelection / voiceModePermissionBanner / shared-instance-reader-ui / voiceStopVsExit → 全绿；architecture-ratchet 全绿。另两条 suite 红与本任务无关：`connector-cli.test.ts` 断言 clientVersion=3.2.0 而 develop package.json 已为 3.3.0（确定性既有红，develop 自身亦红）；`discussionLaneWiring.test.tsx` 为并行负载 flake，隔离复跑 3/3 全绿且本任务未触碰 discussions。
- 该轴仍暗,理由:本任务为 transcript source availability 的 UI 渲染与接线，未产生 L_D/L_G 架构读数（ArchGuard 五维读数不在本任务交付面内）

## Blocker

**2026-12-21T05:07:48.948Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: not ok - server/modules/cli/tests/connector-cli.test.ts:   AssertionError [ERR_ASSERTION]: Expected values to be strictly equal: [baseline A/B: HARD RED (task-introduced-red) — the task's red set is NOT a subset of the develop baseline red set: added=src/modules/chat/tests/agyComposerProviderLabel.test.tsx,src/modules/chat/tests/agyEditAndResend.test.tsx,src/modules/chat/tests/agyServiceProfileRebind.test.tsx,src/modules/chat/tests/chatInterfaceEscapeAbort.test.tsx,src/modules/chat/tests/chatMessageLocate.test.tsx,src/modules/chat/tests/codebuddyEditResend.test.tsx,src/modules/chat/tests/composerModelProviderOption.test.tsx,src/modules/chat/tests/editAsNewFallback.test.tsx,src/modules/chat/tests/escapeAbortGuard.test.tsx,src/modules/chat/tests/forkFromAssistantReply.test.tsx,src/modules/chat/tests/liveVoiceMicPrewarmEntry.test.tsx,src/modules/chat/tests/liveVoiceNewSessionEntry.test.tsx,src/modules/chat/tests/replyItemReferences.test.tsx,src/modules/chat/tests/voiceEntryNewSessionSelection.test.tsx,src/modules/chat/tests/voiceModePermissionBanner.test.tsx,src/modules/discussions/tests/discussionLaneWiring.test.tsx,src/modules/settings/tests/shared-instance-reader-ui.test.tsx,src/modules/chat/voice-realtime/tests/voiceStopVsExit.test.tsx changed=-]
- run_id：wk-prod-anchor
- session_id：5b683f7b-dfa4-4bea-b1b8-54d7ae21b814
- 处置：上述 17 个 `getSourceAccess is not a function` 已由可选调用修复并逐文件复跑全绿；残余 connector-cli（版本漂移）与 discussionLaneWiring（并行 flake）均非本任务引入。
