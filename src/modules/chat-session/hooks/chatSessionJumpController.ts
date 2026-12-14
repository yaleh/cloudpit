/**
 * Jump placement for one chat pane: the shared "load around, widen, place"
 * entry the sidebar search and the navigation rail use, the no-read variant for
 * a row the client already minted, and the search-target effect that resolves a
 * hit to an anchor id.
 *
 * Composed by `chatSessionController.ts` on the same shared hook runtime; the
 * viewport claim and placement stay in `transcriptScrollController.ts`.
 *
 * Command -> write path:
 *   jumpToMessage -> store window, totals, drawnMessageCount (+ viewport claim)
 *   jumpToLoadedMessage -> viewport claim (no store read)
 *   search-target effect -> jumpToMessage for the resolved hit
 */import { anchorIdOf, resolveSearchTargetAnchorId } from '@/modules/chat-session/scroll/transcriptSearchAnchor';
import { collapseMonitorEventRows, normalizedToChatMessages } from '@/modules/chat-session/hooks/useChatMessages';
import type { SearchTarget } from '@/modules/chat-transcript';
import type { SessionStore } from '@/modules/chat-session/hooks/useSessionStore';
import type { MutableRef, ReactFreeHooks } from '@/shared/hooks/hookRuntime';
import type { TranscriptViewportAuthorization } from '@/modules/chat-session/scroll/transcriptViewportOperationOwner';
import type { ProjectSession } from '@/shared/types';

/**
 * How many messages are loaded on each side of a jump target.
 *
 * Bounded on purpose: a jump is one window read around the id, never a read of
 * the whole transcript. The reader extends the window from there by scrolling,
 * which is what the id-anchored `loadBefore`/`loadAfter` reads are for.
 */
const JUMP_WINDOW_BEFORE = 40;
const JUMP_WINDOW_AFTER = 40;

export type ChatSessionJumpArgs = {
  hooks: ReactFreeHooks;
  sessionStore: SessionStore;
  isActive: boolean;
  selectedSession: ProjectSession | null;
  isActiveRef: MutableRef<boolean>;
  activeSessionIdRef: MutableRef<string | null>;
  setHasMoreMessages: (value: boolean) => void;
  setTotalMessages: (value: number) => void;
  messagesOffsetRef: MutableRef<number>;
  setDrawnMessageCount: (action: number | ((previous: number) => number)) => void;
  beginJump: (anchorId?: string) => TranscriptViewportAuthorization;
  isOperationDataCurrent: (authorization: TranscriptViewportAuthorization) => boolean;
  cancelJump: () => void;
  placeJump: (anchorId: string, isStillCurrent: () => boolean) => void;
  /**
   * Reads newer pages until a short detached jump window fills the pane or reaches
   * the real tail. The scroll controller owns the read (and its in-flight guard);
   * a jump only names the session and how to tell it is still current.
   */
  fillShortWindow: (sessionId: string, isStillCurrent: () => boolean) => void;
};

export type ChatSessionJump = {
  jumpToMessage: (anchorId: string) => Promise<boolean>;
  jumpToLoadedMessage: (anchorId: string) => boolean;
};

export function createChatSessionJump(args: ChatSessionJumpArgs): ChatSessionJump {
  const {
    hooks,
    sessionStore,
    isActive,
    selectedSession,
    isActiveRef,
    activeSessionIdRef,
    setHasMoreMessages,
    setTotalMessages,
    messagesOffsetRef,
    setDrawnMessageCount,
    beginJump,
    isOperationDataCurrent,
    cancelJump,
    placeJump,
    fillShortWindow,
  } = args;

  /**
   * Places one transcript row in the viewport, on the user's behalf.
   *
   * The id — the row's transcript anchor — is the whole of the target: a turn is
   * addressed the way the server addresses it, so two turns that share a
   * millisecond are still two distinct destinations. The window is read around
   * that id rather than by pulling the whole transcript, so jumping into a long
   * conversation costs one bounded read and leaves the slot detached from the
   * tail, where rows arriving behind the reader buffer instead of dragging the
   * viewport back down.
   *
   * This is the one jump the sidebar search and the navigation rail share; there
   * is no second copy of "load around, widen, wait for the commit, scroll,
   * detach, highlight".
   *
   * Answers whether the id was found in the window that was read. The scroll
   * itself is placed on a later animation frame, so the answer means "the
   * transcript now holds this message and the viewport is being moved to it" —
   * which is exactly what a caller relaying a location request back to an
   * external client needs to report a message it could not find.
   */
  const jumpToMessage = hooks.useCallback(async (anchorId: string): Promise<boolean> => {
    const sessionId = activeSessionIdRef.current;
    if (!sessionId || !anchorId) return false;

    // A superseding jump takes the viewport from the previous one; the claim
    // lives in the controller, which owns the viewport's intent.
    const authorization = beginJump(anchorId);
    const stillHere = () => isActiveRef.current && activeSessionIdRef.current === sessionId;

    try {
      const slot = await sessionStore.loadWindowAround(sessionId, anchorId, {
        before: JUMP_WINDOW_BEFORE,
        after: JUMP_WINDOW_AFTER,
        canRequest: () => stillHere() && isOperationDataCurrent(authorization),
      });
      if (!stillHere()) {
        cancelJump();
        return false;
      }

      setHasMoreMessages(slot.hasMore);
      setTotalMessages(slot.total);
      messagesOffsetRef.current = slot.offset;

      // The store now holds the window the id was fetched into; resolving the
      // target's index there is what sizes the render window. `visibleMessages`
      // is a tail slice, so covering index N means rendering everything after it.
      const projected = collapseMonitorEventRows(
        normalizedToChatMessages(sessionStore.getMessages(sessionId)),
      );
      const targetIndex = projected.findIndex((message) => anchorIdOf(message) === anchorId);
      if (targetIndex < 0) {
        // The window came back without the id: the message does not exist (or is
        // past the end of the transcript), so nothing was placed.
        cancelJump();
        return false;
      }

      // The held window is the drawn window for a jump: the store bounded it
      // around the target (`trimWindowToCap`), so drawing all of it is what
      // guarantees the target row is on screen — there is no second window to
      // size here.
      setDrawnMessageCount(Infinity);

      // The target is inside the window by construction; the controller owns the
      // wait for React to commit the widened list, the placement write, the
      // intent it settles and the correction window that keeps the row centred
      // while the placeholders around it swap for real content.
      placeJump(anchorId, stillHere);
      // The around-window is bounded, and its work rows collapse into a single
      // segment: the drawn rows can be shorter than the pane. With no overflow
      // there is no scroll report, so the gesture-driven newer read never runs
      // and the rows after the window stay unreachable. Extend the short window
      // toward its tail (bounded) until the pane is filled or the real tail is
      // attached, without touching the target's viewport position.
      fillShortWindow(sessionId, stillHere);
      // Found in the window and the placement is queued: the caller can report
      // the location as performed even though the scroll lands a frame later.
      return true;
    } catch (error) {
      console.error('Error jumping to a message:', error);
      cancelJump();
      return false;
    }
  }, [cancelJump, fillShortWindow, isOperationDataCurrent, placeJump, sessionStore]);

  /**
   * Places a row the store already holds without reading the server.
   *
   * A pending input in the outline is a live row this client minted; its id names
   * nothing the server can resolve, so `jumpToMessage`'s `around` read would not find
   * it. The row is already in the rendered window (it is the newest thing on screen),
   * so the same placement the shared jump uses puts the viewport on it.
   */
  const jumpToLoadedMessage = hooks.useCallback((anchorId: string): boolean => {
    const sessionId = activeSessionIdRef.current;
    if (!sessionId || !anchorId) return false;
    beginJump(anchorId);
    const stillHere = () => isActiveRef.current && activeSessionIdRef.current === sessionId;
    placeJump(anchorId, stillHere);
    return true;
  }, [beginJump, placeJump]);

  // Search navigation target: the sidebar hands a hit over as a snippet and a
  // timestamp on the session object. It is resolved to an anchor id against
  // what the client already holds — the loaded transcript and the session's
  // outline — and then placed by the same jump the rail calls. The full
  // transcript is never read just to resolve one hit.
  hooks.useEffect(() => {
    const session = selectedSession as Record<string, unknown> | null;
    const targetSnippet = session?.__searchTargetSnippet;
    if (typeof targetSnippet !== 'string' || !targetSnippet) return;
    const sessionId = activeSessionIdRef.current;
    if (!sessionId || !isActive) return;

    const targetTimestamp = session?.__searchTargetTimestamp;
    const target: SearchTarget = {
      snippet: targetSnippet,
      timestamp: typeof targetTimestamp === 'string' ? targetTimestamp : undefined,
    };

    let cancelled = false;
    const run = async () => {
      try {
        const loaded = collapseMonitorEventRows(
          normalizedToChatMessages(sessionStore.getMessages(sessionId)),
        );
        let anchorId = resolveSearchTargetAnchorId(target, loaded, sessionStore.getOutline(sessionId));
        if (!anchorId) {
          const outline = await sessionStore.fetchOutline(sessionId);
          if (cancelled) return;
          anchorId = resolveSearchTargetAnchorId(target, loaded, outline);
        }
        if (!anchorId || cancelled) return;
        void jumpToMessage(anchorId);
      } catch {
        // An unreachable outline leaves the hit unresolved rather than
        // scrolling somewhere plausible, which would claim a hit that is not.
      }
    };
    void run();
    return () => {
      cancelled = true;
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedSession, isActive]);

  return { jumpToMessage, jumpToLoadedMessage };
}
