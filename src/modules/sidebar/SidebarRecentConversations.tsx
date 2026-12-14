import { Loader2, MessageSquare } from 'lucide-react';
import { useState, type MouseEvent } from 'react';
import type { TFunction } from 'i18next';

import { api, readApiJson } from '@/shared/api';
import { Button, LLMProviderLogo, Tooltip } from '@/shared/ui';
import { cn } from '@/shared/utils';
import type { ProjectSession, RecentConversationListItem, SessionRowActions } from '@/shared/types';
import { formatCompactAge } from '@/modules/sidebar/utils/sidebarProjectFormatting';
import { groupSessionsByLineage } from '@/modules/sidebar/utils/groupSessionsByLineage';
import ResidentMark from '@/modules/sidebar/projects/ResidentMark';
import SessionBranchBadge from '@/modules/sidebar/projects/SessionBranchBadge';
import SessionOptions from '@/modules/sidebar/projects/SessionOptions';

type SidebarRecentConversationsProps = {
  conversations: RecentConversationListItem[];
  total: number;
  hasMore: boolean;
  isLoading: boolean;
  isLoadingMore: boolean;
  hasError: boolean;
  selectedSession: ProjectSession | null;
  currentTime: Date;
  /**
   * The same row state and callbacks the Projects list hands its rows, so a
   * conversation can be renamed, copied, forked or archived from here too.
   */
  sessionActions: SessionRowActions;
  onConversationSelect: (
    projectId: string | null,
    sessionId: string,
    provider: string,
  ) => void;
  onLoadMore: () => void;
  onRetry: () => void;
  t: TFunction;
};

function RecentConversationSkeleton() {
  return (
    <div className="space-y-1 px-1" aria-label="Loading recent conversations">
      {Array.from({ length: 8 }).map((_, index) => (
        <div key={index} className="flex items-center gap-2 rounded-lg px-2 py-2.5">
          <div className="h-7 w-7 animate-pulse rounded-md bg-muted" />
          <div className="min-w-0 flex-1 space-y-1.5">
            <div className="h-3 animate-pulse rounded bg-muted" style={{ width: `${72 - index * 3}%` }} />
            <div className="h-2.5 w-1/2 animate-pulse rounded bg-muted/70" />
          </div>
        </div>
      ))}
    </div>
  );
}

/** How many of a selection a bulk action would refuse to touch, and why. */
type SelectionProtected = { running: number; liveHost: number };

/** The per-reason skip counts a bulk result carries, in display order. */
type SkippedByReason = { running: number; liveHost: number; notFound: number; notOwner: number };

function describeSkippedByReason(skippedByReason: SkippedByReason | undefined): string {
  if (!skippedByReason) return '';
  const parts: string[] = [];
  if (skippedByReason.running) parts.push(`running ${skippedByReason.running}`);
  if (skippedByReason.liveHost) parts.push(`live-host ${skippedByReason.liveHost}`);
  if (skippedByReason.notFound) parts.push(`not-found ${skippedByReason.notFound}`);
  if (skippedByReason.notOwner) parts.push(`not-owner ${skippedByReason.notOwner}`);
  return parts.join(', ');
}

/** Rendered by SidebarContent in the recents search mode to list recently active sessions across all projects. */
export default function SidebarRecentConversations({
  conversations,
  total,
  hasMore,
  isLoading,
  isLoadingMore,
  hasError,
  selectedSession,
  currentTime,
  sessionActions,
  onConversationSelect,
  onLoadMore,
  onRetry,
  t,
}: SidebarRecentConversationsProps) {
  // Facets narrow the visible rows; "select all matching" is resolved by the
  // SERVER into a token, so the action covers the whole facet rather than the
  // rows this page happened to load.
  const [untitledFacet, setUntitledFacet] = useState(false);
  const [temporaryFacet, setTemporaryFacet] = useState(false);
  const [olderFacet, setOlderFacet] = useState(false);
  const [providerFacet, setProviderFacet] = useState('');
  const [projectFacet, setProjectFacet] = useState('');
  const [selection, setSelection] = useState<{ token: string; count: number; protected: SelectionProtected } | null>(null);
  const [bulkMessage, setBulkMessage] = useState<string | null>(null);

  if (isLoading && conversations.length === 0) {
    return <RecentConversationSkeleton />;
  }

  if (hasError && conversations.length === 0) {
    return (
      <div className="px-4 py-10 text-center">
        <MessageSquare className="mx-auto mb-3 h-6 w-6 text-muted-foreground" />
        <p className="text-sm font-medium text-foreground">
          {t('recent.loadFailed', 'Could not load recent conversations')}
        </p>
        <Button variant="ghost" size="sm" className="mt-2" onClick={onRetry}>
          {t('buttons.retry', { ns: 'common', defaultValue: 'Try again' })}
        </Button>
      </div>
    );
  }

  if (conversations.length === 0) {
    return (
      <div className="px-4 py-10 text-center">
        <MessageSquare className="mx-auto mb-3 h-6 w-6 text-muted-foreground" />
        <p className="text-sm font-medium text-foreground">
          {t('recent.emptyTitle', 'No conversations yet')}
        </p>
        <p className="mt-1 text-xs text-muted-foreground">
          {t('recent.emptyDescription', 'Your most recently updated conversations will appear here.')}
        </p>
      </div>
    );
  }

  const facetActive = untitledFacet || temporaryFacet || olderFacet
    || providerFacet !== '' || projectFacet !== '';
  const cutoff = currentTime.getTime() - 30 * 86_400_000;
  const isUntitled = (conversation: RecentConversationListItem): boolean =>
    conversation.sessionTitle.trim() === '' || /^untitled/i.test(conversation.sessionTitle);
  const visibleConversations = conversations.filter((conversation) => {
    if (untitledFacet && !isUntitled(conversation)) return false;
    if (temporaryFacet && conversation.ephemeralKind == null) return false;
    if (olderFacet) {
      const instant = Date.parse(conversation.lastActivity ?? '');
      if (Number.isFinite(instant) && instant >= cutoff) return false;
    }
    if (providerFacet !== '' && conversation.provider !== providerFacet) return false;
    if (projectFacet !== '' && conversation.projectId !== projectFacet) return false;
    return true;
  });
  const providers = [...new Set(conversations.map((conversation) => conversation.provider))].sort();
  const projects = [...new Map(conversations.map((conversation) =>
    [conversation.projectId ?? '', conversation.projectDisplayName] as const)).entries()]
    .filter(([projectId]) => projectId !== '');

  const createSelection = async () => {
    setBulkMessage(null);
    try {
      const body = await readApiJson<{
        data: { selectionToken: string; count: number; protected: SelectionProtected };
      }>(
        await api.createSessionSelection({
          untitled: untitledFacet || undefined,
          ephemeralProjects: temporaryFacet || undefined,
          olderThanDays: olderFacet ? 30 : undefined,
          provider: providerFacet || null,
          projectId: projectFacet || null,
        }),
      );
      setSelection({
        token: body.data.selectionToken,
        count: body.data.count,
        protected: body.data.protected ?? { running: 0, liveHost: 0 },
      });
    } catch (failure) {
      setBulkMessage(failure instanceof Error ? failure.message : String(failure));
    }
  };

  const runBulk = async (action: 'archive' | 'delete') => {
    if (!selection) return;
    try {
      const body = await readApiJson<{
        data: { completed: number; skipped: number; skippedByReason?: SkippedByReason };
      }>(
        await api.bulkSessions({ selectionToken: selection.token, action }),
      );
      const reasons = describeSkippedByReason(body.data.skippedByReason);
      setBulkMessage(
        `${action}: ${body.data.completed} done, ${body.data.skipped} skipped${reasons ? ` (${reasons})` : ''}`,
      );
      setSelection(null);
      // The rows the action removed are still in the loaded page; re-pull so the
      // list matches the store instead of leaving deleted rows on screen.
      onRetry();
    } catch (failure) {
      setBulkMessage(failure instanceof Error ? failure.message : String(failure));
    }
  };

  // A branch is pulled under its source when the source is on this page. This
  // list spans every project, so most of the time it is not, and the util's
  // "source not loaded" path leaves the row exactly where recency put it — which
  // is why the branch marker below is keyed off the fork origin, not the depth.
  const groupedConversations = groupSessionsByLineage(visibleConversations, (conversation) => conversation.sessionId);

  return (
    <div className="px-1" data-testid="recent-conversations-list">
      <div className="flex flex-wrap items-center gap-1 px-2 pb-1" data-testid="conversation-facets">
        {([
          ['untitled', untitledFacet, () => { setUntitledFacet((value) => !value); setSelection(null); }],
          ['temporary', temporaryFacet, () => { setTemporaryFacet((value) => !value); setSelection(null); }],
          ['older-30d', olderFacet, () => { setOlderFacet((value) => !value); setSelection(null); }],
        ] as const).map(([key, active, toggle]) => (
          <button
            key={key}
            type="button"
            aria-pressed={active}
            data-testid={`conversation-facet-${key}`}
            onClick={toggle}
            className={cn(
              'rounded-full border px-2 py-0.5 text-[10px]',
              active ? 'border-primary/40 bg-primary/10 text-foreground' : 'border-border/60 text-muted-foreground',
            )}
          >
            {t(`recent.facets.${key}`, key === 'untitled' ? 'Untitled' : key === 'temporary' ? 'Temporary' : 'Older than 30d')}
          </button>
        ))}
        <select
          aria-label={t('recent.facets.provider', 'Provider')}
          data-testid="conversation-facet-provider"
          value={providerFacet}
          onChange={(event) => { setProviderFacet(event.target.value); setSelection(null); }}
          className="rounded border border-border/60 bg-background px-1 py-0.5 text-[10px]"
        >
          <option value="">{t('recent.facets.allProviders', 'All providers')}</option>
          {providers.map((provider) => <option key={provider} value={provider}>{provider}</option>)}
        </select>
        <select
          aria-label={t('recent.facets.project', 'Project')}
          data-testid="conversation-facet-project"
          value={projectFacet}
          onChange={(event) => { setProjectFacet(event.target.value); setSelection(null); }}
          className="max-w-28 rounded border border-border/60 bg-background px-1 py-0.5 text-[10px]"
        >
          <option value="">{t('recent.facets.allProjects', 'All projects')}</option>
          {projects.map(([projectId, name]) => <option key={projectId} value={projectId}>{name}</option>)}
        </select>
      </div>

      {facetActive ? (
        <div className="mb-1 flex flex-wrap items-center gap-1 px-2" data-testid="conversation-bulk-bar">
          <button
            type="button"
            onClick={() => void createSelection()}
            data-testid="select-all-matching"
            className="rounded border border-border/60 px-2 py-0.5 text-[10px] text-muted-foreground hover:bg-accent/50"
          >
            {t('recent.bulk.selectAll', 'Select all matching')}
          </button>
          {selection ? (
            <>
              <span className="text-[10px] tabular-nums text-muted-foreground" data-testid="selection-count">
                {t('recent.bulk.selected', {
                  count: selection.count,
                  defaultValue: '{{count}} selected',
                })}
                {' · '}
                {t('recent.bulk.protected', {
                  count: selection.protected.running + selection.protected.liveHost,
                  defaultValue: '{{count}} protected',
                })}
              </span>
              <button
                type="button"
                onClick={() => void runBulk('archive')}
                data-testid="bulk-archive"
                className="rounded border border-border/60 px-2 py-0.5 text-[10px] text-muted-foreground hover:bg-accent/50"
              >
                {t('recent.bulk.archive', 'Archive')}
              </button>
              <button
                type="button"
                onClick={() => void runBulk('delete')}
                data-testid="bulk-delete"
                disabled={selection.protected.running + selection.protected.liveHost >= selection.count}
                title={
                  selection.protected.running + selection.protected.liveHost >= selection.count
                    ? t('recent.bulk.allProtected', {
                      defaultValue: 'Every selected session is in use (running or served by a live host).',
                    })
                    : undefined
                }
                className="rounded border border-destructive/40 px-2 py-0.5 text-[10px] text-destructive hover:bg-destructive/10 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {t('recent.bulk.delete', 'Delete')}
              </button>
              {selection.protected.running + selection.protected.liveHost >= selection.count ? (
                <span className="text-[10px] text-muted-foreground" data-testid="selection-all-protected">
                  {t('recent.bulk.allProtected', {
                    defaultValue: 'Every selected session is in use (running or served by a live host).',
                  })}
                </span>
              ) : null}
            </>
          ) : null}
          {bulkMessage ? (
            <span className="text-[10px] text-muted-foreground" data-testid="bulk-result">{bulkMessage}</span>
          ) : null}
        </div>
      ) : null}

      <div className="flex items-center justify-between px-2 pb-1.5 pt-0.5">
        <span className="text-[11px] font-medium text-muted-foreground">
          {t('recent.title', 'Recent conversations')}
        </span>
        <span className="text-[10px] tabular-nums text-muted-foreground/70">{total}</span>
      </div>

      <div className="space-y-0.5">
        {visibleConversations.length === 0 ? (
          <p className="px-2 py-3 text-[11px] text-muted-foreground" data-testid="conversation-facet-empty">
            {t('recent.facets.empty', 'No conversations match these filters.')}
          </p>
        ) : null}
        {groupedConversations.map((conversation) => {
          const isSelected = String(selectedSession?.id ?? '') === conversation.sessionId;
          const age = formatCompactAge(conversation.lastActivity, currentTime);
          const isProcessing = sessionActions.activeSessions.has(conversation.sessionId);
          const showAttentionIndicator =
            sessionActions.attentionSessionIds.has(conversation.sessionId) && !isSelected;
          // Resolved per row so a keystroke in one rename does not redraw the rest.
          const rename = sessionActions.activeRename;
          const sessionRename =
            rename?.target === 'session' && rename.id === conversation.sessionId ? rename : null;

          const handleClick = (event: MouseEvent<HTMLAnchorElement>) => {
            if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
              return;
            }
            event.preventDefault();
            onConversationSelect(
              conversation.projectId,
              conversation.sessionId,
              conversation.provider,
            );
          };

          return (
            <div key={conversation.sessionId} className="group relative">
              {/*
                * Only the amber "needs attention" dot, and the spinner below. The
                * Projects row also has a green dot for a session touched recently,
                * which carries no information in a list ordered by recency.
                */}
              {showAttentionIndicator && (
                <div className="absolute left-0 top-1/2 -translate-x-1 -translate-y-1/2 transform">
                  <Tooltip
                    content={t('tooltips.attentionRequiredIndicator', { defaultValue: 'Session needs attention' })}
                    position="right"
                  >
                    <div
                      role="status"
                      aria-label={t('tooltips.attentionRequiredIndicator', { defaultValue: 'Session needs attention' })}
                      className="h-2 w-2 animate-pulse rounded-full bg-amber-500"
                    />
                  </Tooltip>
                </div>
              )}

              <a
                href={`/session/${conversation.sessionId}`}
                onClick={handleClick}
                data-testid="recent-conversation-row"
                className={cn(
                  'flex min-w-0 items-center gap-2 rounded-lg px-2 py-2 pr-11 text-left transition-colors',
                  isSelected
                    ? 'bg-primary/10 text-foreground'
                    : 'text-foreground hover:bg-accent/60',
                  // Indented only when the grouping actually placed it under its
                  // source; on the usual page the source is elsewhere and the
                  // row keeps its plain, flat shape.
                  (conversation.__lineageDepth ?? 0) > 0 && 'ml-3 border-l border-border/60',
                )}
              >
                <span className={cn(
                  'flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-md',
                  isSelected ? 'bg-primary/10' : 'bg-muted/60',
                )}>
                  <LLMProviderLogo provider={conversation.provider} className="h-3.5 w-3.5" />
                </span>

                {conversation.forkedFromSessionId ? (
                  <SessionBranchBadge
                    siblingIndex={conversation.__lineageSiblingIndex}
                    siblingCount={conversation.__lineageSiblingCount}
                    t={t}
                  />
                ) : null}

                {/* Keyed by the same id the host listing uses, so the recents
                  * list reports a resident process identically to the project
                  * rows even though the two lists are built from different
                  * payloads. */}
                <ResidentMark sessionId={conversation.sessionId} t={t} />

                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13px] font-normal leading-4">
                    {conversation.sessionTitle}
                  </span>
                  <span className="mt-0.5 flex min-w-0 items-center gap-1.5 text-[10px] leading-3 text-muted-foreground">
                    <span className="truncate">{conversation.projectDisplayName}</span>
                    {isProcessing ? (
                      <>
                        <span className="flex-shrink-0 text-muted-foreground/40">·</span>
                        <Tooltip content={t('tooltips.processingSessionIndicator', 'Processing session')} position="top">
                          <Loader2 className="h-3 w-3 flex-shrink-0 animate-spin" />
                        </Tooltip>
                      </>
                    ) : age && (
                      <>
                        <span className="flex-shrink-0 text-muted-foreground/40">·</span>
                        <time className="flex-shrink-0 tabular-nums" dateTime={conversation.lastActivity ?? undefined}>
                          {age}
                        </time>
                      </>
                    )}
                  </span>
                </span>
              </a>

              <SessionOptions
                className="absolute right-2 top-1/2 -translate-y-1/2 transform"
                sessionId={conversation.sessionId}
                sessionName={conversation.sessionTitle}
                provider={conversation.provider}
                projectId={conversation.projectId}
                isProcessing={isProcessing}
                isEditing={sessionRename !== null}
                renameDraft={sessionRename?.draft ?? ''}
                onRenameDraftChange={sessionActions.onRenameDraftChange}
                onStartEditingSession={sessionActions.onStartEditingSession}
                onCancelEditingSession={sessionActions.onCancelEditingSession}
                onSaveEditingSession={sessionActions.onSaveEditingSession}
                onDeleteSession={sessionActions.onDeleteSession}
                // The fork path reads only the id, provider and owning project,
                // which is all a recents row knows about the session.
                onFork={sessionActions.onForkSession
                  ? () => sessionActions.onForkSession?.({
                    id: conversation.sessionId,
                    summary: conversation.sessionTitle,
                    __provider: conversation.provider,
                    __projectId: conversation.projectId ?? undefined,
                  })
                  : undefined}
                t={t}
              />
            </div>
          );
        })}
      </div>

      {hasMore && (
        <Button
          variant="ghost"
          size="sm"
          className="mt-1 h-8 w-full text-xs text-muted-foreground"
          onClick={onLoadMore}
          disabled={isLoadingMore}
        >
          {isLoadingMore
            ? t('recent.loadingMore', 'Loading more...')
            : t('recent.loadMore', 'Load older conversations')}
        </Button>
      )}
    </div>
  );
}
