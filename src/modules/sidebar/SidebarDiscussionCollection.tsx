/**
 * The sidebar's discussion collection (AC-480).
 *
 * One mainline's discussions, drawn as a collapsible block that starts folded.
 * The rows inside are AC-477's containment reading, fetched from the real route:
 *
 *   · `discussions` — every discussion of this mainline, active or ended;
 *   · `opened`      — the ones marked visible in the main view. Opening one
 *                     surfaces it in that list with its read-only marker;
 *                     returning it hides it from there while the record (and its
 *                     history) stays in the collection.
 *
 * Both writes go through the server (`/open`, `/return`) and the component
 * re-reads the list afterwards — there is no local filter to fall out of step
 * with what another client sees.
 *
 * Rendered by `SidebarContent` beside the project list. It renders nothing when
 * the mainline has no discussions, so a sidebar with no lane is unchanged.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ChevronDown, ChevronRight, Lock, MessagesSquare } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import type { ProjectSession } from '@/shared/types';
import {
  DISCUSSION_LANE_CHANGED_EVENT,
  fetchDiscussionList,
  fetchDiscussionSession,
  setDiscussionVisibility,
  type DiscussionLaneItem,
  type DiscussionLaneListView,
} from '@/modules/discussions';

type SidebarDiscussionCollectionProps = {
  /** The mainline whose discussions this block shows; null renders nothing. */
  selectedSession: ProjectSession | null;
  /**
   * Opens a discussion by its APPLICATION session id. Defaults to a real
   * navigation to `/session/<id>`: the router basename is honoured when the
   * deployment pinned one.
   */
  onOpenDiscussion?: (sessionId: string) => void;
};

/** Navigates to a discussion's application-id route (never the provider id). */
function navigateToDiscussion(sessionId: string): void {
  if (typeof window === 'undefined') return;
  const basename = (window as Window & { __ROUTER_BASENAME__?: string }).__ROUTER_BASENAME__ ?? '';
  window.location.assign(`${basename.replace(/\/+$/, '')}/session/${encodeURIComponent(sessionId)}`);
}

export default function SidebarDiscussionCollection({ selectedSession, onOpenDiscussion }: SidebarDiscussionCollectionProps) {
  const { t } = useTranslation();
  const openDiscussion = onOpenDiscussion ?? navigateToDiscussion;
  const selectedSessionId = selectedSession?.id ?? null;
  // While viewing a discussion the selected session's id is the discussion's
  // APPLICATION id, but its collection belongs to the SOURCE mainline. Resolve
  // the discussion first, so the block never queries a mainline id that has no
  // records (which used to make it silently disappear on the discussion page).
  const [sourceSessionId, setSourceSessionId] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState(true);
  const [view, setView] = useState<DiscussionLaneListView | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  useEffect(() => {
    if (!selectedSessionId) {
      setSourceSessionId(null);
      return undefined;
    }
    let cancelled = false;
    void fetchDiscussionSession(selectedSessionId).then((discussion) => {
      if (!cancelled) setSourceSessionId(discussion?.sourceSessionId ?? selectedSessionId);
    });
    return () => {
      cancelled = true;
    };
  }, [selectedSessionId]);

  const refresh = useCallback(async () => {
    if (!sourceSessionId) {
      setView(null);
      return;
    }
    const next = await fetchDiscussionList(sourceSessionId).catch(() => null);
    setView(next);
  }, [sourceSessionId]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // The workspace's host raises this after creating a discussion: a record now
  // exists that this tree did not see created, so it re-reads the server's list.
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const onChanged = () => {
      void refresh();
    };
    window.addEventListener(DISCUSSION_LANE_CHANGED_EVENT, onChanged);
    return () => window.removeEventListener(DISCUSSION_LANE_CHANGED_EVENT, onChanged);
  }, [refresh]);

  const setVisibility = useCallback(async (discussionId: string, visible: boolean) => {
    setBusyId(discussionId);
    try {
      await setDiscussionVisibility(discussionId, visible).catch(() => null);
      await refresh();
    } finally {
      setBusyId(null);
    }
  }, [refresh]);

  const openedIds = useMemo(
    () => new Set((view?.opened ?? []).map((item) => item.discussionId)),
    [view?.opened],
  );

  if (!sourceSessionId || !view || view.discussions.length === 0) {
    return null;
  }

  const toggleLabel = collapsed
    ? t('discussions.expand', { defaultValue: 'Show discussions' })
    : t('discussions.collapse', { defaultValue: 'Hide discussions' });

  const renderRow = (item: DiscussionLaneItem) => {
    const isOpened = openedIds.has(item.discussionId);
    return (
      <li
        key={item.discussionId}
        data-discussion-item={item.discussionId}
        data-discussion-opened={isOpened ? 'true' : 'false'}
        data-discussion-readonly={item.readOnly ? 'true' : 'false'}
        className="flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-left hover:bg-accent/50"
      >
        <MessagesSquare className="h-3.5 w-3.5 flex-shrink-0 text-muted-foreground" aria-hidden="true" />
        {/* The row's identity is the discussion's APPLICATION session id, never
            the provider-native fork id: navigating by the provider id would open
            the editable mainline transcript. */}
        <button
          type="button"
          data-discussion-open-route={item.sessionId}
          onClick={() => openDiscussion(item.sessionId)}
          className="min-w-0 flex-1 truncate text-left text-[12px] text-foreground hover:underline"
        >
          {t('discussions.itemTitle', {
            defaultValue: 'Discussion · {{anchor}}',
            anchor: item.anchorId.slice(0, 8),
          })}
        </button>
        {item.readOnly && (
          <span
            data-discussion-readonly-marker="true"
            title={t('discussions.readOnly', { defaultValue: 'Read-only discussion' })}
            className="flex flex-shrink-0 items-center gap-0.5 rounded bg-muted px-1 py-0.5 text-[9px] font-medium uppercase text-muted-foreground"
          >
            <Lock className="h-2.5 w-2.5" aria-hidden="true" />
            {t('discussions.readOnlyShort', { defaultValue: 'Read-only' })}
          </span>
        )}
        <button
          type="button"
          data-discussion-action={isOpened ? 'return' : 'open'}
          disabled={busyId === item.discussionId}
          onClick={() => void setVisibility(item.discussionId, !isOpened)}
          className="flex-shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-50"
        >
          {isOpened
            ? t('discussions.return', { defaultValue: 'Return' })
            : t('discussions.open', { defaultValue: 'Open' })}
        </button>
      </li>
    );
  };

  return (
    <section
      data-discussion-collection="true"
      data-discussion-collapsed={collapsed ? 'true' : 'false'}
      aria-label={t('discussions.collectionLabel', { defaultValue: 'Discussions' })}
      className="mx-1 mb-2 overflow-hidden rounded-xl border border-border/70 bg-card/40"
    >
      <button
        type="button"
        aria-expanded={!collapsed}
        aria-label={toggleLabel}
        onClick={() => setCollapsed((previous) => !previous)}
        className="flex w-full items-center gap-1.5 px-2.5 py-2 text-left transition-colors hover:bg-accent/40"
      >
        {collapsed ? (
          <ChevronRight className="h-3.5 w-3.5 flex-shrink-0 text-muted-foreground" aria-hidden="true" />
        ) : (
          <ChevronDown className="h-3.5 w-3.5 flex-shrink-0 text-muted-foreground" aria-hidden="true" />
        )}
        <span className="min-w-0 flex-1 truncate text-[12px] font-medium text-foreground">
          {t('discussions.title', { defaultValue: 'Discussions' })}
        </span>
        <span
          data-discussion-count="true"
          className="flex-shrink-0 rounded-full border border-border/60 bg-muted/40 px-1.5 py-0.5 text-[10px] tabular-nums text-muted-foreground"
        >
          {view.counts.discussions}
        </span>
      </button>

      {!collapsed && (
        <div className="border-t border-border/45 bg-muted/[0.08] px-1 py-1">
          <ul data-discussion-list="true" className="space-y-0.5">
            {view.opened.map(renderRow)}
            {view.discussions
              .filter((item) => !openedIds.has(item.discussionId))
              .map(renderRow)}
          </ul>
        </div>
      )}
    </section>
  );
}
