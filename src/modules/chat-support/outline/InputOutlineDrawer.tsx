import { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ListOrdered } from 'lucide-react';

import {
  cockpitColumnCoversSession,
  useCockpitColumnVisibility,
} from '@/modules/cockpit-contract';
import { selectOutlineJump } from '@/modules/chat-session';
import InputOutlineHandle from '@/modules/chat-support/outline/InputOutlineHandle';
import { useOutlineHandleDrag } from '@/modules/chat-support/outline/useOutlineHandleDrag';
import type { InputOutlineEntry, InputOutlineResult } from '@/modules/chat-support/outline/useInputOutline';

type InputOutlineDrawerProps = {
  /** The projection from `useInputOutline`: entries, readiness and the refresh/retry calls. */
  outline?: InputOutlineResult;
  /** Direct entries for callers that mount the panel without the controller (e.g. tests). */
  entries?: InputOutlineEntry[];
  /** Mobile anchors the handle from the bottom edge and keeps the panel inside a narrow screen. */
  isMobile: boolean;
  /** The shared jump from `useChatSessionState`, addressed by transcript anchor id. */
  onJump: (anchorId: string) => void;
  /**
   * Places a row this client already holds. A pending (queued, unindexed) input's id is a
   * live row id, so it must never be sent to the server's `around` read.
   */
  onLocalJump?: (anchorId: string) => void;
};

/**
 * Rendered by ChatInterface (desktop and mobile) as a right-edge drawer listing the
 * session's user inputs; picking one jumps the transcript to it. The handle,
 * panel and backdrop follow the retired quick-settings drawer.
 *
 * ANCHORED TO THE SESSION AREA, NOT THE WINDOW. `ChatInterface` is the session area and is
 * `relative`, so the panel, the backdrop and the handle are `absolute`: they end at the session
 * area's right edge, which is where the PC cockpit column begins. A window-fixed drawer would
 * slide under the column (and the column's cards would sit on top of it), which is exactly the
 * overlap the PC model rules out.
 *
 * READINESS IS DRAWN, NOT FLATTENED. Only a `ready` outline whose turn list is empty means
 * "no inputs yet"; loading, a not-yet-indexed session and a failed read each say their own
 * thing, and the latter two offer a retry. A refresh that fails while turns are already on
 * screen keeps the list and puts a small retry above it, rather than replacing it with an error.
 */
export default function InputOutlineDrawer({
  outline,
  entries: directEntries,
  isMobile,
  onJump,
  onLocalJump,
}: InputOutlineDrawerProps) {
  const { t } = useTranslation('chat');
  const [isOpen, setIsOpen] = useState(false);
  const { isDragging, handleStyle, startDrag, consumeSuppressedClick } = useOutlineHandleDrag({ isMobile });
  // The overlay cockpit column is `fixed` over the session area's right edge, which is exactly
  // where this handle lives: while it covers the session the handle would paint on top of the
  // column's cards. It yields (and the drawer's own toggle is unavailable) until the column closes.
  const coveredByCockpitColumn = cockpitColumnCoversSession(useCockpitColumnVisibility());

  const entries = outline?.entries ?? directEntries ?? [];
  const status = outline?.status ?? 'ready';
  const hasEntries = entries.length > 0;
  const onOpen = outline?.refresh;
  const onRetry = outline?.retry;

  const handleToggleFromHandle = useCallback(() => {
    // A drag that ends over the handle still fires a click; it must not toggle.
    if (consumeSuppressedClick()) return;
    // Opening is the moment the person asks for the list: refresh under the TTL.
    if (!isOpen) onOpen?.();
    setIsOpen((previous) => !previous);
  }, [consumeSuppressedClick, isOpen, onOpen]);

  const handleEntryClick = useCallback((entry: InputOutlineEntry) => {
    const target = selectOutlineJump(entry);
    setIsOpen(false);
    if (target.kind === 'local') {
      onLocalJump?.(target.anchorId);
    } else {
      onJump(target.anchorId);
    }
  }, [onJump, onLocalJump]);

  return (
    <>
      {!coveredByCockpitColumn && (
        <InputOutlineHandle
          isOpen={isOpen}
          isMobile={isMobile}
          isDragging={isDragging}
          // Inline `position` overrides the handle's own `fixed` class: every other placement
          // rule (the open/closed offset, the drag transform) is still the handle's.
          style={{ ...handleStyle, position: 'absolute' }}
          onClick={handleToggleFromHandle}
          onMouseDown={startDrag}
          onTouchStart={startDrag}
        />
      )}

      {/* THE CLIP LAYER. Closed, the panel is `right-0` + `translate-x-full`, so its 256px hang
          sits past the session area's right edge — and `overflow: hidden` on the session column
          clips that visually WITHOUT removing it from the column's scrollable overflow. Measured
          at 375px before this wrapper existed: the column reported `scrollWidth=631 clientWidth=375`,
          the Live Voice gesture's scroll-into-view set its `scrollLeft=147`, and the whole session
          (bar included) moved to x=-139 — the AC-323 375px red. The wrapper is what stops the
          overhang: the panel's containing block is now this layer, whose own box is exactly the
          session area (`inset-0`), so the part translated out beyond it is clipped here instead of
          enlarging any ancestor's scroll area.
          It must stay `absolute` inside the session area (never `fixed`): the drawer has to end at
          the session area's right edge so it cannot slide under the PC cockpit column (06300c8f2).
          It must also stay stacking-neutral (`pointer-events-none`, no z-index/transform of its
          own): the panel's `z-[9999]` has to keep painting above the composer, and an ancestor
          stacking context would trap it below. Only the panel and the open backdrop take pointer
          events back, so the layer never blocks the page while it is closed. */}
      <div className="pointer-events-none absolute inset-0 overflow-hidden" data-input-outline-clip>
        <div
          className={`pointer-events-auto absolute right-0 top-0 z-[9999] h-full w-64 max-w-[85vw] transform border-l border-border bg-background shadow-xl transition-transform duration-150 ease-out ${isOpen ? 'translate-x-0' : 'translate-x-full'}`}
          aria-hidden={!isOpen}
          data-input-outline-panel
        >
          <div className="flex h-full flex-col">
            <div className="border-b border-border bg-muted/40 p-4">
              <h3 className="flex items-center gap-2 text-lg font-semibold text-foreground">
                <ListOrdered className="h-5 w-5 text-muted-foreground" />
                {t('inputOutline.title')}
              </h3>
            </div>
            <div className="flex-1 overflow-y-auto">
              {hasEntries ? (
                <>
                  {status === 'error' && (
                    <div className="m-2 flex items-center justify-between gap-2 rounded border border-border px-3 py-2 text-xs text-muted-foreground" data-input-outline-refresh-error>
                      <span>{t('inputOutline.error')}</span>
                      <button
                        type="button"
                        onClick={() => onRetry?.()}
                        className="flex-shrink-0 font-medium text-foreground underline underline-offset-2"
                        data-input-outline-retry
                      >
                        {t('inputOutline.retry')}
                      </button>
                    </div>
                  )}
                  <ol className="py-1">
                    {entries.map((entry, index) => (
                      <li key={entry.id}>
                        <button
                          type="button"
                          tabIndex={isOpen ? 0 : -1}
                          onClick={() => handleEntryClick(entry)}
                          className="flex w-full items-baseline gap-2 px-4 py-2 text-left text-sm text-foreground hover:bg-muted focus-visible:bg-muted focus-visible:outline-none"
                          title={entry.preview}
                          data-input-outline-entry={entry.id}
                          data-input-outline-pending={entry.pending ? '' : undefined}
                        >
                          <span className="w-6 flex-shrink-0 text-right text-xs tabular-nums text-muted-foreground">{index + 1}</span>
                          <span className="line-clamp-2 min-w-0 break-words">{entry.preview || t('inputOutline.untitled')}</span>
                          {entry.pending && (
                            <span className="flex-shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                              {t('inputOutline.pending')}
                            </span>
                          )}
                        </button>
                      </li>
                    ))}
                  </ol>
                </>
              ) : status === 'error' ? (
                <div className="p-4" data-input-outline-error>
                  <p className="text-sm text-muted-foreground">{t('inputOutline.error')}</p>
                  <button
                    type="button"
                    onClick={() => onRetry?.()}
                    className="mt-2 text-sm font-medium text-foreground underline underline-offset-2"
                    data-input-outline-retry
                  >
                    {t('inputOutline.retry')}
                  </button>
                </div>
              ) : status === 'ready' ? (
                <p className="p-4 text-sm text-muted-foreground" data-input-outline-empty>{t('inputOutline.empty')}</p>
              ) : status === 'not-indexed' ? (
                <div className="p-4" data-input-outline-indexing>
                  <p className="text-sm text-muted-foreground">{t('inputOutline.indexing')}</p>
                  <button
                    type="button"
                    onClick={() => onRetry?.()}
                    className="mt-2 text-sm font-medium text-foreground underline underline-offset-2"
                    data-input-outline-retry
                  >
                    {t('inputOutline.retry')}
                  </button>
                </div>
              ) : (
                <p className="p-4 text-sm text-muted-foreground" data-input-outline-loading>{t('inputOutline.loading')}</p>
              )}
            </div>
          </div>
        </div>

        {isOpen && (
          <div
            className="pointer-events-auto absolute inset-0 z-[9998] bg-background/80 backdrop-blur-sm transition-opacity duration-150 ease-out"
            data-input-outline-backdrop
            onClick={() => setIsOpen(false)}
          />
        )}
      </div>
    </>
  );
}
