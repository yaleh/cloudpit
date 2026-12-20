/**
 * Session-store sub-package of `chat-session`.
 *
 * The store and the rows / window / delivery / slot / token-usage modules it composes moved out
 * of `hooks/` so that package stays a set of chat-session controllers rather than carrying the
 * whole store subsystem. The history-page fetch and the outline model live here too — the store
 * reaches both, and keeping them beside it is what lets the package stay acyclic.
 *
 * This barrel exposes the leaf's public entry modules. The internal row/window/delivery helpers
 * are not star-exported because `sessionStore` already re-exports the subset it publishes
 * (`SessionSlot`, `SessionStatus`, `ScrubWindowPage`, `applyCommandLifecycleToRows`,
 * `residentPendingRow`); star-exporting them again would declare those names twice.
 */
export * from '@/modules/chat-session/store/core/sessionHistoryPage';
export * from '@/modules/chat-session/store/core/sessionOutline';
export * from '@/modules/chat-session/store/session/sessionStore';
