# Proposal: Transcript Browsing Operation Coordination

## Status

**Partially superseded, 2026-12-21.** The headline policy — trigger older-page loading at the loaded-window top instead of a two-screen prefetch band — shipped before this record was filed: `9e915013f` added `OLDER_PAGE_TOP_EDGE_PX` and the superseded-contract note in `src/modules/chat-session/utils/session/history/sessionMessagePagination.ts`. The cursor-scoped failure latch is in `sessionHistoryOperation.ts`, the off-pane status surface in `useOlderHistoryNotice`/`OlderHistoryNotice`, and the end-to-end arms (delayed landing, latched 5xx + Retry, reload/reactivation, takeover, outline jump) are recorded in `docs/evidence/transcript-browsing-acceptance/latest.json` under AC-546.

Read the sections below as the reasoning that led to those changes, not as a pending policy change. This document creates no Goal or Task by itself; any residual gap must be filed through the quay ABI before implementation.

## Reconciliation (2026-12-21)

Checked against `HEAD` at filing time (`552dbd5e7`), matched to the six recommendations at the end of this document:

| Recommendation | Current state |
| --- | --- |
| 1. Top-edge policy and request gating | shipped (`9e915013f`); AC-546 records the edge request and the downward-gesture negative |
| 2. Failure latch and operation lifecycle | shipped (`sessionHistoryOperation.ts`); AC-546 records the latched 5xx, the bounded Retry and no passive re-attempt |
| 3. Viewport-wide loading/error projection | shipped; AC-546 records loading and error status while the in-flow bar is off-pane |
| 4. Semantic-anchor integration gap closure | shipped (`af999f3b3`); pinned by `transcriptSemanticAnchorIntegration.test.ts` |
| 5. Scrub lifecycle integration | not applicable: AC-218/219 were superseded and the drawn scrubber removed (`docs/evidence/transcript-browsing-acceptance/README.md`) |
| 6. End-to-end matrix and diagnostics | the AC-546 acceptance is that matrix; extend it only for behaviour it does not already record |

No residual gap is identified here. Re-audit the current tree before filing anything from this proposal.

## Decision

Automatic older-history loading does **not** prefetch at a distance of two viewport heights. It starts when a trusted upward movement reaches the loaded-window top edge (with only a small geometry tolerance needed to account for scroll quantization). The in-flow `Load earlier messages` control remains available as an explicit fallback, especially while a request is slow or after it fails.

This supersedes the two-viewport prefetch contract the older `sessionMessagePagination.ts` carried and the AC-216 evidence that measured it. Do not preserve the old two-viewport behavior behind an undocumented second path.

## Problem

Recent browser observations confirmed that a successful older-page load can move the in-flow bar out of the pane while the request is still in progress. The bar contains loading and error copy, while the separate pane-level notice is currently generated only after successful history growth. Consequently, the reader can see neither a pending request nor its failure. A browser-injected 500 also caused repeated retries while the pane remained in the old prefetch region; once early prefetch is removed, failure still needs an explicit cursor-scoped latch so repeated top scroll reports cannot become an accidental retry loop.

The broader transcript contract is semantic: absent an explicit target change or a trusted user gesture, preserve the same reading anchor at the same pane-relative coordinate. `scrollTop` and the thumb may move to preserve that coordinate. Existing architecture already documents this invariant and already has substantial ownership, identity, and geometry machinery; the next work should close the observed gaps rather than recreate that machinery.

## Existing Capabilities To Reuse

- `transcriptScrollController` is the sole application `scrollTop` writer and owns viewport operations, native-first policy, follow, semantic-anchor restore, first-open settle, and jump placement.
- `transcriptSemanticAnchor` uses stable viewport identities and WorkSegment member identities. Data authorization and viewport authorization are distinct, so an allowed same-session data commit need not retain permission to move the viewport.
- `olderPageDispatcher` shares an in-flight guard among proximity, intent, and explicit-control requests; explicit presses can occupy a one-slot queue. The top lock is released by later trusted input and has a top fallback.
- `sessionOlderPageRead` classifies failures, performs one bounded retry for transient errors, detects zero-progress, and preserves a failure result. Do not add a second retry layer.
- `selectOlderHistory` already models `loading`, `error`, `page`, `local`, and `exhausted`. Loading keeps the in-flow actions drawn; an explicit press can queue once.
- `useOlderHistoryNotice` and `OlderHistoryNotice` already provide a portalled success notice after counts grow and the in-flow bar is offscreen. Extend the lifecycle for loading and failure rather than adding a second older-history control.
- Scrubbing already has a pixel content-height model, continuous position mapping, latest-wins window reads, a bounded cache, and real-browser acceptance in AC-218/219. Preserve it as a distinct read strategy; do not replace it with top-edge pagination.
- Lazy row geometry already distinguishes measurement provenance and retains trusted heights through remount transitions. Keep row measurement owned by `LazyMessageRow`; the viewport layer must not treat mounted/pending-layout or CSS intrinsic fallback as measured geometry.
- Fresh attached-latest fill, detached-window `loadBefore`/`loadAfter`, Load all, local Show all/Show earlier, search/location jump, and explicit bottom each have different data semantics. They may share operation metadata and status projection, not one undifferentiated fetch algorithm.

## Invariants

1. **Reading stability:** for a non-explicit data or layout change, preserve the canonical semantic anchor and its pane-relative screen coordinate within the accepted tolerance. A changed `scrollTop` is not itself a failure.
2. **Explicit target replacement:** trusted user scrolling naturally chooses a new reading anchor; search/Your inputs/location jump and explicit latest/bottom deliberately select a new target.
3. **Single viewport correction authority:** ordinary reading uses browser-native anchoring and no application correction. A finite app-owned operation temporarily arbitrates geometry through the controller's single writer. Never let native anchoring and JS correction both compensate for the same change without an explicitly tested arbitration rule.
4. **Separate permissions:** data validity controls whether a page may update its session slot; viewport generation and input sequence control whether that operation may restore or reposition the pane.
5. **Top-edge loading:** no older request is issued merely because the viewport is within a multi-screen prefetch band. A qualified upward intent at the loaded-window top or explicit control can request a page, including when a short first page has no native overflow.
6. **Single flight and bounded retry:** one older-page request chain per session/window cursor at a time. The history reader owns the one automatic transient retry. After that budget or a zero-progress result is exhausted, latch failure for `(session, strategy, cursor/window revision)`; passive scroll reports do not retry it. Explicit Retry starts a new request id and retry budget. At most one explicit press may queue behind an in-flight page.
7. **Persistent feedback:** loading, exhausted retry/error, and success are operation outcomes. They remain visible outside the scrollable content while the corresponding operation is unresolved or its result notice is active. There remains exactly one in-flow older-history control.
8. **Drag lifetime:** a custom thumb drag has explicit `pointerdown → move/pause/move → pointerup|cancel` lifetime. During drag, pointer position is authoritative and stale follow/restore writes cannot pull the pane or thumb back. Native scrollbar support must not claim a pointer lifecycle that the browser does not expose.
9. **Geometry provenance:** only confirmed row geometry updates measured-height caches and content estimators. Row remount, WorkSegment regrouping, content visibility transitions, markdown/image growth, and pane resize are geometry events, not user intent.
10. **Finite operations:** restore, jump correction, and fresh-open fill end on stable geometry, cancellation/takeover, missing target, or a bounded deadline. An unresolved anchor/residual is reported as unresolved, never silently called a successful restore.

## Proposed Boundaries

### Input Adapter

Normalize wheel, touch, keyboard, pane scroll reports, explicit controls, and custom scrubber pointer events into source-tagged intents with monotone input sequence and, for drags, pointer/gesture identity. It does not do history reads or assign `scrollTop`.

### Viewport Coordinator

Reuse and complete the existing pane/session-scoped owner; do not create a competing controller. It owns viewport mode (`following`, `reading`, `dragging`), finite viewport operations, canonical anchor identity and pane-relative coordinate, generation/takeover checks, native/app compensation mode, and the sole application writer. It applies a correction only when its viewport token is current. Native-first remains the idle policy.

The canonical anchor is a stable projected message identity plus a consistent geometric reference. A collapsed WorkSegment anchor is identified by a stable member identity and resolved through the current member-to-group mapping; it is not identified by a transient DOM node, segment key, or timestamp alone. Capture and restore use the same permanent wrapper/geometry reference.

### History Operation Coordinator

Own one user-visible operation record: request id, session/data generation, strategy, source, cursor or target, attempt number, lifecycle state, result, and retry authorization. It unifies lifecycle, single-flight, stale-operation handling, status projection, and failure latching. It does not own DOM nodes, anchor coordinates, or scroll writes.

### Read Strategies and Store

Keep separate strategies for:

- attached tail older pages (offset page and total/overlap reconciliation);
- detached-window older/newer extension (boundary message identity);
- global scrub (around target, latest-wins, existing bounded cache);
- fresh attached-latest first-open fill (bounded page count, latest-tail anchor, cancels on takeover);
- Load all network read versus local Show all/Show earlier reveal.

The store remains DOM-free and returns typed `success`, `failure`, `aborted/stale`, or `no-progress` outcomes. It owns slot/cursor/merge consistency. Retry policy is applied once in the history reader; the operation coordinator latches the final result but does not retry underneath the reader.

### UI Projection and Diagnostics

The in-flow bar remains the only older-history control and shows current counts/actions. A fixed/portalled `role=status` surface projects loading while the request is pending, persistent error with an actionable Retry while failed, and a success reading after completion when the bar is offscreen. Dismissal is explicit and must not erase an unresolved failure.

A read-only interaction timeline correlates input source/sequence, viewport mode/operation/generation, semantic anchor and coordinate, row measurement state, app scroll writes and stack, native scroll reports, request cursor/attempt/status, and UI state. Diagnostics support attribution; they are not a second source of product state.

## Operation Rules

### Top-Edge Older Page

Only an upward intent at the loaded-window edge (or explicit Load earlier/Retry) may begin an automatic older-page operation. A downward event near the top does not request history. A no-overflow first page still accepts upward wheel/key/touch intent directly. The request captures the current semantic anchor before awaiting data. A successful prepend may commit if its data predicate is valid; only the still-current viewport token may restore the anchor. Newer input invalidates that restore immediately but does not automatically discard valid same-session data.

### Loading and Failure

The status surface enters loading as soon as the operation is accepted, not after data growth. A transient failure gets the existing single bounded retry. On exhaustion or zero progress, set the operation to failed and latch its cursor. Top-edge scroll reports while latched do not issue another request. A visible/in-flow or fixed Retry explicitly clears/replaces that latch and starts a new request id. An explicit button press during an in-flight request queues at most one operation; proximity/scroll reports are never queued.

### Scrub Drag

Reuse the existing content-height model and scrub-window loader. Within the loaded window, map pointer fraction to pixel position and write through the viewport coordinator. Outside it, keep at most one read in flight; retain only the newest target, discard stale windows, and apply a result only if its target generation remains current. The thumb remains pointer-led during the drag. Pointerup commits immediately; there is no fixed post-release pause. This flow is separate from top-edge older-page reads.

### Geometry, Follow, and Jump

Ordinary row/layout changes preserve the concrete semantic anchor under native-first idle ownership. A user gesture synchronously revokes prior correction rights before browser default movement. Explicit jump gets a bounded correction window that tracks the target through trusted measured geometry and exits on takeover, target loss, stable settle, or deadline. Streaming growth/finalize must retain stable row identity and existing commit-phase follow behavior; it must not be reintroduced as a `chatMessages.length` heuristic. First-open fill is an explicit bounded session-open operation; reactivation restores the existing semantic reading rather than silently reinitializing to the tail.

## Verification Matrix

- Top-edge threshold: no request before the selected edge policy; upward at edge loads exactly one page; downward at edge loads none; short non-overflow first page still works; repeated gesture at top can request the next page without requiring a down-scroll.
- Delay/feedback: hold response; loading status remains visible after bar leaves viewport; one in-flight request; explicit press queues at most one; anchor screen coordinate stays stable unless a newer input takes over.
- Failure: first transient failure then success uses exactly two transport attempts; persistent 5xx exhausts at two attempts and remains visibly failed; repeated top scroll does not reissue; explicit Retry starts one new bounded chain; zero-progress is visible; abort/session switch is not shown as failure.
- Anchor/lifecycle: prepend, tab reactivation, reload, session switch, browser clamp, native anchoring, lazy-row remount, WorkSegment regrouping, pane/composer resize, fresh-open fill, and input-during-request. Assert anchor identity/coordinate and operation generation, not only `scrollTop`.
- Streaming/follow: whole-row arrival, in-place delta growth, finalize, pane shrink/growth, and sub-pixel upward gesture. Preserve current AC-106–111 behavior and commit-phase requirements.
- Scrub: custom thumb held across a pause then resumed; window-internal drag has zero fetches; outside-window drag has no overlapping requests, stale results never apply, pointer remains authoritative, release settles immediately; continuous pixel thumb length/position remain stable under lazy geometry estimation.
- Geometry provenance: mounted-pending-layout does not become measured; last trusted height survives remount; estimator never consumes CSS intrinsic fallback as a measured value.
- Status/UI: exactly one `[data-older-history]`; separate status surface has correct loading/error/success semantics on desktop and phone; local Show earlier is not mislabeled as network success.

Use deterministic unit tests for pure policy/state transitions and real Chromium evidence for actual pointer lifecycle, native anchoring, layout/ResizeObserver ordering, network delay/failure and visible status. Run the final acceptance against a fresh source build and record the frontend/server fingerprint; a task-local test spec alone is not proof of the deployed bundle.

## Goal and Task Recommendation

Create one outcome Goal only after mechanically rechecking the current `develop` tree and all existing AC/task ownership. The Goal should be about **stable, observable transcript browsing**, not “replace the scroll controller” or “rewrite pagination.” Suggested outcome ACs:

1. Non-explicit history/data/geometry changes preserve the same canonical semantic anchor at the same pane-relative coordinate within the chosen tolerance; explicit jump/latest and trusted user gestures are the only anchor replacements.
2. Automatic older-page requests begin only at the agreed loaded-window edge, never from the discarded two-viewport band; short non-overflow pages and explicit controls remain usable.
3. Every accepted history operation has a visible lifecycle; loading/error remain visible when the in-flow bar is offscreen; a failed cursor cannot auto-retry from passive scroll reports.
4. A scrub drag remains pointer-owned across pauses; in-flight window reads are single-flight/latest-wins and cannot apply stale targets.
5. Existing row geometry provenance, streaming follow, first-open fill, detached-window extension, jump correction, load-all/local reveal, and accessibility contracts remain valid.

Recommended child-task sequence, with concrete disjoint Touches after inspecting current `develop`:

1. **Top-edge policy and request gating.** Replace the two-viewport trigger with the agreed edge trigger; retain direction-aware intent for no-overflow panes; cover keyboard/wheel/touch/downward negatives, one page per gesture, top lock release, programmatic restore exclusion, and one-in-flight arbitration. Explicitly supersede/update AC-216 and related trigger criteria rather than silently changing their meaning.
2. **Failure latch and operation lifecycle.** Reuse typed history results and the existing bounded retry. Add cursor/revision-scoped failure latch, explicit Retry semantics, abort/stale distinctions, and one-slot explicit queue behavior. Prove persistent failure cannot be retriggered by proximity reports.
3. **Viewport-wide loading/error projection.** Extend the existing pane-level notice into a lifecycle status surface for loading, failure/Retry, and success; preserve exactly one in-flow control and the local/network distinction. Verify after anchor restore moves the bar out of view.
4. **Semantic-anchor integration gap closure.** Audit the current owner against the pane-coordinate invariant across page prepend, late row geometry, same-timestamp identities, WorkSegment regrouping, remount, tab/reactivation, input takeover, and stale operation completion. Create work only for gaps that fail current contracts; do not recreate the single writer, native-first policy, or row measurement owner. Bound settle and surface unresolved anchor residuals.
5. **Scrub lifecycle integration, only if a current-tree gap remains.** Reuse AC-218/219's pixel model, latest-wins loader and cache. Specifically validate true custom-thumb pointer capture through pause/resume/up/cancel, pointer-led thumb, immediate release, and isolation from top-edge older-page status/locks. Do not duplicate already-passing mechanisms.
6. **End-to-end matrix and diagnostics.** After implementation tasks merge, run cross-scenario fresh-browser acceptance for top paging, delayed and failed reads, scrub, reload/reactivation, streaming/layout changes, jump, and viewport takeovers. Add/read only operation diagnostics needed for attribution; require built frontend/server fingerprint and network/write/anchor ledger.

Tasks 1–3 can be separate only if their Touches and operation ABI are agreed first; otherwise create one contract/operation-surface task to prevent parallel competing state models. Task 4 should follow the source audit and may split by a specific failing invariant. Task 5 should be filed only if the current AC-218/219 evidence does not cover the actual shipped scrub path. Task 6 depends on all implementation tasks and owns no production behavior changes.

## Non-Goals

- No two-viewport older-page prefetch.
- No new generic “pagination framework” that erases the differences among tail pages, detached windows, scrub targets, fresh-open fill, Load all, and local reveal.
- No second viewport controller or second `scrollTop` writer.
- No global `overflow-anchor: none`, fixed timing workaround, row expansion, full transcript read for ordinary paging, or weakening of existing ACs to accommodate a changed implementation.
- No task/Goal creation by this proposal itself.
