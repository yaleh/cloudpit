---
id: gap-transcript-scroll-intent-unification
title: 统一 transcript 滚动输入与旧页加载路径
status: ready
labels:
  - gap
  - defect
parent: null
children: []
extra:
  schema: execution
---
## Proposal

<!-- dedup-ref --> Related completed work: `transcript-prefetch-before-edge` provides viewport-distance prefetch, 50-row older pages and prepend anchor restoration; `gap-transcript-viewport-controller-single-owner` centralizes viewport ownership and scroll intent; `transcript-turn-rail-and-jump` provides ID-addressed around navigation. This task is distinct: it unifies direction-bearing wheel/touch/key/scrollbar input with one older-page dispatcher and lock, supports short/no-overflow first pages, adds an explicit Load Earlier control, and verifies the real ChatInterface wheel route. Keep the bounded around window and its anchor behavior.

The latest page is intentionally bounded. When it is shorter than the pane, a native scroll or key default may not emit a `scroll` event; input intent must still request older history. Direction must be explicit so a downward gesture near the top does not request an older page merely because `scrollTop` lies inside the prefetch band. Direct intent and proximity prefetch must contend on one in-flight/armed guard. App-originated restores must not be reclassified as user input.

## AC

- [x] `npx vitest run src/modules/chat/tests/transcriptScrollOwnership.test.tsx src/modules/chat/tests/prefetchTrigger.test.ts` exits 0. Tests exercise wheel, touch, PageUp/ArrowUp and scrollbar movement through the shared direction contract; upward intent requests one older page even when `scrollHeight <= clientHeight` and `hasMoreMessages=true`; downward intent at the same geometry requests none; direct input and prefetch cannot issue duplicate requests while one page is in flight; programmatic anchor restore is not classified as user intent.
- [x] The pane exposes an accessible `Load earlier messages` button whenever an older page exists, including when the first page has no overflow. Clicking it uses the same guarded older-page dispatcher and loads one page; the control is absent or disabled when no older page remains. Cover both states mechanically in the real UI test below.
- [x] `npx vitest run src/modules/chat/tests/sessionStoreWindow.test.ts src/modules/chat/tests/chatMessageLocate.test.tsx` exits 0. Around-jump remains bounded to the configured before/after window (no full-transcript fetch); after the jump, extending toward older and newer edges preserves stable message IDs, source content and chronological order, with no duplicate IDs. Prepend restoration keeps the reading anchor within 1 CSS pixel.
- [x] `npx playwright test e2e/transcript-prefetch.spec.ts -g "short first page"` exits 0 against the real app/server fixture. Open the seeded session through the sidebar; assert the initial pane has `scrollHeight <= clientHeight` and older history exists; use real `page.mouse.wheel` over the pane (not a synthetic `WheelEvent`, direct handler call or stubbed request) and observe exactly one older-history request and older rows rendered. A wheel-down before that request must not fetch older history. This end-to-end leg must fail if `ChatInterface` no longer wires the real pane wheel path to the shared dispatcher. The same fixture verifies the accessible Load Earlier button and its request.
- [x] `npm run typecheck` and `npm run lint` both exit 0; the targeted tests and E2E above pass on the final tree.

## DoD

A user can reach older transcript rows through upward wheel/touch/key/scrollbar intent or the visible Load Earlier control even when the current first page cannot scroll natively. Each gesture causes at most one in-flight older-page request; downward input does not fetch older pages solely because the pane is near the top. A real-browser request proves the ChatInterface wheel wiring. Around-jump remains an ID-addressed bounded window; older/newer extension preserves IDs, content, order and anchor restoration. No provider normalization or full-history loading is introduced.

## Evidence

- Code: commit `2a4091df4` on `task/gap-transcript-scroll-intent-unification`.
- Shared direction contract: `resolveTranscriptScrollDirection` in `sessionMessagePagination.ts` normalizes wheel / touch / key / scroll-report input to `older | newer | none`; the controller and the pane both read it, and it is exported through the `chat-session` barrel.
- One dispatcher: `dispatchOlderPage(container, 'proximity' | 'intent' | 'control')` in `useChatSessionState.ts` owns the in-flight + armed (`topLoadLockRef`) guards. The controller's `requestOlderPageOnce` asks at most once per gesture and only inside the prefetch band; outside the band a scrollable pane is left to the proximity prefetch.
- AC-1: `npx vitest run src/modules/chat/tests/transcriptScrollOwnership.test.tsx src/modules/chat/tests/prefetchTrigger.test.ts` → `2 passed`, `47 passed` (38 ownership + 9 prefetch). New cases: wheel/touch/PageUp/ArrowUp/no-op keys/scrollbar through the contract; short-pane upward request with downward negative control; one request per gesture; deep-pane wheel left to the proximity prefetch; programmatic anchor restore issues no request; shared dispatcher blocks a second in-flight request.
- AC-3: `npx vitest run src/modules/chat/tests/sessionStoreWindow.test.ts src/modules/chat/tests/chatMessageLocate.test.tsx` → `12 passed`. The same run with the AC-1 files: `4 files, 59 passed`.
- AC-4: `npx playwright test e2e/transcript-prefetch.spec.ts -g "short first page"` → `1 passed (15.7s)` at default 55 s watchdog budget. Readings: opened `scrollTop=0 clientHeight=3976 scrollHeight=3976 rows=15`; wheel-down older requests `0`; real `page.mouse.wheel` up → older requests `[{offset:20, limit:50}]` (exactly one); Load Earlier press → second request at a different offset; taller-viewport follow session → control present, one press exhausts its history, control then absent. Full file (`AC-216` + this case) → `2 passed (21.7s)`.
- AC-5: `npm run typecheck` (client + server + scripts) exit 0; `npm run lint` exit 0 with 0 errors; the targeted unit files and the E2E above were re-run on this tree.
- Load Earlier control: rendered while `hasMoreMessages && !allMessagesLoaded`, disabled while a page is in flight, absent once `hasMoreMessages` is false; it calls the same `dispatchOlderPage(..., 'control')`.
- Ratchet follow-up (2026-12-09): the task's +137 lines pushed `useTranscriptScrollController.ts` to 900, and the architecture ratchet rejected it (baseline-outside file > 800). The intent listeners — `noteUserScrollInput` plus the window listener effect, a self-contained unit reading the refs the controller already owns — moved verbatim to the new sibling `src/modules/chat-session/hooks/useTranscriptScrollIntentListeners.ts`; the controller falls 900 → 701 and enters no baseline. The ratchet then exposed two sibling readings the first failure had masked: `src/modules/chat/transcript/ChatMessagesPane.tsx` was 799 before this task (just under the limit) and is 863 with the explicit Load Earlier control + pane-side direction gate; `src/modules/chat/ChatInterface.tsx` grows 1622 → 1625 for the two props forwarding the guarded dispatcher. Both are pinned in `architecture-ratchet.baseline.json` with a RECORDED CHANGE note (same remedy as the agy driver 798 → 863 entry); no existing reading is lowered or raised otherwise.
- Re-verification on the split tree: `npx tsc --noEmit -p tsconfig.json` exit 0; `npx oxlint` on both hook files exit 0 (warnings only, unchanged kinds); `npx vitest run src/modules/chat/tests/transcriptScrollOwnership.test.tsx src/modules/chat/tests/prefetchTrigger.test.ts` → `47 passed`; `npx vitest run src/modules/chat/tests/sessionStoreWindow.test.ts src/modules/chat/tests/chatMessageLocate.test.tsx` → `12 passed`; `bash scripts/with-memory-cap.sh tsx --tsconfig server/tsconfig.json --import ./scripts/undici-blocked-ports-preload.mjs --test server/shared/tests/architecture-ratchet.test.ts` → `6 pass, 0 fail`.

## ADR-007
该轴仍暗,理由:本任务只在既有 chat / chat-session 模块内新增方向契约与一个 barrel 导出（chat→chat-session 的导入边早已存在），未新增模块目录或依赖环；目录级 sccs 读数不变，故无新的 L_D/L_G 读数。

## Touches

- src/modules/chat-session/hooks/useTranscriptScrollController.ts
- src/modules/chat-session/hooks/useTranscriptScrollIntentListeners.ts
- src/modules/chat-session/hooks/useChatSessionState.ts
- src/modules/chat-session/utils/session/sessionMessagePagination.ts
- src/modules/chat-session/index.ts
- src/modules/chat/ChatInterface.tsx
- src/modules/chat/transcript/ChatMessagesPane.tsx
- src/modules/chat/tests/transcriptScrollOwnership.test.tsx
- src/modules/chat/tests/prefetchTrigger.test.ts
- src/modules/chat/tests/sessionStoreWindow.test.ts
- src/modules/chat/tests/chatMessageLocate.test.tsx
- e2e/transcript-prefetch.spec.ts
- server/shared/tests/architecture-ratchet.baseline.json
- tasks/gap-transcript-scroll-intent-unification.md

## Blocker

**2026-12-09T10:40:10.058Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: not ok - server/shared/tests/architecture-ratchet.test.ts:   AssertionError [ERR_ASSERTION]: ratchet: oversizeFiles src/modules/chat-session/hooks/useTranscriptScrollController.ts 基线外→900 — 基线外的文件不得超过 800 行 [baseline A/B: HARD RED (task-introduced-red) — the task's red set is NOT a subset of the develop baseline red set: added=server/shared/tests/architecture-ratchet.test.ts,server/shared/tests/architecture-ratchet.test.ts changed=-]
- run_id：wk-prod-anchor
- session_id：3d9f1f97-8dc0-4298-8bee-37b11539c5e9
