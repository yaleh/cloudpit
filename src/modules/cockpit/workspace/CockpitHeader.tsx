import { useMemo, useState } from 'react';
import type { MouseEvent } from 'react';
import type { TFunction } from 'i18next';

import { cn } from '@/shared/utils';
import { SidebarModeSwitch } from '@/modules/sidebar';
import type { CockpitProject, CockpitView } from '@/modules/cockpit/contract/cockpitView';
import { encodeQr } from '@/modules/cockpit/contract/cockpitQr';
import { latestProducerRunAt } from '@/modules/cockpit/hooks/useObservationWall';
import type { ObservationWallView } from '@/modules/cockpit/hooks/useObservationWall';

/** Where the phone remote lives, relative to the cockpit's router basename. */
const REMOTE_PATH = '/cockpit/remote';

/**
 * The cockpit header's control size, shared by the mode switch's segments and the phone-remote
 * toggle so the two controls line up: a 44px touch target on a phone, the 28px icon-button size
 * from `md` up (the same size the sidebar's settings button uses). Exported so the cockpit test
 * can assert both controls carry this class rather than measuring jsdom boxes, which have no CSS.
 */
export const COCKPIT_HEADER_CONTROL_SIZE_CLASS = 'min-h-11 min-w-11 md:min-h-6 md:min-w-6';

/**
 * The address the stage's QR code encodes: this deployment's origin and basename plus
 * `/cockpit/remote`. Derived from the URL the stage is ALREADY on rather than from the router,
 * because a reverse proxy can mount the app under a prefix and the phone must open exactly the
 * address that works from outside — the one the desktop itself was served at.
 */
function remotePageUrl(): string {
  if (typeof window === 'undefined') return REMOTE_PATH;
  const { origin, pathname } = window.location;
  const cockpitPath = '/cockpit';
  const base = pathname.endsWith(cockpitPath)
    ? pathname.slice(0, pathname.length - cockpitPath.length)
    : '';
  return `${origin}${base}${REMOTE_PATH}`;
}

/**
 * The remote link as a scannable code. The QR encoder is the cockpit's own (see `cockpitQr.ts`);
 * this component only turns its matrix into one `<path>`, so the stage pays one DOM node rather
 * than a few thousand — and the code is `currentColor`, so it reads in both themes.
 */
function RemoteQr({ value, title }: { value: string; title: string }) {
  const matrix = useMemo(() => encodeQr(value), [value]);
  const path = useMemo(() => {
    let data = '';
    matrix.modules.forEach((row, rowIndex) => {
      row.forEach((dark, columnIndex) => {
        if (dark) data += `M${columnIndex} ${rowIndex}h1v1h-1z`;
      });
    });
    return data;
  }, [matrix]);
  return (
    <svg
      viewBox={`0 0 ${matrix.size} ${matrix.size}`}
      width={112}
      height={112}
      role="img"
      aria-label={title}
      data-testid="cockpit-remote-qr"
      className="rounded bg-white p-1 text-black dark:bg-white"
      shapeRendering="crispEdges"
    >
      <path d={path} fill="currentColor" />
    </svg>
  );
}

export type CockpitHeaderProps = {
  t: TFunction;
  view: CockpitView;
  viewProject: CockpitProject | null;
  wallView: ObservationWallView;
  openAttentionFleet: (event: MouseEvent<HTMLAnchorElement>) => void;
};

/**
 * The cockpit's header: the title, the view label, the producer's quiet liveness stamp, the
 * sidebar mode switch and the opt-in phone-remote toggle.
 */
export default function CockpitHeader({
  t,
  view,
  viewProject,
  wallView,
  openAttentionFleet,
}: CockpitHeaderProps) {
  // The phone remote's QR is opt-in: the code lives behind 「手机遥控」, not in the header.
  const [remoteOpen, setRemoteOpen] = useState(false);
  // The remote link: computed once — the origin and basename the stage was served at.
  const remoteUrl = useMemo(() => remotePageUrl(), []);

  return (
    <header
      className="relative flex flex-nowrap items-center justify-between gap-2 border-b border-border/40 px-3 py-1.5 md:flex-wrap md:px-4 md:py-2"
      data-testid="cockpit-header"
    >
      <div className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden">
        <span className="shrink-0 text-sm font-semibold">{t('cockpit.title')}</span>
        <span className="truncate text-xs text-muted-foreground" data-testid="cockpit-view-label">
          {view.type === 'wall'
            ? t('cockpit.wallView')
            : view.type === 'fleet'
              ? t('cockpit.fleetView')
              : view.type === 'initiatives'
                ? t('cockpit.initiativesView')
                : view.type === 'cards'
                  ? t('cockpit.cardsView')
                  : `${t('cockpit.boardView')} · ${viewProject?.name ?? view.project}`}
        </span>
        {/*
          When every producer is healthy the wall's own tile is absent — the layer has nothing
          to say. One quiet timestamp says it is alive without spending the top of the page on
          an all-green statement: 「各生产者最近更新」. Secondary on a phone, where the header is
          one row and every pixel of it is the stage's.
        */}
        {wallView.status === 'loaded' &&
          wallView.wall.producers.length > 0 &&
          wallView.wall.producers.every((producer) => producer.state === 'ok') &&
          latestProducerRunAt(wallView.wall) !== null && (
            <span
              className="hidden text-xs text-muted-foreground sm:inline"
              data-testid="cockpit-producers-ok"
              data-last-run-at={latestProducerRunAt(wallView.wall)}
            >
              {t('cockpit.observationProducersOk')}
            </span>
          )}
      </div>
      <span className="hidden text-xs text-muted-foreground sm:block" data-testid="cockpit-key-hint">
        {t('cockpit.keyHint')}
      </span>
      {/* The same switch the sidebar header draws, with this page's segment active: that is
          the way back to the session list (no separate 「返回」 link to drift from it). The
          header's one control size is passed in so the segments and the remote toggle below
          are the same height; the badge opens the fleet with the waiting projects first. */}
      <SidebarModeSwitch
        mode="cockpit"
        controlSizeClass={COCKPIT_HEADER_CONTROL_SIZE_CLASS}
        onAttentionBadgeClick={openAttentionFleet}
        t={t}
      />
      {/* The phone remote is one button, not a permanent QR in the header. It is hidden on a
          phone: scanning your own screen there is meaningless, and the wrapped second row
          used to cost roughly 60px of the only viewport the stage has. */}
      <button
        type="button"
        onClick={() => setRemoteOpen(!remoteOpen)}
        aria-expanded={remoteOpen}
        className={cn(
          COCKPIT_HEADER_CONTROL_SIZE_CLASS,
          // The switch's pill is 28px (24px segments + padding); the toggle matches the pill, not a segment.
          'hidden items-center justify-center rounded-md border border-border/60 px-2 text-xs text-foreground hover:bg-accent md:inline-flex md:h-7',
        )}
        data-testid="cockpit-remote-toggle"
      >
        {t('cockpit.remoteTitle')}
      </button>
      {/*
        The phone remote's door: no token is minted — the remote is behind the same login, and
        the hub binds a device to the signed-in user's state, so the code only carries the URL.
        Rendered ONLY after the person asks for it (the QR is noise for everyone else).
      */}
      {remoteOpen && (
        <div
          // A popover under the header, not a header child: opening it must not grow the
          // header and push the stage and the mode switch down.
          className="absolute right-4 top-full z-30 mt-1 flex items-center gap-2 rounded-lg border border-border/60 bg-background p-3 shadow-lg"
          data-testid="cockpit-remote-panel"
          data-cockpit-remote-url={remoteUrl}
        >
          <RemoteQr value={remoteUrl} title={t('cockpit.remoteScanHint')} />
          <div className="flex max-w-40 flex-col gap-0.5 text-xs leading-tight text-muted-foreground">
            <span className="font-medium text-foreground">{t('cockpit.remoteTitle')}</span>
            <span>{t('cockpit.remoteScanHint')}</span>
            <a href={remoteUrl} className="underline" data-testid="cockpit-remote-link">
              {t('cockpit.remoteOpen')}
            </a>
          </div>
        </div>
      )}
    </header>
  );
}
