import type { ApprovalSessionDigest, PermissionMode } from '@/shared/types';
import { createSnapshotStore } from '@/shared/utils';

/**
 * The approval card's React-free controller: the summary readout and the
 * quick-exit action, with no dependency on React.
 *
 * WHY IT EXISTS. The card shows two things that are not the card itself: how
 * many approvals are pending and who settled the rest, and a one-tap way out of
 * a card storm. Both are rules — when to read, what an unknown reading looks
 * like, which decision a quick exit sends and in what order it changes the
 * composer mode. Keeping them in a component would make every one a piece of
 * `useState`/`useRef` that only a rendered card can exercise.
 *
 * The snapshot is deliberately *not* defaulted to zero. `digest` stays `null`
 * until a real reading arrives, and a failed read sets `status: 'failed'` with
 * a `null` digest, so the summary hides rather than claiming "0 pending" for a
 * provider that never answered.
 *
 * Readers subscribe through `getSnapshot`/`subscribe` (the banner binds them
 * with `useSyncExternalStore`). `setContext` is the single input path: it
 * compares the provider/session/pending set and re-reads only when something
 * the summary describes actually changed.
 */
export type ApprovalDigestStatus = 'idle' | 'loading' | 'ready' | 'failed';

export type ApprovalDigestSnapshot = {
  /** `'ready'` with a non-null digest is the only state that renders numbers. */
  status: ApprovalDigestStatus;
  /** The latest real reading, or `null` while none has arrived / the read failed. */
  digest: ApprovalSessionDigest | null;
};

/** What the controller needs from outside: the API read and the two card writes. */
export type ApprovalsControllerDeps = {
  /** Reads one session's digest; `null` means the provider reported no reading. */
  readApprovals: (provider: string, sessionId: string) => Promise<ApprovalSessionDigest | null>;
  /** Answers the pending requests the card matched. */
  decide: (requestIds: string[], decision: { allow: true; scope: 'always' }) => void;
  /** Applies the quick-exit mode to the composer. */
  selectPermissionMode: (mode: PermissionMode) => void;
};

export type ApprovalsController = {
  getSnapshot: () => ApprovalDigestSnapshot;
  subscribe: (listener: () => void) => () => void;
  /** Re-arms a controller disposed by a StrictMode cleanup. */
  activate: () => void;
  /** The single input path: provider, session and the pending request ids. */
  setContext: (context: {
    provider: string | null;
    sessionId: string | null;
    pendingRequestIds: readonly string[];
  }) => void;
  /** Forces a read of the current context (exposed for a manual refresh). */
  refresh: () => void;
  /**
   * Answers the matching pending requests with the persistent scope, then
   * switches the composer to `mode`. The decision goes first: the request must
   * be settled before the mode change makes the card disappear.
   */
  quickExit: (requestIds: readonly string[], mode: PermissionMode) => void;
  dispose: () => void;
};

const IDLE_SNAPSHOT: ApprovalDigestSnapshot = { status: 'idle', digest: null };

/** Builds one controller per rendered card; the banner owns its lifetime. */
export function createApprovalsController(deps: ApprovalsControllerDeps): ApprovalsController {
  const store = createSnapshotStore<ApprovalDigestSnapshot>(IDLE_SNAPSHOT);
  let provider: string | null = null;
  let sessionId: string | null = null;
  let contextKey: string | null = null;
  // Guards a late answer: a read that settles after the context changed (or the
  // card unmounted) must not repopulate the surface for a conversation left behind.
  let requestSequence = 0;

  const refresh = (): void => {
    const targetProvider = provider;
    const targetSession = sessionId;
    if (!targetProvider || !targetSession) {
      store.publish(IDLE_SNAPSHOT);
      return;
    }
    const sequence = ++requestSequence;
    store.publish({ status: 'loading', digest: store.getSnapshot().digest });
    void deps.readApprovals(targetProvider, targetSession).then(
      (digest) => {
        if (sequence !== requestSequence || store.isDisposed()) return;
        store.publish({ status: 'ready', digest });
      },
      () => {
        if (sequence !== requestSequence || store.isDisposed()) return;
        // A refused read is not a zero: hide the summary instead of inventing one.
        store.publish({ status: 'failed', digest: null });
      },
    );
  };

  return {
    getSnapshot: store.getSnapshot,
    subscribe: store.subscribe,
    activate: store.activate,
    setContext: ({ provider: nextProvider, sessionId: nextSessionId, pendingRequestIds }) => {
      const nextKey = [
        nextProvider ?? '',
        nextSessionId ?? '',
        ...pendingRequestIds,
      ].join('\u0000');
      provider = nextProvider;
      sessionId = nextSessionId;
      if (nextKey === contextKey) return;
      contextKey = nextKey;
      refresh();
    },
    refresh,
    quickExit: (requestIds, mode) => {
      deps.decide([...requestIds], { allow: true, scope: 'always' });
      deps.selectPermissionMode(mode);
    },
    dispose: () => {
      requestSequence += 1;
      // A StrictMode cleanup disposes and the second mount re-arms. The input is
      // the same, but the read that was in flight when the cleanup ran is now
      // ignored (its sequence is stale), so forgetting the key makes the re-armed
      // controller read again instead of leaving the summary empty forever.
      contextKey = null;
      store.dispose();
    },
  };
}
