# Transcript Scrolling

## Contract

The invariant is semantic, not numeric: during every non-explicit data or layout change, the same transcript anchor stays at the same coordinate relative to `.chat-messages-pane`, within 2 CSS px. `scrollTop` and the scrollbar thumb may change to keep that anchor visible. A trusted wheel, touch, key or scrollbar gesture establishes the user's resulting position; a message/location jump and the explicit bottom command deliberately select a new target. Prefetch, prepend, stream refresh, lazy-row geometry, WorkSegment regrouping, local window widening, tab reactivation and pane resize do not select a new anchor.

A session's first open is a finite tail initialization. When it settles, the tail is converted to a concrete semantic row anchor; later growth does not follow new messages implicitly.

## Ownership

`src/modules/chat-session/scroll/transcriptViewportOperationOwner.ts` holds the pane/session operation owner, generations, semantic anchor and trusted-input sequence. Data authorization and viewport authorization are distinct:

- The store checks data predicates before and after awaited history responses. A valid same-session page may commit after the reader scrolls; a newer data operation or session invalidates it.
- Only the current viewport generation may apply or continue a correction. Input takeover invalidates stale restore/jump/fill writes before the browser's default scroll action.
- An old operation's completion cannot settle or clear a newer operation.

`src/modules/chat-session/scroll/transcriptSemanticAnchor.ts` captures and resolves permanent `data-transcript-viewport-id` wrappers. Split projected rows have distinct viewport IDs, separate from server jump IDs. Collapsed WorkSegments publish member viewport IDs; the first captured member is the continuity identity and the visible header is its geometry. Temporary missing rows wait for a commit; deletion is explicit rather than silently falling back to timestamp or total-height delta.

`src/modules/chat-session/scroll/transcriptScrollController.ts` is the pane's sole JavaScript `scrollTop` writer. It receives synchronous trusted-input notifications from `useTranscriptScrollIntentListeners.ts`; subsequent scroll reports refresh the semantic anchor. Layout effects and resize observers report geometry to the active owner. The session/store controllers decide whether data may commit; the viewport controller decides whether it may move the pane.

## Correction authority

Default is native-first. With no app-owned operation in charge the pane keeps the browser's own scroll anchoring (`overflow-anchor` at its inline default), and ordinary reading — a wheel/touch/key/pointer gesture, a row above the viewport re-measuring — is left entirely to the browser: the app writes no `scrollTop` and runs no correction hold. A plain gesture therefore costs zero application writes, and a lazy row that changes height above the reader cannot bounce the viewport back.

Only an explicit operation takes the pane back and disables native anchoring for as long as it owns the viewport: a first-open bottom settle, an older-page prepend/restore, Load Earlier/Load All, a jump/search placement, and an explicit bottom/End. While such an operation is active, the controller sets `overflow-anchor: none` on that pane and performs the correction through its own writer. When the operation has settled, the controller restores the prior inline `overflow-anchor` value and hands the pane back to native anchoring; a tail-anchored follow is the one owner that keeps the tail (native anchoring would let the growing last row fall below the fold). This is pane/owner-scoped, not a global CSS change.

If the target scroll position is beyond the current clamp, the controller sets a temporary `--transcript-anchor-scroll-range` on the content wrapper. `src/index.css` exposes it as a non-interactive pseudo-element at the end of the content. The extra range is the minimum needed to place the anchor; it shrinks as ordinary content supplies the range and is removed on an explicit jump/bottom replacement or session reset. This allows the scrollbar to move without moving the user's anchor.

Restore holds re-resolve the semantic anchor across commits and row measurements. Every correction rechecks session, operation and input authorization. No-op writes are skipped. The row layer continues to own its measurement provenance; viewport correction does not mark estimated geometry as measured.

## Operation Paths

- Ordinary older-page prefetch and detached-window extension preserve the active semantic anchor. A page response may merge only while its data predicate remains current; it cannot reclaim viewport ownership.
- Explicit Load Earlier and Load All preserve the captured anchor only while their viewport authorization remains current. Later user input cancels correction, not necessarily a valid same-session data commit.
- `readFullTranscript` reads export rows without replacing or notifying the visible session slot.
- Search, Your inputs and location jumps resolve their requested server message, then place it through the jump owner. Superseded jump responses cannot overwrite newer data or place an older target.
- Explicit bottom/latest clears any temporary range, reads the tail when the slot is detached, and places the latest anchor only if the original bottom operation still owns the viewport.
- Fresh attached-latest fill may hold the tail only during its bounded session-open operation. Input takeover ends further fill and prevents stale tail placement.

## Verification

Focused contracts include `transcriptSemanticAnchor.test.ts`, `transcriptViewportOperationOwner.test.ts`, `transcriptViewportTakeover.test.tsx`, `transcriptProjectionIdentity.test.tsx`, `transcriptScrollOwnership.test.tsx`, `transcriptNativeScroll.test.tsx`, `lazyMessageRow.test.tsx`, `chatSessionController.test.ts` and `sessionStoreWindow.test.ts`. They cover identity, offset, generations, stale responses, projection collisions, explicit target replacement, input takeover, native-first ownership (a plain gesture and an ordinary row re-measurement cost zero application writes, while an explicit operation takes the pane and hands it back), and the row measurement latch (a confirmed row whose real layout changes keeps its placeholder height current).

`e2e/transcript-follow.spec.ts` exercises a real Chromium wheel request with the older-page response held. It records the request-time semantic identity and pane coordinate, releases the response, and asserts the same identity/coordinate after prepend and late row growth. It also records application writes, input events, response status, native-anchor policy and any temporary scroll-range compensation. The isolated e2e harness uses its own data directory and ports; it does not publish or restart `:3001`.
