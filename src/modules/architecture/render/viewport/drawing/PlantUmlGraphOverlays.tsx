/**
 * The PlantUML canvas's overlay layer: the polite navigation announcer, the
 * layout-in-progress status, the collapsed-to-overview notice, the package
 * overview hint, the selection marquee, the curation context menu, and the
 * bottom corner chrome (minimap + zoom cluster). Extracted from
 * `PlantUmlGraph.tsx` by the architecture viewport god-package split (task
 * `gap-routine-architecture-analysis-god-package-src-architecture-viewport-338-fanout`):
 * it renders overlays over a drawn SVG, never the interaction state machine.
 */
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { BOTTOM_SLOT_GAP_PX, bottomCornerLayout } from '@/modules/architecture/dom/readout/bottomSlotLayout';
import type { ArchitectureRendererProps } from '@/modules/architecture/dom/rendererContract';
import { TOOLBAR_BUTTON_CLASS } from '@/modules/architecture/dom/graphConstants';
import type {
  GraphSelectionController,
  GraphSelectionSnapshot,
} from '@/modules/architecture/dom/interaction/graphSelectionController';
import { TOUCH_CONTROL_GAP_PX, TOUCH_TARGET_STYLE, ZOOM_CLUSTER_TARGET_STYLE } from '@/modules/architecture/hooks/useTouchLayout';
import { ZOOM_STEP } from '@/modules/architecture/layout/engine/svgViewport';

type MarqueeRect = {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
};

type CanvasOverlaysProps = {
  readonly selection: GraphSelectionSnapshot;
  readonly selectionController: GraphSelectionController;
  readonly graph: ArchitectureRendererProps['graph'];
  readonly pinnedSet: ReadonlySet<string>;
  readonly layoutStatusNodes: number | null;
  readonly collapsedNotice: boolean;
  readonly showOverviewHint: boolean;
  readonly overviewHintText: string | null;
  readonly packageFocus: string | null;
  readonly marquee: MarqueeRect | null;
  readonly touchUi: boolean;
  readonly onFit: () => void;
  readonly onUnpinNode?: (node: ArchitectureRendererProps['graph']['nodes'][number]) => void;
  readonly onPinNode?: (node: ArchitectureRendererProps['graph']['nodes'][number]) => void;
  readonly onRemoveNode?: (node: ArchitectureRendererProps['graph']['nodes'][number]) => void;
  readonly onHideRelation?: (edge: ArchitectureRendererProps['graph']['edges'][number]) => void;
  readonly onSoloNode?: (node: ArchitectureRendererProps['graph']['nodes'][number]) => void;
  readonly onPutNodeInChat?: (node: ArchitectureRendererProps['graph']['nodes'][number]) => void;
  readonly cornerChrome: ReactNode;
};

/**
 * The overlay siblings of the drawing host: everything the renderer paints on
 * top of (or beside) the injected SVG without taking a row from it.
 */
export function PlantUmlCanvasOverlays({
  selection,
  selectionController,
  graph,
  pinnedSet,
  layoutStatusNodes,
  collapsedNotice,
  showOverviewHint,
  overviewHintText,
  packageFocus,
  marquee,
  touchUi,
  onFit,
  onUnpinNode,
  onPinNode,
  onRemoveNode,
  onHideRelation,
  onSoloNode,
  onPutNodeInChat,
  cornerChrome,
}: CanvasOverlaysProps) {
  const { t } = useTranslation();
  const clusterTargetStyle = touchUi ? TOUCH_TARGET_STYLE : ZOOM_CLUSTER_TARGET_STYLE;

  /** The collapsed-to-overview notice: the only reading banner the canvas keeps. */
  const readableNotice = collapsedNotice ? (
    <span data-architecture-readable-collapsed="true" className="text-amber-600 dark:text-amber-400">
      {t('architecture.plantuml.readable.collapsed', {
        defaultValue: 'The graph is too wide, so it was collapsed to the directory overview.',
      })}
    </span>
  ) : null;

  return (
    <>
      {/* The keyboard cursor's polite reading: the entity it stands on (label,
          kind, package, in/out counts) and the last selection action. Sibling
          of the host so the drawing's imperative innerHTML never wipes it. */}
      <span
        role="status"
        aria-live="polite"
        data-architecture-nav-announcer="true"
        className="sr-only"
      >
        {selection.navigationAnnouncement}
      </span>
      {layoutStatusNodes !== null && (
        // An overlay, deliberately: a status drawn in flow would change the
        // canvas' height, and therefore the very fit the drawing after it is
        // laid out for. It sits above the drawing the reader is still looking
        // at, not in place of it — the host keeps the previous SVG until the
        // new one is ready.
        <div
          data-architecture-layout-status={layoutStatusNodes}
          role="status"
          aria-live="polite"
          style={{ position: 'absolute', zIndex: 26, left: 12, top: 12, maxWidth: '78%' }}
          className="pointer-events-none flex items-center gap-2 rounded-md border border-border/60 bg-background/95 px-2 py-1 text-[11px] font-medium text-foreground shadow-sm"
        >
          <span aria-hidden="true" className="inline-block h-2 w-2 animate-pulse rounded-full bg-primary" />
          <span className="min-w-0 truncate">
            {t('architecture.plantuml.layoutProgress', {
              defaultValue: 'Laying out {{count}} entities…',
              count: layoutStatusNodes,
            })}
          </span>
        </div>
      )}
      {/* The Focus / collapsed explanation, drawn as an OVERLAY: it must not
          take a row from the toolbar (that moved the canvas' top edge every
          time Focus was pressed) and it must be readable in full, so it wraps
          inside a bounded width instead of truncating. */}
      {readableNotice !== null && (
        <div
          data-architecture-readable-notice="true"
          role="status"
          style={{ position: 'absolute', zIndex: 24, left: 8, top: 8, maxWidth: 'min(78%, 520px)' }}
          className="pointer-events-none rounded-md border border-border/60 bg-background/95 px-2 py-1 text-[11px] text-muted-foreground shadow-sm"
        >
          {readableNotice}
        </div>
      )}
      {showOverviewHint && (
        <div
          data-architecture-readable-hint="true"
          role="status"
          // An overlay pill, not a row: it must never take height from the
          // drawing (which would move the very fit it is talking about). Its
          // left/top are written by `positionOverviewHint` after the drawing
          // is laid out, so it never covers a package tab; leaving them out of
          // the style object keeps React from resetting the placement on a
          // later render.
          style={{ position: 'absolute', zIndex: 25, maxWidth: '78%' }}
          className="pointer-events-auto flex items-center gap-2 rounded-md border border-border/60 bg-background/95 px-2 py-1 text-[11px] text-muted-foreground shadow-sm"
        >
          <span className="min-w-0 truncate">{overviewHintText}</span>
          {packageFocus !== null && (
            <button
              type="button"
              data-architecture-readable-back="true"
              onClick={onFit}
              style={clusterTargetStyle}
              className={TOOLBAR_BUTTON_CLASS}
            >
              {t('architecture.plantuml.readable.backToWhole', {
                defaultValue: 'Back to whole graph',
              })}
            </button>
          )}
        </div>
      )}
      {marquee !== null && (
        <div
          data-architecture-marquee="true"
          aria-hidden="true"
          style={{
            position: 'absolute',
            left: marquee.left,
            top: marquee.top,
            width: marquee.width,
            height: marquee.height,
            zIndex: 35,
            pointerEvents: 'none',
            border: '1px dashed #1d4ed8',
            background: 'rgba(29, 78, 216, 0.08)',
          }}
        />
      )}
      {selection.contextMenu !== null && (() => {
        const menu = selection.contextMenu;
        const menuNode = 'nodeId' in menu
          ? graph.nodes.find((candidate) => candidate.id === menu.nodeId) ?? null
          : null;
        const menuEdge = 'edge' in menu ? menu.edge : null;
        const isPinned = menuNode !== null && pinnedSet.has(menuNode.id);
        if (menuNode === null && menuEdge === null) return null;
        return (
          <div
            data-architecture-context-menu="true"
            role="menu"
            aria-label={t('architecture.curation.heading', { defaultValue: 'Adjust' })}
            style={{ position: 'absolute', left: menu.x, top: menu.y, zIndex: 40 }}
            className="flex min-w-40 flex-col rounded-lg border border-border bg-popover p-1 shadow-lg"
          >
            {menuNode !== null && (
              <>
                {isPinned ? (
                  <button
                    type="button"
                    role="menuitem"
                    data-architecture-context-unpin={menuNode.id}
                    onClick={() => {
                      selectionController.closeContextMenu();
                      onUnpinNode?.(menuNode);
                    }}
                    className="rounded px-2 py-1 text-left text-[11px] text-foreground outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-primary/60"
                  >
                    {t('architecture.curation.unpin', { defaultValue: 'Unpin' })}
                  </button>
                ) : (
                  <button
                    type="button"
                    role="menuitem"
                    data-architecture-context-pin={menuNode.id}
                    onClick={() => {
                      selectionController.closeContextMenu();
                      onPinNode?.(menuNode);
                    }}
                    className="rounded px-2 py-1 text-left text-[11px] text-foreground outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-primary/60"
                  >
                    {t('architecture.curation.pin', { defaultValue: 'Pin to graph' })}
                  </button>
                )}
                <button
                  type="button"
                  role="menuitem"
                  data-architecture-context-remove={menuNode.id}
                  onClick={() => {
                    selectionController.closeContextMenu();
                    onRemoveNode?.(menuNode);
                  }}
                  className="rounded px-2 py-1 text-left text-[11px] text-foreground outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-primary/60"
                >
                  {t('architecture.curation.removeEntity', { defaultValue: 'Remove from graph' })}
                </button>
                {onPutNodeInChat !== undefined && (
                  <button
                    type="button"
                    role="menuitem"
                    data-architecture-context-put-in-chat={menuNode.id}
                    onClick={() => {
                      selectionController.closeContextMenu();
                      onPutNodeInChat(menuNode);
                    }}
                    className="rounded px-2 py-1 text-left text-[11px] text-foreground outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-primary/60"
                  >
                    {t('architecture.curation.putInChat', { defaultValue: 'Put in chat input' })}
                  </button>
                )}
                {isPinned && onSoloNode !== undefined && (
                  <button
                    type="button"
                    role="menuitem"
                    data-architecture-context-solo={menuNode.id}
                    onClick={() => {
                      selectionController.closeContextMenu();
                      onSoloNode(menuNode);
                    }}
                    className="rounded px-2 py-1 text-left text-[11px] text-foreground outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-primary/60"
                  >
                    {t('architecture.curation.solo', { defaultValue: 'Show only this' })}
                  </button>
                )}
              </>
            )}
            {menuEdge !== null && (
              <button
                type="button"
                role="menuitem"
                data-architecture-context-hide={menuEdge.from}
                onClick={() => {
                  selectionController.closeContextMenu();
                  onHideRelation?.(menuEdge);
                }}
                className="rounded px-2 py-1 text-left text-[11px] text-foreground outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-primary/60"
              >
                {t('architecture.curation.hideRelation', { defaultValue: 'Hide relation' })}
              </button>
            )}
          </div>
        );
      })()}
      {cornerChrome}
    </>
  );
}

type ZoomClusterProps = {
  readonly displayScale: number;
  readonly zoomFit: 'auto' | 'manual';
  readonly readoutInCluster: boolean;
  readonly duplicateReadout: boolean;
  readonly lodDepth: 0 | 1 | 2 | null;
  readonly touchUi: boolean;
  readonly shortTouch: boolean;
  readonly portraitPhone: boolean;
  readonly portraitClusterCollapsed: boolean;
  readonly onZoomStep: (factor: number) => void;
  readonly onFit: () => void;
  readonly onExpandCluster: () => void;
  readonly onCollapseCluster: () => void;
  readonly minimap: ReactNode;
};

/**
 * The bottom corner slot: the minimap and the zoom cluster in one measured
 * arrangement. The arrangement is stated inline rather than in utility classes:
 * "one absolute slot, positive gap, map before cluster" is what makes the two
 * boxes unable to intersect, and a test can read it without a laid-out browser.
 */
export function PlantUmlCornerChrome({
  displayScale,
  zoomFit,
  readoutInCluster,
  duplicateReadout,
  lodDepth,
  touchUi,
  shortTouch,
  portraitPhone,
  portraitClusterCollapsed,
  onZoomStep,
  onFit,
  onExpandCluster,
  onCollapseCluster,
  minimap,
}: ZoomClusterProps) {
  const { t } = useTranslation();
  // The zoom controls live in the on-canvas cluster (bottom right of the
  // drawing), not in the toolbar: they act on the drawing, so they belong on
  // it. 32px targets on a fine pointer, 44px on a coarse one.
  const clusterTargetStyle = touchUi ? TOUCH_TARGET_STYLE : ZOOM_CLUSTER_TARGET_STYLE;
  /** The corner slot's direction and insets: the same model the pill's slot uses. */
  const cornerLayout = bottomCornerLayout({ touchUi, shortTouch });
  const zoomGroupLabel = t('architecture.plantuml.zoomGroup', { defaultValue: 'Diagram zoom' });

  const zoomOutButton = (
    <button
      type="button"
      onClick={() => onZoomStep(1 / ZOOM_STEP)}
      aria-label={t('architecture.plantuml.zoomOut', { defaultValue: 'Zoom out' })}
      data-architecture-zoom-out="true"
      style={clusterTargetStyle}
      className={TOOLBAR_BUTTON_CLASS}
    >
      −
    </button>
  );

  const zoomInButton = (
    <button
      type="button"
      onClick={() => onZoomStep(ZOOM_STEP)}
      aria-label={t('architecture.plantuml.zoomIn', { defaultValue: 'Zoom in' })}
      data-architecture-zoom-in="true"
      style={clusterTargetStyle}
      className={TOOLBAR_BUTTON_CLASS}
    >
      +
    </button>
  );

  const fitButton = (
    <button
      type="button"
      onClick={onFit}
      aria-pressed={zoomFit === 'auto'}
      data-architecture-zoom-fit="true"
      style={clusterTargetStyle}
      className={TOOLBAR_BUTTON_CLASS}
    >
      {t('architecture.plantuml.zoomFit', { defaultValue: 'Fit to view' })}
    </button>
  );

  return (
    <div
      data-architecture-canvas-overlays="true"
      data-architecture-bottom-corner={cornerLayout.direction}
      // The inset/direction come from the shared `bottomCornerLayout` the
      // selection pill's slot is measured against.
      style={{
        position: 'absolute',
        bottom: cornerLayout.inset,
        right: cornerLayout.inset,
        display: 'flex',
        // A phone spends one ROW on the corner chrome: the collapsed
        // minimap button and the zoom cluster sit side by side, bottom
        // aligned, so the pair takes ~52px of height instead of a 204px
        // column covering the drawing's right edge. The fine-pointer tier
        // keeps its stacked column.
        flexDirection: cornerLayout.direction,
        alignItems: 'flex-end',
        rowGap: BOTTOM_SLOT_GAP_PX,
        columnGap: cornerLayout.direction === 'row' ? cornerLayout.gap : 0,
      }}
      className="pointer-events-none z-20"
    >
      {minimap}
      {/* The zoom cluster floats at the bottom right OF the drawing: the
          controls act on it, so they stay next to it instead of in the
          toolbar. The scale reading and the semantic tier live in the row
          above the canvas, not here — the cluster is only buttons. */}
      <div
        role="group"
        aria-label={zoomGroupLabel}
        data-architecture-zoom-cluster="true"
        // A phone draws ONE horizontal row (+, −, Fit, then the scale and
        // the level label as small text): 44px buttons + 4px padding a side
        // make the row exactly 52px tall. The fine-pointer tier keeps the
        // compact vertical cluster beside the drawing. The landscape-phone
        // tier trims the row to the 44px targets themselves (no extra
        // band) because its height budget is the whole point of the tier.
        style={{
          gap: shortTouch ? 4 : touchUi ? TOUCH_CONTROL_GAP_PX : 4,
          flexDirection: touchUi ? 'row' : 'column',
          height: portraitClusterCollapsed
            ? '44px'
            : shortTouch
              ? '44px'
              : touchUi
                ? '52px'
                : undefined,
        }}
        className={`pointer-events-auto flex items-center rounded-lg border border-border/60 bg-background/90 shadow-sm ${touchUi ? 'p-0' : 'flex-col p-1'}`}
      >
        {portraitClusterCollapsed ? (
          // ONE 44px button by default. It states the same percentage the
          // expanded row does, so the collapsed form is still a reading,
          // and it is the only corner control that can touch the drawing —
          // which the host's reserved band keeps it from doing.
          <button
            type="button"
            aria-expanded={false}
            aria-label={t('architecture.plantuml.zoomControls.show', {
              defaultValue: 'Show zoom controls',
            })}
            onClick={onExpandCluster}
            data-architecture-zoom-cluster-toggle="true"
            // The collapsed form IS the cluster's percentage reading on the
            // portrait tier; state it under the same attribute the expanded
            // span uses so a reading never depends on which form is shown.
            data-architecture-zoom-cluster-level="true"
            style={clusterTargetStyle}
            className={TOOLBAR_BUTTON_CLASS}
          >
            {Math.round(displayScale * 100)}%
          </button>
        ) : (
          <>
            {zoomInButton}
            {zoomOutButton}
            {fitButton}
            {/* On the compact tier the tier bar above the canvas is not on
                screen, so the cluster IS the one place the scale is stated.
                On the desktop tier the in-flow row states it and this span
                is not drawn at all — one drawing, one percentage. */}
            {(readoutInCluster || duplicateReadout) && (
              <span
                data-architecture-zoom-cluster-level="true"
                className="whitespace-nowrap text-[10px] tabular-nums text-muted-foreground"
              >
                {Math.round(displayScale * 100)}%
              </span>
            )}
            {lodDepth !== null && (
              <span data-architecture-lod-label className="whitespace-nowrap text-[10px] tabular-nums text-muted-foreground">
                {lodDepth === 2
                  ? t('architecture.plantuml.lod.tierNames', { defaultValue: 'Names' })
                  : lodDepth === 1
                    ? t('architecture.plantuml.lod.tierFrames', { defaultValue: 'Frames' })
                    : t('architecture.plantuml.lod.tierPackages', { defaultValue: 'Packages' })}
              </span>
            )}
            {portraitPhone && (
              // The way back to the small form, stated as its own 44px
              // target so it is never mistaken for a zoom-out step.
              <button
                type="button"
                aria-expanded
                aria-label={t('architecture.plantuml.zoomControls.hide', {
                  defaultValue: 'Hide zoom controls',
                })}
                onClick={onCollapseCluster}
                data-architecture-zoom-cluster-collapse="true"
                style={TOUCH_TARGET_STYLE}
                className={TOOLBAR_BUTTON_CLASS}
              >
                ▾
              </button>
            )}
          </>
        )}
      </div>
    </div>
  );
}
