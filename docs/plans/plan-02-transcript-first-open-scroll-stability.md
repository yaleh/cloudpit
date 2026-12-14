# Plan 02: Transcript Semantic Anchor Stability

## Overview

Implement a pane/session-scoped viewport operation owner that preserves the same semantic transcript anchor at the same pane-relative coordinate (within 2 CSS px) through every non-explicit data and layout change. `scrollTop` and scrollbar thumb may change to compensate; they are actuator diagnostics, not the invariant. Trusted user scrolling, explicit message jumps (including Your inputs), explicit bottom/latest, and one-time session-open initialization may establish an anchor. Ordinary prefetch, prepend, stream/refresh, local window widening, lazy-row/group geometry and pane resize preserve it. Two-viewport prefetch remains allowed but does not itself own viewport placement. `writeScrollTop` remains the sole application writer, SessionStore owns data, LazyMessageRow owns row measurement, WorkSegments stay collapsed, and existing page sizes/caps remain unchanged. Use isolated source browser/service acceptance only; do not modify, build, publish or restart live `:3001`.

## Expected Change Surfaces

Candidate new helpers: `src/modules/chat-session/scroll/transcriptSemanticAnchor.ts` (capture/resolve semantic viewport identity and pane offset) and `src/modules/chat-session/scroll/transcriptViewportOperationOwner.ts` (session/generation/owner/input-sequence policy). Migrate/retire DOM-node semantics in `transcriptScrollGeometry.ts` and `transcriptRestoreAnchor.ts`, and coordinate or replace `transcriptFirstOpenSettle.ts`; these cannot remain independent placement authorities. Integrate through `transcriptScrollController.ts`, `useTranscriptScrollIntentListeners.ts`, and all concrete data/window owners: `chatSessionController.ts`, `chatSessionScrollController.ts`, `chatSessionWindowController.ts`, `chatSessionLifecycleController.ts`, `chatSessionJumpController.ts`, `chatSessionAttachedLatestFill.ts`, `chatSessionShortWindowFill.ts`, and `sessionStore.ts`. This includes ordinary `fetchMore`, detached `loadBefore`/`loadAfter`, first-open fill, short detached fill, Load All, export's `loadFullTranscript` store replacement, tail refresh/stream append, `jumpToLatest`, reactivation and explicit jumps. Publish a unique viewport projection identity (distinct from server `messageAnchorId`) for split/synthetic rows, WorkSegment members and `PendingResidentMessage` via the projection layer, `LazyMessageRow.tsx` and `ChatMessagesPane.tsx`; define activity/empty-pane anchor selection. Tests include semantic resolver/operation-owner units, existing scroll ownership, session controller/store window, transcript restore geometry, initial settle, lazy row, WorkSegment key/expansion, projection split-row identity, and `e2e/transcript-follow.spec.ts`. Update `docs/architecture/04-message-store-and-lazy-loading.md` and `05-scrolling.md` only after acceptance. Preserve unrelated `docs/evidence/gap-agy-fork-real-acceptance.json` and `prototypes/`.

## Phases

### Phase 1: Pin the invariant with failing tests

#### Objectives

- Define anchor identity and pane-relative coordinate as the measured contract.
- Demonstrate current failure on each relevant operation family before production edits.

#### Stages

1. Add a browser/DOM ledger fixture that records semantic anchor IDs, WorkSegment member mapping, pane-relative rects, trusted input sequence, operation/request IDs, app writes (requested and applied), browser scroll reports, row measurement/layout states and pane/content geometry.
2. Add failing component tests for non-explicit prepend/prefetch, explicit Load Earlier, Load All, local show-earlier/show-all, first-open fill, detached older/newer reads, tail refresh/stream append, pane resize, lazy-row remount and WorkSegment singleton/group/key changes. Assert same semantic anchor and offset within 2 CSS px; permit scrollTop changes.
3. Add `src/modules/chat/tests/transcriptProjectionIdentity.test.tsx` proving one task-notification source row projected into multiple visible rows receives distinct stable viewport identities. Include duplicate/missing provider-ID cases and a negative control for an identity collision.
4. Add operation race tests for trusted input during outstanding automatic and explicit reads, a session switch before response, superseding jump, and geometry settling after takeover. A stale operation must never write the viewport after ownership loss, even when a data commit is allowed.
5. Add positive controls where Your inputs/search/location selects its requested semantic target and explicit bottom selects the latest target. User wheel/drag changes the anchor to the row at the final gesture position.
6. Add controls for same-timestamp rows, lazy wrapper remount, group member entering/leaving a collapsed group, export/loadFullTranscript replacing the store projection, and explicit permanent anchor loss/truncation. No control may silently use total-height delta as success.
7. Record the current browser-native scroll anchoring effect separately from JS writes. The tests must not prejudge which mechanism will own a particular correction until Phase 3's real-Chromium experiment.

#### Acceptance Criteria

- Focused tests fail on current behavior for the intended anchor drift/identity-loss/race, not due to missing layout fixtures.
- A prepend test shows scrollTop/thumb may change while the same semantic anchor offset remains invariant.
- User-input and explicit-jump positive controls verify intentional anchor replacement; non-explicit negative controls verify no replacement.

#### Dependencies

None. Do not modify production code until red assertions and their causes are confirmed.

### Phase 2: Semantic anchor identity and resolver

#### Objectives

- Make anchor identity survive React nodes, projections and group regrouping.
- Give anchor loss explicit outcomes.

#### Stages

1. Implement a pure viewport projection identity distinct from server `messageAnchorId` (which must remain the around-jump key). Build it from stable source-row lineage plus a projection-role/ordinal discriminator, so task-notification/result and other one-to-many projections are unique and stable. Ordinary persisted rows use store reconciliation identity; live/persisted transitions require verified explicit mapping. Collapsed groups publish the set of member viewport identities, and a captured member continuity key resolves through a changed group key to the visible header geometry.
2. Capture from the permanent LazyMessageRow wrapper, not nested `.chat-message`. The coordinate reference must be consistent before and after mount/unmount. For a visible collapsed segment, the actual geometric anchor is its one rendered group header; retain a stable member ID only as the continuity key that maps old header to a regrouped header. Do not claim a hidden member has its own rect or member-relative pixel offset. Expansion/collapse must map header continuity to the corresponding visible member wrapper or back.
3. Handle transitions between a streamed row and persisted row. Verify canonical ID stability or add an explicit old-to-new mapping at the projection boundary; do not assume `blockKey` is available in all providers without checking actual message shapes. Give every visible pending-resident message a stable message ID; the activity/status row is excluded from anchor candidates and resolves capture to the nearest transcript message, while an empty pane stays in explicit session-open bootstrap until a row exists.
4. Define resolver outcomes `resolved`, `temporarily-unmounted`, `identity-transition`, and `deleted-mapped-neighbor`. Temporary absence waits for the commit/next frame under the same operation. Live-to-persisted transition requires an explicit identity map proven by source data. If the message was genuinely removed/truncated with no transition, map to the nearest surviving predecessor in transcript order at the same pane offset, record the residual and `deleted-mapped-neighbor` outcome, and do not count it as original-anchor preservation. No timestamp-only lookup absent uniqueness proof and no silent height-delta fallback.
5. Unit-test collision, timestamp ties, member-to-new-group mapping, singleton/group transitions, lazy mount, and live-to-persisted identity.

#### Acceptance Criteria

- Every visible transcript row/group wrapper can expose stable semantic identity; placeholders preserve identity.
- The resolver preserves the ordinary message identity, or preserves the visible WorkSegment-header continuity via its captured member key and maps the geometry to the current header. Stream/persistence transitions are explicitly mapped; deletion mapping is separately reported with residual and is not counted as invariant pass.
- Row geometry/measurement provenance remains entirely owned by LazyMessageRow.

#### Dependencies

Phase 1.

### Phase 3: Operation owner, data/viewport permissions, and one correction authority

#### Objectives

- Give every viewport-affecting operation a session-scoped generation and explicit owner.
- Preserve anchors across asynchronous reads and layout without competing corrections.

#### Stages

1. Implement a React-free operation owner with session key, monotonically increasing generation, owner kind (`session-open`, `user-scroll`, `prefetch`, `explicit-page`, `jump`, `bottom`, `restore`), semantic anchor/offset, trusted-input sequence, and outstanding operation IDs. Define atomic transitions for begin, capture/refresh, takeover, supersession, commit, release and anchor loss.
2. Route every app placement through the existing sole `writeScrollTop` only after its operation token is current. Trusted input advances sequence and cancels stale correction rights synchronously in the capture listener before React layout/passive effects. Session switch invalidates all prior tokens. One generation owner must not be cleared by an older operation's `finally`.
3. Split request data policy from viewport policy. `fetchMore`, `loadBefore`, `loadAfter`, Load All, export, refresh, first-open fill and short-window fill each keep intended data commit rules. Every response rechecks its data predicate. Export uses a non-mutating full-history read and cannot replace the rendered projection. Regardless of whether data commits, only the current viewport generation/input sequence may arm or apply anchor correction. Explicit Load Earlier input during its request cancels restoration; a data result may still commit if its data policy remains valid.
4. Capture/refresh the semantic anchor at the right transaction boundary: ordinary prefetch records the anchor current when request begins and, if user movement follows, the gesture establishes a newer generation; the response cannot replay the stale capture. At commit, resolve the still-current semantic anchor against the newly committed projection and restore its current coordinate, not a stale DOM node or request-time coordinate.
5. Treat session-open initialization as a finite operation: initialize at the latest tail once, fill bounded older pages (20 initial, 50/page, cap 8), then convert `tail` into the concrete last message ID + pane-relative offset and release. If input takes over before settle, synchronously resolve tail to the latest rendered message anchor or enter `bootstrap-unresolved` until a row is available; this state grants no further tail-follow writes. Thereafter stream/refresh/ordinary geometry changes preserve that concrete anchor; they do not implicitly follow new tail rows. Explicit bottom/latest starts a new tail operation.
6. Route ordinary append/refresh/reflow, lazy-row and content-visibility geometry, group regrouping, activity row changes, composer/keyboard/pane resize, and prepend commits through one anchor-maintenance reporter. Resize/mutation observers report; only the active owner corrects. Stable release requires anchor resolution and unchanged pane/content/visible-row geometry for three frames; a bounded timeout records residual and never reports success if anchor was lost.
7. Real Chromium acceptance found native anchoring can apply a second offset change after JS correction. Keep the arbitration pane/owner-scoped: use `overflow-anchor: none` while a concrete semantic owner is active and restore the previous inline value on session reset. When browser clamping cannot reach the target, add only the measured missing range through the content pseudo-element; shrink/remove it as layout supplies sufficient range or explicit replacement clears it. Verify no double correction and immediate user takeover across additional geometry cases.
8. Remove obsolete DOM-node restore and implicit height-delta “success” paths after all callers are migrated. Keep jump correction target-specific and generation-checked.

#### Acceptance Criteria

- Every non-explicit operation preserves semantic anchor identity/offset within 2 CSS px through prepend, grouping change, row remount/measurement, refresh/stream growth, local widening, resize and tab activation.
- A user input or explicit replacement invalidates old operation writes before the next frame; async stale responses cannot restore an old anchor.
- Data commit and viewport write decisions are independently testable; allowed data commits do not imply viewport ownership.
- Only the current operation owner can authorize a write; every app write still uses the single low-level writer.
- Native/browser and JS corrections are experimentally arbitrated so the same geometry change is not corrected twice.

#### Dependencies

Phase 2.

### Phase 4: Focused integration and static validation

#### Objectives

- Verify each operation family and unaffected data/row-geometry contracts before live browser acceptance.

#### Stages

1. Run the complete focused contract set: `npm run test:client -- src/modules/chat-session/tests/transcriptSemanticAnchor.test.ts src/modules/chat-session/tests/transcriptViewportOperationOwner.test.ts src/modules/chat/tests/transcriptProjectionIdentity.test.tsx src/modules/chat/tests/transcriptScrollOwnership.test.tsx src/modules/chat-session/tests/chatSessionController.test.ts src/modules/chat/tests/sessionStoreWindow.test.ts src/modules/chat/tests/useChatMessages.test.ts src/modules/chat/tests/liveRowIdentity.test.tsx src/modules/chat/tests/taskNotificationRow.test.tsx src/modules/chat/tests/lazyMessageRow.test.tsx src/modules/chat/tests/workSegmentKeyStability.test.tsx src/modules/chat/tests/workSegmentExpansionPersistence.test.tsx`. The new resolver/owner test files are created in Phase 1; existing restore/initial-settle placement tests are in `transcriptScrollOwnership.test.tsx`.
2. Run `npm run test:client -- src/modules/chat/tests/contentHeightModel.test.ts src/modules/chat/tests/lazyMessageRow.test.tsx`.
3. Run `npm run typecheck` and `npm run lint`; confirm commands actually select the intended tests and no collateral formatting/ratchet changes are hidden.
4. Extend the existing `e2e/transcript-follow.spec.ts` (retain manifest name) with deterministic cases for prefetch/prepend semantic anchor, group boundary change, slow response with continued input, explicit Load Earlier, Load All, tab reactivation, refresh/stream reflow, Your inputs replacement and bottom replacement.

#### Acceptance Criteria

- All focused tests, typecheck and lint pass.
- The browser spec asserts semantic anchor identity/offset and operation generations, not just `scrollTop` or final screenshots.
- Every production caller of `fetchMore`, `loadBefore`, `loadAfter`, `jumpToLatest`, restore and placement is either routed through the owner or explicitly proven not to affect the pane.

#### Dependencies

Phase 3.

### Phase 5: Isolated MCP-browser release acceptance

#### Objectives

- Verify actual trusted mouse/keyboard behavior, real network paging and Chromium geometry with causal ledgers.
- Keep the user's live account, transcript, and `:3001` untouched.

#### Stages

1. Before starting any process, unset `QUAY_E2E_DATA_DIR`, set `QUAY_E2E_MIN_FREE_MB` to an explicit positive numeric floor, call `resolveE2eDataDir()`, and assert `explicit === false`, positive `minFreeBytes`, and a measured non-null `availableBytes >= minFreeBytes`; record the path/bytes/source. Under that selected fresh run root isolate HOME/database/config/XDG, assert no `.env` or shared-profile credentials were copied, and seed short attached-latest plus long prepend-crossing WorkSegment fixtures. Start source server/Vite on distinct bound ephemeral loopback ports, with strict Vite port and network-origin assertions. Register an isolated account through that server, mint a short-lived test credential from the isolated DB only, and verify it against the isolated origin before browser use.
2. Install before app scripts an MCP page ledger for semantic anchor/member mapping and pane-relative rect each frame, trusted input sequence, operation generation/owner, every requested/applied write and stack, browser scroll reports/native anchoring, row geometry state, and history request/response/data commit/correction events.
3. Real mouse-wheel through the middle of the long transcript into two-viewport prefetch. The loaded count must increase while the same anchor remains within 2 CSS px. Continue scrolling during a deliberately delayed response; the final viewport must follow the user's last input while the response obeys its data policy.
4. Exercise visible row lazy mount/reflow, prepend that changes WorkSegment first member/group key, equal timestamps, local widening, Load Earlier, Load All, tab reactivation, refresh/stream append, pane resize, Your inputs/search jump and explicit bottom. Each non-explicit path holds the anchor; explicit paths replace it with the requested target.
5. Retain failing ledgers. Iterate one scoped change at a time and rerun applicable focused/static gates. Then perform two consecutive fresh isolated MCP browser runs against identical source/diff fingerprints.
6. In `finally`, clear isolated credentials, navigate the MCP page to about:blank, close it, and stop only server/Vite process groups whose PID/cwd/command line were recorded as owned by this run (including partial-start failures). Verify both allocated ports are free, no owned process remains, and the isolated credential no longer authenticates.

#### Acceptance Criteria

- The defining positive control proves early prefetch changes data count and scrollbar geometry without changing the semantic reading anchor.
- Slow-request + user-input control proves no stale viewport restoration after takeover.
- WorkSegment regrouping, LazyMessageRow geometry and pane resizing preserve anchor identity/offset without double compensation.
- Your inputs/search/bottom controls deliberately select the requested target/tail.
- Two fresh isolated MCP runs pass all anchor-ledger positive/negative controls on identical source fingerprints; unit/Playwright-only success is insufficient.
- Live `:3001`, its database and user transcript remain untouched; this task does not restart/deploy.

#### Dependencies

Phase 4. Any invariant failure returns to Phase 1–3.

### Phase 6: Architecture docs and final validation

#### Objectives

- Document only the architecture demonstrated by the verified implementation.

#### Stages

1. Update `docs/architecture/05-scrolling.md` with the operation owner, semantic anchor contract, generation/input precedence, explicit replacement actions, correction arbitration and sole writer.
2. Update `docs/architecture/04-message-store-and-lazy-loading.md` with separate data/viewport permissions, stable wrapper/member identity and unchanged pagination/window/row-measurement responsibilities.
3. Run focused tests, `npm run typecheck`, `npm run lint`, and relevant architecture/doc checks on the final source. Preserve unrelated dirty files and report unverified/deployment work honestly.

#### Acceptance Criteria

- Docs match actual symbols and the two fresh MCP ledgers; no stale scroll ownership descriptions remain in updated sections.
- All focused validation passes and only approved semantic-anchor paths/tests/docs changed.
- No commit, synchronization, deployment or live-service verification is claimed.

#### Dependencies

Phase 5.