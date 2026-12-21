/**
 * The workspace's history reads, offered to the transcript-source ledger.
 *
 * Every read opens a request chain before it starts and accepts the page it
 * lands under that chain, so a response whose chain is no longer the newest one
 * is refused — that is how a stale response never replaces the rows on screen.
 * The store is bumped after each accept because the ledger is not a React
 * subscription; the pane re-reads `getSourceAccess` on that bump.
 *
 * Kept beside the workspace (not inside it) so the workspace file states the
 * composition and this leaf states the rule.
 */
import type { SessionStore } from '@/modules/chat-session/store/session/sessionStore';
import type { SessionSlot } from '@/modules/chat-session/store/core/sessionStoreSlot';
import type { TranscriptSourceAccessLedger } from '@/modules/chat-session/store/core/sessionSourceAccess';

/** The four history reads whose pages the ledger accepts. */
export type SourceAccessReadOverrides = Pick<
  SessionStore,
  'fetchFromServer' | 'fetchMore' | 'refreshLatestFromServer' | 'jumpToLatest'
>;

export function createSourceAccessReads({
  sourceAccess,
  store,
}: {
  sourceAccess: TranscriptSourceAccessLedger;
  store: SessionStore;
}): SourceAccessReadOverrides {
  const accept = (
    sessionId: string,
    chain: number,
    slot: SessionSlot | null | undefined,
  ): void => {
    if (!slot) return;
    sourceAccess.accept(sessionId, chain, {
      messages: slot.serverMessages,
      sourceAvailability: slot.sourceAvailability,
    });
    store.notifySession(sessionId);
  };

  return {
    fetchFromServer: (sessionId, opts) => {
      const chain = sourceAccess.begin(sessionId);
      return store.fetchFromServer(sessionId, opts).then((slot) => {
        accept(sessionId, chain, slot);
        return slot;
      });
    },
    fetchMore: (sessionId, opts) => {
      const chain = sourceAccess.begin(sessionId);
      return store.fetchMore(sessionId, opts).then((result) => {
        accept(sessionId, chain, result.slot);
        return result;
      });
    },
    refreshLatestFromServer: (sessionId, opts) => {
      const chain = sourceAccess.begin(sessionId);
      return store.refreshLatestFromServer(sessionId, opts).then((result) => {
        accept(sessionId, chain, result.slot);
        return result;
      });
    },
    jumpToLatest: (sessionId, opts) => {
      const chain = sourceAccess.begin(sessionId);
      return store.jumpToLatest(sessionId, opts).then((slot) => {
        accept(sessionId, chain, slot);
        return slot;
      });
    },
  };
}
