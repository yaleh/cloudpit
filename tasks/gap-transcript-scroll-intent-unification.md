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

- [ ] `npx vitest run src/modules/chat/tests/transcriptScrollOwnership.test.tsx src/modules/chat/tests/prefetchTrigger.test.ts` exits 0. Tests exercise wheel, touch, PageUp/ArrowUp and scrollbar movement through the shared direction contract; upward intent requests one older page even when `scrollHeight <= clientHeight` and `hasMoreMessages=true`; downward intent at the same geometry requests none; direct input and prefetch cannot issue duplicate requests while one page is in flight; programmatic anchor restore is not classified as user intent.
- [ ] The pane exposes an accessible `Load earlier messages` button whenever an older page exists, including when the first page has no overflow. Clicking it uses the same guarded older-page dispatcher and loads one page; the control is absent or disabled when no older page remains. Cover both states mechanically in the real UI test below.
- [ ] `npx vitest run src/modules/chat/tests/sessionStoreWindow.test.ts src/modules/chat/tests/chatMessageLocate.test.tsx` exits 0. Around-jump remains bounded to the configured before/after window (no full-transcript fetch); after the jump, extending toward older and newer edges preserves stable message IDs, source content and chronological order, with no duplicate IDs. Prepend restoration keeps the reading anchor within 1 CSS pixel.
- [ ] `npx playwright test e2e/transcript-prefetch.spec.ts -g "short first page"` exits 0 against the real app/server fixture. Open the seeded session through the sidebar; assert the initial pane has `scrollHeight <= clientHeight` and older history exists; use real `page.mouse.wheel` over the pane (not a synthetic `WheelEvent`, direct handler call or stubbed request) and observe exactly one older-history request and older rows rendered. A wheel-down before that request must not fetch older history. This end-to-end leg must fail if `ChatInterface` no longer wires the real pane wheel path to the shared dispatcher. The same fixture verifies the accessible Load Earlier button and its request.
- [ ] `npm run typecheck` and `npm run lint` both exit 0; the targeted tests and E2E above pass on the final tree.

## DoD

A user can reach older transcript rows through upward wheel/touch/key/scrollbar intent or the visible Load Earlier control even when the current first page cannot scroll natively. Each gesture causes at most one in-flight older-page request; downward input does not fetch older pages solely because the pane is near the top. A real-browser request proves the ChatInterface wheel wiring. Around-jump remains an ID-addressed bounded window; older/newer extension preserves IDs, content, order and anchor restoration. No provider normalization or full-history loading is introduced.

## Touches

- src/modules/chat-session/hooks/useTranscriptScrollController.ts
- src/modules/chat-session/hooks/useChatSessionState.ts
- src/modules/chat-session/utils/session/sessionMessagePagination.ts
- src/modules/chat/ChatInterface.tsx
- src/modules/chat/transcript/ChatMessagesPane.tsx
- src/modules/chat/tests/transcriptScrollOwnership.test.tsx
- src/modules/chat/tests/prefetchTrigger.test.ts
- src/modules/chat/tests/sessionStoreWindow.test.ts
- src/modules/chat/tests/chatMessageLocate.test.tsx
- e2e/transcript-prefetch.spec.ts
- tasks/gap-transcript-scroll-intent-unification.md