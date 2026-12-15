import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useParams } from 'react-router-dom';
import { Gauge, PanelRightClose } from 'lucide-react';

import { useServerFeatures } from '@/shared/hooks/useServerFeatures';
import { cn, isEditableTarget, isWithinTarget } from '@/shared/utils';
import CockpitCardList from '@/modules/cockpit/cards/CockpitCardList';
import CockpitInput from '@/modules/cockpit/workspace/CockpitInput';
import type { CockpitColumnController } from '@/modules/cockpit/derive/cockpitColumnController';
import { CockpitColumnVisibilityContext } from '@/modules/cockpit-contract';
import { useCockpitHub } from '@/modules/cockpit/hooks/useCockpitHub';
import { useCockpitPushToTalk } from '@/modules/cockpit/hooks/useCockpitPushToTalk';
import {
  CockpitColumnContext,
  useCockpitColumn,
  useCockpitColumnContext,
  useCockpitWorkspaceWidth,
} from '@/modules/cockpit/hooks/useCockpitColumn';
import type { CockpitColumnBinding } from '@/modules/cockpit/hooks/useCockpitColumn';

/**
 * The PC cockpit column: the same cards the phone model shows, parked on the session page's
 * right edge.
 *
 * MOUNTING IS THE SHELL'S DECISION, NOT EACH PAGE'S. `CockpitColumnProvider` wraps the workspace
 * shell; the header button, the column and the sidebar's mode switch read one binding from its
 * context, so they cannot disagree about whether the column is open. The provider is mounted on
 * every session page and is inert when the server has the cockpit switched off.
 *
 * THE COLUMN DOES NOT RE-DERIVE ANYTHING. Layout, width, count and key ownership belong to
 * `createCockpitColumnController`; the card readings belong to the card controller the list
 * already uses on `/cockpit?view=cards`. This file draws the frame and mounts the two existing
 * pieces — `CockpitCardList` and `CockpitInput`.
 *
 * THE INPUT IS MOUNTED, NOT EXTENDED. 「在 X 项目开个会话做 Y」's confirmation flow is a later
 * task; here the input sends the same `utterance` event the cockpit page sends, so the text
 * reaches the same server hub rather than a second, local interpretation.
 */

/** Provides the one column binding; the layout itself is the controller's (workspace-driven). */
export function CockpitColumnProvider({ children }: { children: ReactNode }) {
  const { cockpitEnabled } = useServerFeatures();
  // Loading counts as off, exactly like the sidebar switch: rendering and then removing the
  // column would flash the panel a release with the cockpit off promises not to show.
  if (!cockpitEnabled) return <>{children}</>;
  return <CockpitColumnBoundary>{children}</CockpitColumnBoundary>;
}

function CockpitColumnBoundary({ children }: { children: ReactNode }) {
  const binding = useCockpitColumn();
  useCockpitColumnKeys(binding.controller);
  // The sidebar's mode switch reads only "is the column on screen"; it cannot import this
  // binding without closing the sidebar ↔ cockpit package cycle. The narrow context is fed
  // from the SAME snapshot the rest of the column reads, so the two surfaces cannot disagree.
  const visibility = useMemo(
    () => ({ layout: binding.snapshot.layout, expanded: binding.snapshot.expanded }),
    [binding.snapshot.layout, binding.snapshot.expanded],
  );
  return (
    <CockpitColumnContext.Provider value={binding}>
      <CockpitColumnVisibilityContext.Provider value={visibility}>
        {children}
      </CockpitColumnVisibilityContext.Provider>
    </CockpitColumnContext.Provider>
  );
}

/** The session area the column sits beside: its keys scroll the transcript, not the cards. */
const SESSION_AREA_SELECTOR = '[data-workspace-session-area]';
/** The column's own frame: focus inside it is what lets the column navigate cards. */
const COLUMN_ROOT_SELECTOR = '[data-cockpit-column-root]';

/**
 * One window listener for the whole workspace. The controller decides which CARD keys do; this
 * hook decides whether the press belongs to the column at all.
 *
 * OWNERSHIP IS CHECKED HERE, BEFORE THE CONTROLLER, because the column is mounted beside a page
 * whose transcript scrolls natively with the same keys. The order is:
 *
 *   1. a column the workspace does not draw (`layout === 'hidden'`) or one that is collapsed
 *      handles nothing — the provider stays mounted while the column does not;
 *   2. the session area (header, transcript, composer) keeps every key: a focused transcript
 *      pane scrolls with `ArrowUp`/`ArrowDown` exactly as the browser has always done;
 *   3. an editable field keeps its keys (the session composer, the column's own input);
 *   4. only focus inside the column's frame, or no focus owner at all (the body), hands the key
 *      to the controller. Focus on the sidebar or another panel is that surface's.
 *
 * Nothing is prevented unless the column consumed the press.
 *
 * Production mounts it once, inside `CockpitColumnBoundary`; `CockpitColumnKeyListener` is the
 * same call as a component so a criterion can mount it with a fixture controller instead of a
 * second copy of the ownership rule.
 */
function useCockpitColumnKeys(controller: CockpitColumnController): void {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
      const { layout, expanded } = controller.getSnapshot();
      if (layout === 'hidden' || !expanded) return;
      // A detached window (never in this app) has no focus owner; the body is the resting one.
      const active = typeof document === 'undefined' ? null : document.activeElement;
      const target = event.target;
      if (
        isWithinTarget(target, SESSION_AREA_SELECTOR) ||
        isWithinTarget(active, SESSION_AREA_SELECTOR)
      ) {
        return;
      }
      if (isEditableTarget(target) || isEditableTarget(active)) return;
      const focusInColumn =
        isWithinTarget(target, COLUMN_ROOT_SELECTOR) ||
        isWithinTarget(active, COLUMN_ROOT_SELECTOR);
      const noFocusOwner = active === null || active === document.body;
      if (!focusInColumn && !noFocusOwner) return;
      if (controller.handleKey(event.key)) event.preventDefault();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [controller]);
}

const INPUT_ROLES = ['input'] as const;

/**
 * The window listener as a component: production mounts the hook once in
 * `CockpitColumnBoundary`, while a criterion mounts THIS call with a fixture controller, so the
 * test exercises the shipped ownership rule rather than a second copy of it.
 */
export function CockpitColumnKeyListener({
  controller,
}: {
  controller: CockpitColumnController;
}) {
  useCockpitColumnKeys(controller);
  return null;
}

/**
 * The session column's frame: the session area — its header, views and composer — and the PC
 * column as SIBLINGS of one full-height row. Used by the project-workspace module
 * (`WorkspaceMain`).
 *
 * WHY THE COLUMN CANNOT LIVE INSIDE THE SESSION CONTENT. A column mounted inside the content row
 * starts below the session header: it is shorter than the page and the header still spans the
 * width the column occupies. As a sibling of the whole session area the column runs from the top
 * of the page to the bottom, the header shrinks to the column's left edge, and the overlay layout
 * covers the session from the page top too. Collapsed the column renders nothing, so the row has
 * exactly the old session area as its only child and the page is unchanged.
 *
 * THIS ROW IS THE WORKSPACE THE LAYOUT IS STATED IN. It is measured by the column's own hook
 * (`useCockpitWorkspaceWidth`) and its width is handed to the controller; nothing here decides a
 * layout. Only a session page renders it, so a measured row is also the reading that says "the
 * PC column has somewhere to live".
 */
export function CockpitColumnRegion({ children }: { children: ReactNode }) {
  const binding = useCockpitColumnContext();
  // The row the column and the session share; the workspace width is read off this element.
  const rowRef = useRef<HTMLDivElement | null>(null);
  useCockpitWorkspaceWidth(binding?.controller ?? null, rowRef);
  return (
    <div ref={rowRef} className="flex h-full min-h-0 w-full" data-workspace-session-layout>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col" data-workspace-session-area>
        {children}
      </div>
      <CockpitColumn />
    </div>
  );
}

export default function CockpitColumn() {
  const binding = useCockpitColumnContext();
  if (binding === null) return null;
  const { snapshot } = binding;
  if (snapshot.layout === 'hidden' || !snapshot.expanded) return null;
  return <CockpitColumnFrame binding={binding} />;
}

function CockpitColumnFrame({ binding }: { binding: CockpitColumnBinding }) {
  const { t } = useTranslation();
  const { snapshot, controller, cards } = binding;
  // THE ROUTE OWNS "WHICH CONVERSATION IS ON THE LEFT". The card components never read the
  // router: the column reads the one route param and hands it to the list, which gives it to
  // Details. On any non-session route (or outside a Router in a criterion) this is undefined.
  const { sessionId: currentSessionId } = useParams<{ sessionId?: string }>();
  const [text, setText] = useState('');
  // THE TITLE COUNTS BY KIND, from the SAME reading the mobile type chips use. `group` is the
  // provider's ordering decision and is not the card's type: quay-fleet files session-ask cards
  // in the rescue group, so a group-shaped count called five questions "stuck". `typeCounts` is
  // the card controller's chips' count, so the title and the chips cannot disagree.
  const stuckCount = cards.snapshot.typeCounts.stuck ?? 0;
  const hub = useCockpitHub({ roles: INPUT_ROLES });
  const pushToTalk = useCockpitPushToTalk({
    onTranscript: (transcript: string) => {
      setText((previous) => (previous.trim() === '' ? transcript : `${previous.trim()} ${transcript}`));
    },
    // Space belongs to the session page under the column; the mic button still works.
    enabled: false,
  });
  const overlay = snapshot.layout === 'overlay';

  // The drag owns the pointer once it starts, including outside the handle: the listeners live
  // on the window for exactly the span the controller reports `resizing`.
  useEffect(() => {
    if (!snapshot.resizing) return undefined;
    const onPointerMove = (event: PointerEvent): void => controller.resizeTo(event.clientX);
    const onPointerUp = (): void => controller.endResize();
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerUp);
    return () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerUp);
    };
  }, [controller, snapshot.resizing]);

  const submit = (value: string): void => {
    const trimmed = value.trim();
    if (trimmed === '') return;
    setText('');
    hub.dispatch({ type: 'utterance', text: trimmed });
  };

  return (
    <aside
      data-testid="cockpit-column"
      data-cockpit-column-root
      data-cockpit-column-layout={snapshot.layout}
      data-cockpit-column-expanded="true"
      data-cockpit-column-width={snapshot.width}
      data-cockpit-column-workspace={snapshot.workspaceWidth}
      style={{ width: snapshot.width }}
      className={cn(
        'flex min-h-0 flex-col border-l border-border/60 bg-background',
        overlay
          ? 'fixed inset-y-0 right-0 z-40 shadow-2xl'
          : 'relative h-full flex-shrink-0',
      )}
    >
      {!overlay && (
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label={t('cockpit.columnResize')}
          data-testid="cockpit-column-resize"
          onPointerDown={(event) => {
            event.preventDefault();
            controller.beginResize(event.clientX);
          }}
          className={cn(
            'absolute left-0 top-0 z-10 h-full w-1.5 -translate-x-1/2 cursor-col-resize',
            snapshot.resizing ? 'bg-primary/60' : 'hover:bg-primary/30',
          )}
        />
      )}

      <div
        data-testid="cockpit-column-title"
        className="flex flex-shrink-0 items-center gap-2 border-b border-border/60 px-3 py-1.5"
      >
        <Gauge className="h-4 w-4 flex-shrink-0 text-muted-foreground" aria-hidden />
        <span className="min-w-0 truncate text-sm font-medium text-foreground">
          {t('cockpit.columnTitle')}
        </span>
        {/* NO SECOND COUNT HERE. The three-reading line at the top of the list (needs you ·
            waiting for the fleet · answered) is the column's one count; a badge beside the title
            repeated the same total in different words. */}
        {/* The stuck segment appears only when there ARE stuck cards: a "0 stuck" would read as a
            contradictory tally. Its words are the locale's existing `columnRescueCount` sentence
            ("{{n}} stuck"). */}
        {stuckCount > 0 && (
          <span
            data-testid="cockpit-column-stuck-count"
            className="flex-shrink-0 rounded-full bg-muted px-1.5 py-0.5 text-[11px] tabular-nums text-muted-foreground"
          >
            {t('cockpit.columnRescueCount', { n: stuckCount })}
          </span>
        )}
        <button
          type="button"
          data-testid="cockpit-column-collapse"
          aria-label={t('cockpit.columnCollapse')}
          title={t('cockpit.columnCollapse')}
          onClick={() => controller.toggle()}
          className="ml-auto flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-md border border-border/50 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
        >
          <PanelRightClose className="h-4 w-4" aria-hidden />
        </button>
      </div>

      <CockpitCardList
        binding={cards}
        variant="column"
        openedCardId={snapshot.openedCardId}
        currentSessionId={currentSessionId ?? null}
        onOpenConversation={(card, sessionId) => controller.openConversation(card.id, sessionId)}
        onBack={() => cards.controller.closeDetails()}
      />

      <div
        data-testid="cockpit-column-composer"
        className="flex-shrink-0 border-t border-border/60 p-2"
      >
        <CockpitInput
          value={text}
          onValueChange={setText}
          onSubmit={submit}
          voiceState={pushToTalk.state}
          onVoiceToggle={pushToTalk.toggle}
          voiceInFlight={pushToTalk.inFlight}
        />
      </div>
    </aside>
  );
}
