/**
 * Discussion sidebar containment (AC-477): the BACKEND query semantics that keep a
 * discussion out of the ordinary session stream until the user explicitly opens it,
 * fold each mainline's discussions into ONE collapsible collection, and make
 * open/return idempotent, reversible visibility writes.
 *
 * ## Why this is a server module and not a frontend filter
 *
 * "Hide the discussion rows in React" leaves the backend returning them: the list
 * response, the total count and the page slices are still polluted, and every
 * consumer (MCP, search, another client) sees a discussion as an ordinary session.
 * The decision this module owns is therefore applied to the rows the repository
 * read, BEFORE pagination and counting:
 *
 *  - {@link listRegularSessions} drops EVERY discussion session from the ordinary
 *    stream — opened or not. An opened discussion is surfaced through
 *    {@link resolveDiscussionSidebar}'s `openedDiscussions` stream instead, so it
 *    appears in the sidebar exactly once and never competes for an ordinary page slot.
 *  - Pagination and counts are computed over ordinary sessions only. Adding 500
 *    discussions leaves the ordinary page contents and `total` byte-for-byte
 *    unchanged; the discussion count is its own reading.
 *
 * ## One collapsible collection per mainline
 *
 * {@link resolveDiscussionSidebar} returns at most ONE collection per source
 * (mainline) session, no matter how many anchors or discussions it carries. The
 * collection is `collapsed: true` by default; opening a discussion changes its
 * visibility, never the collection's shape or the discussion's read-only flag.
 *
 * ## Visibility is the ONLY thing these writes change
 *
 * {@link openInMain} / {@link returnToLane} set `sidebarVisible` and nothing else.
 * Every other field — `readOnly`, `active`, the source session, the anchor, the
 * fork session id, and the record itself — is carried through by spread, so the
 * history is retained on return and an ended discussion stays ended. Both writes
 * are idempotent: a repeat call reports `changed: false` and returns the same
 * records array.
 *
 * Consumers: the discussion routes / app-integration wiring (AC-480) call
 * {@link resolveDiscussionSidebar} for the sidebar payload and the two writes for
 * the open/return actions; the criterion in
 * `tests/discussions-sidebar.test.ts` drives all of it.
 */

/** The superset of fields the sidebar needs from a session row the repository read. */
export type SidebarSessionRow = {
  readonly id: string;
  readonly updatedAt: number;
};

/**
 * How a discussion record names its own (forked) session. The records module names
 * the fork either `sessionId` or `forkSessionId`; accepting either keeps this
 * visibility layer independent of that spelling, while requiring at least one means
 * a record that names no session cannot silently fall into the ordinary stream.
 */
type DiscussionSessionRef =
  | { readonly sessionId: string; readonly forkSessionId?: string }
  | { readonly forkSessionId: string; readonly sessionId?: string };

/**
 * The discussion fields the sidebar reads. Structurally compatible with the records
 * module's persisted discussion; anything else it carries is ignored here.
 *
 * `sidebarVisible` is the open-in-main switch. `active` is the lifecycle switch
 * (ended vs live) and is deliberately NOT consulted for visibility: opening or
 * returning an ended discussion must not resurrect it, and ending a discussion must
 * not change where it is shown.
 */
export type DiscussionSidebarRecord = {
  readonly id: string;
  /** The mainline session this discussion forks from. One collection per value. */
  readonly sourceSessionId: string;
  /** The message the discussion forked at. Several discussions may share one anchor. */
  readonly anchorId: string;
  readonly readOnly: boolean;
  readonly active: boolean;
  readonly sidebarVisible: boolean;
  /** Newest-first ordering input; absent sorts last. */
  readonly updatedAt?: number;
} & DiscussionSessionRef;

/** One discussion as the sidebar renders it: a read-only marker on a session item. */
export type SidebarDiscussionItem = {
  readonly discussionId: string;
  readonly sessionId: string;
  readonly sourceSessionId: string;
  readonly anchorId: string;
  /** Carried through from the record; open/return never flip it. */
  readonly readOnly: boolean;
  readonly active: boolean;
  readonly updatedAt: number;
};

/** The single collapsible "discussions" collection a mainline may add. */
export type SidebarDiscussionCollection = {
  readonly sourceSessionId: string;
  /** Always true: a collection starts folded and visibility writes never unfold it. */
  readonly collapsed: true;
  /** Distinct anchors represented, in the collection's own newest-first order. */
  readonly anchors: readonly string[];
  /** Every discussion for this mainline, visible or hidden, newest first. */
  readonly discussions: readonly SidebarDiscussionItem[];
};

/** One page of the ordinary (non-discussion) session stream. */
export type SidebarOrdinaryPage<T extends SidebarSessionRow> = {
  readonly sessions: readonly T[];
  /** Ordinary sessions across all pages — never includes a discussion. */
  readonly total: number;
  readonly offset: number;
  readonly limit: number;
  readonly hasMore: boolean;
  readonly nextOffset: number | null;
};

/** The whole sidebar payload: ordinary page, opened discussions, collections, counts. */
export type DiscussionSidebarView<T extends SidebarSessionRow> = {
  readonly ordinary: SidebarOrdinaryPage<T>;
  /** Opened discussions, newest first. Each appears here exactly once, never in `ordinary`. */
  readonly openedDiscussions: readonly SidebarDiscussionItem[];
  /** At most one per mainline, always collapsed. */
  readonly collections: readonly SidebarDiscussionCollection[];
  readonly counts: {
    /** Ordinary sessions only: invariant to how many discussions exist. */
    readonly ordinarySessions: number;
    /** Every discussion record, whether opened or hidden. */
    readonly discussions: number;
    /** Discussions currently opened in the main view. */
    readonly openedDiscussions: number;
  };
};

/** Ordinary page size when the caller does not ask for one. */
export const DEFAULT_SESSION_PAGE_LIMIT = 50;

/** A visibility write's result. `changed: false` is the idempotent repeat. */
export type VisibilityWrite = {
  readonly records: readonly DiscussionSidebarRecord[];
  readonly changed: boolean;
};

/** The fork-session id whichever spelling the record used. */
function discussionSessionId(record: DiscussionSidebarRecord): string {
  return record.sessionId ?? record.forkSessionId ?? '';
}

/** Newest first, then by id, so equal timestamps still order deterministically. */
function compareByUpdatedAtThenId(aUpdatedAt: number, aId: string, bUpdatedAt: number, bId: string): number {
  if (bUpdatedAt !== aUpdatedAt) return bUpdatedAt - aUpdatedAt;
  if (aId === bId) return 0;
  return aId < bId ? -1 : 1;
}

/** Session rows order by (updatedAt, id). */
function compareNewestFirst(a: { updatedAt: number; id: string }, b: { updatedAt: number; id: string }): number {
  return compareByUpdatedAtThenId(a.updatedAt, a.id, b.updatedAt, b.id);
}

/** Sidebar items order by (updatedAt, discussionId). */
function compareItemsNewestFirst(a: SidebarDiscussionItem, b: SidebarDiscussionItem): number {
  return compareByUpdatedAtThenId(a.updatedAt, a.discussionId, b.updatedAt, b.discussionId);
}

/** Clamp a page request to a well-formed window instead of trusting the caller. */
function normalisePage(page: { offset?: number; limit?: number }): { offset: number; limit: number } {
  const rawLimit = page.limit;
  const limit = typeof rawLimit === 'number' && Number.isFinite(rawLimit) && rawLimit > 0
    ? Math.floor(rawLimit)
    : DEFAULT_SESSION_PAGE_LIMIT;
  const rawOffset = page.offset;
  const offset = typeof rawOffset === 'number' && Number.isFinite(rawOffset) && rawOffset > 0
    ? Math.floor(rawOffset)
    : 0;
  return { offset, limit };
}

function toSidebarItem(record: DiscussionSidebarRecord): SidebarDiscussionItem {
  return {
    discussionId: record.id,
    sessionId: discussionSessionId(record),
    sourceSessionId: record.sourceSessionId,
    anchorId: record.anchorId,
    readOnly: record.readOnly,
    active: record.active,
    updatedAt: record.updatedAt ?? 0,
  };
}

/** Every session id that belongs to a discussion, opened or not. */
export function discussionSessionIds(records: readonly DiscussionSidebarRecord[]): Set<string> {
  return new Set(records.map(discussionSessionId));
}

/** Whether a row is a discussion's own session rather than an ordinary session. */
export function isDiscussionSession(sessionId: string, records: readonly DiscussionSidebarRecord[]): boolean {
  return records.some((record) => discussionSessionId(record) === sessionId);
}

/**
 * The ordinary session stream: every discussion session removed, sorted newest
 * first. This is the query-layer exclusion {@link resolveDiscussionSidebar}
 * paginates; a flat consumer that wants opened discussions inline can concatenate
 * `openedDiscussions` above it.
 */
export function listRegularSessions<T extends SidebarSessionRow>(
  sessions: readonly T[],
  records: readonly DiscussionSidebarRecord[],
): T[] {
  const discussionIds = discussionSessionIds(records);
  return sessions
    .filter((session) => !discussionIds.has(session.id))
    .slice()
    .sort(compareNewestFirst);
}

/** Every discussion for one mainline, visible or hidden — the retained history view. */
export function listDiscussionsForSource(
  records: readonly DiscussionSidebarRecord[],
  sourceSessionId: string,
): SidebarDiscussionItem[] {
  return records
    .filter((record) => record.sourceSessionId === sourceSessionId)
    .map(toSidebarItem)
    .sort(compareItemsNewestFirst);
}

/**
 * Resolve the sidebar payload for one page. The ordinary stream is filtered,
 * sorted and paginated over ordinary sessions alone; opened discussions and
 * collections are derived independently, so neither can move an ordinary row or
 * change the ordinary total.
 */
export function resolveDiscussionSidebar<T extends SidebarSessionRow>(
  sessions: readonly T[],
  records: readonly DiscussionSidebarRecord[],
  page: { offset?: number; limit?: number } = {},
): DiscussionSidebarView<T> {
  const ordinaryRows = listRegularSessions(sessions, records);
  const { offset, limit } = normalisePage(page);
  const pageEnd = offset + limit;
  const sessionsPage = ordinaryRows.slice(offset, pageEnd);
  const total = ordinaryRows.length;

  const openedDiscussions = records
    .filter((record) => record.sidebarVisible)
    .map(toSidebarItem)
    .sort(compareItemsNewestFirst);

  const bySource = new Map<string, SidebarDiscussionItem[]>();
  for (const record of records) {
    const item = toSidebarItem(record);
    const group = bySource.get(record.sourceSessionId);
    if (group === undefined) {
      bySource.set(record.sourceSessionId, [item]);
    } else {
      group.push(item);
    }
  }
  const collections: SidebarDiscussionCollection[] = [...bySource.entries()]
    .map(([sourceSessionId, discussions]) => {
      const sorted = discussions.slice().sort(compareItemsNewestFirst);
      const anchors: string[] = [];
      for (const discussion of sorted) {
        if (!anchors.includes(discussion.anchorId)) anchors.push(discussion.anchorId);
      }
      return { sourceSessionId, collapsed: true as const, anchors, discussions: sorted };
    })
    .sort((a, b) => (a.sourceSessionId < b.sourceSessionId ? -1 : a.sourceSessionId > b.sourceSessionId ? 1 : 0));

  return {
    ordinary: {
      sessions: sessionsPage,
      total,
      offset,
      limit,
      hasMore: pageEnd < total,
      nextOffset: pageEnd < total ? pageEnd : null,
    },
    openedDiscussions,
    collections,
    counts: {
      ordinarySessions: total,
      discussions: records.length,
      openedDiscussions: openedDiscussions.length,
    },
  };
}

/**
 * Set one discussion's sidebar visibility and nothing else. Spread carries every
 * other field through, so read-only, active/ended state, source, anchor, fork
 * session id and any persisted history field survive. A repeat (same target value)
 * or an unknown id is a no-op that reports `changed: false` and returns the SAME
 * records array — open/return are idempotent.
 */
export function setSidebarVisible(
  records: readonly DiscussionSidebarRecord[],
  discussionId: string,
  visible: boolean,
): VisibilityWrite {
  let changed = false;
  const next = records.map((record) => {
    if (record.id !== discussionId || record.sidebarVisible === visible) return record;
    changed = true;
    return { ...record, sidebarVisible: visible };
  });
  return { records: changed ? next : records, changed };
}

/** Open a discussion in the main view (visibility only). Idempotent. */
export function openInMain(records: readonly DiscussionSidebarRecord[], discussionId: string): VisibilityWrite {
  return setSidebarVisible(records, discussionId, true);
}

/** Return a discussion to its lane (visibility only; history is retained). Idempotent. */
export function returnToLane(records: readonly DiscussionSidebarRecord[], discussionId: string): VisibilityWrite {
  return setSidebarVisible(records, discussionId, false);
}
