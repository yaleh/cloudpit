/**
 * The PlantUML canvas's header/compact chrome: the one percentage reading, the
 * breadcrumb and drill actions, the export action and the visible-node summary.
 * Extracted from `PlantUmlGraph.tsx` by the architecture viewport god-package
 * split (task
 * `gap-routine-architecture-analysis-god-package-src-architecture-viewport-338-fanout`):
 * it renders the chrome the drawing is wrapped in, never the interaction state.
 */
import type { CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';

import type {
  ArchitectureDetailReading,
  ArchitectureNodeIdShape,
  ArchitectureRendererProps,
} from '@/modules/architecture/dom/rendererContract';
import { TOOLBAR_BUTTON_CLASS } from '@/modules/architecture/dom/graphConstants';
import type { LayoutOrientation } from '@/modules/architecture/dom/planning/layoutOrientation';
import { TOUCH_CONTROL_GAP_PX } from '@/modules/architecture/hooks/useTouchLayout';
import { defaultViewOf, isEntityGraph } from '@/modules/architecture/layout/drawing/graphDom';
import type { ArchitectureDiagramView } from '@/modules/architecture/layout/plantuml/archguardToPlantUml';

type DrawnReading = { readonly view: ArchitectureDiagramView; readonly nodes: number; readonly edges: number } | null;

type ZoomTierInputs = {
  readonly view: ArchitectureDiagramView;
  readonly setView: (view: ArchitectureDiagramView) => void;
  readonly idShape: ArchitectureNodeIdShape;
  readonly displayScale: number;
  readonly layoutDirection: LayoutOrientation | null;
  readonly layoutDirectionReason: string | null;
  readonly touchUi: boolean;
  readonly compactToolbar: boolean;
  readonly touchTargetStyle: CSSProperties | undefined;
  readonly canDrill: boolean;
  readonly onDrill: () => void;
  readonly onExplosion: () => void;
  readonly graph: ArchitectureRendererProps['graph'];
};

/**
 * The single zoom-tier group: ONE scale reading plus the breadcrumb/drill
 * actions. The Focus | Overview switch that used to sit here is retired with
 * the focus policy itself.
 */
function ZoomTierGroup({
  view,
  setView,
  idShape,
  displayScale,
  layoutDirection,
  layoutDirectionReason,
  touchUi,
  compactToolbar,
  touchTargetStyle,
  canDrill,
  onDrill,
  onExplosion,
  graph,
}: ZoomTierInputs) {
  const { t } = useTranslation();

  /**
   * What the reader is looking at while a neighbourhood is open, said in the
   * toolbar on BOTH tiers.
   *
   * Double-clicking an entity replaces the drawing with a smaller one and used
   * to state nothing: the only new chrome was "Back to Class diagram" and
   * "Explosion view", which name where the reader could go, never where they
   * were. The status names the entity — and the entity is named the way the
   * panel names it everywhere else: the payload's own label, falling back to
   * the id's last segment so an opaque scope prefix never reaches a reader.
   */
  const neighbourhoodStatus = (() => {
    if (view.kind !== 'neighborhood') return null;
    const node = graph.nodes.find((candidate) => candidate.id === view.entityId);
    const label = node === undefined ? '' : node.label.trim();
    const name = label !== '' && label !== view.entityId
      ? label
      : view.entityId.slice(view.entityId.lastIndexOf('.') + 1);
    return t('architecture.plantuml.neighbourhoodStatus', {
      defaultValue: 'Neighbourhood of {{entity}} · {{hops}} hop(s)',
      entity: name,
      hops: view.hops,
    });
  })();

  // The breadcrumb is offered ONLY from a real drill-down (a neighbourhood or
  // an expanded group). It used to follow `!atDefaultView`, which also counted
  // the explosion view — so "Back to overview" appeared when nothing had been
  // drilled at all.
  const inDrillView = view.kind === 'neighborhood' || view.kind === 'group';
  const backTargetLabel = isEntityGraph(idShape)
    ? t('architecture.plantuml.classDiagram', { defaultValue: 'Class diagram' })
    : t('architecture.plantuml.overview', { defaultValue: 'Overview' });
  const backButton = inDrillView
    ? (
      <button
        type="button"
        onClick={() => setView(defaultViewOf(idShape))}
        data-architecture-back="true"
        style={touchTargetStyle}
        className={`${TOOLBAR_BUTTON_CLASS} text-left`}
      >
        {t('architecture.plantuml.backTo', {
          defaultValue: 'Back to {{view}}',
          view: backTargetLabel,
        })}
      </button>
    )
    : null;

  // The explosion view draws the whole graph as one nested hierarchy; zooming it
  // then switches visibility levels instead of re-laying it.
  const explosionButton = view.kind === 'hierarchy'
    ? null
    : (
      <button
        type="button"
        onClick={onExplosion}
        data-architecture-explosion="true"
        // The label alone never said what the view is; the tooltip does, in the
        // same words a hover anywhere else on this canvas would use.
        title={t('architecture.plantuml.explosionHint', {
          defaultValue: 'Draw every entity as its own box, the whole graph at once',
        })}
        style={touchTargetStyle}
        className={`${TOOLBAR_BUTTON_CLASS} text-left`}
      >
        {t('architecture.plantuml.explosion', { defaultValue: 'Explosion view' })}
      </button>
    );

  const drillButton = canDrill
    ? (
      <button
        type="button"
        onClick={onDrill}
        data-architecture-drill-in="true"
        style={touchTargetStyle}
        className={TOOLBAR_BUTTON_CLASS}
      >
        {t('architecture.plantuml.drillIn', { defaultValue: 'Drill in' })}
      </button>
    )
    : null;

  // The compact tier has no visible in-flow row (the tier is portaled into the
  // Adjust sheet, which is shut by default), so the reading rides in the
  // on-canvas zoom cluster instead — always drawn, always exactly once.
  const readoutInCluster = compactToolbar;

  /** The single place the actual scale is stated, so fit (e.g. 42%) and 100% are distinguishable. */
  const zoomReadout = (
    <span
      data-architecture-zoom-level
      // The zoom readout carries the same orientation reading as the layout
      // row: the scale on screen and the direction that produced it are one
      // statement about the drawing.
      data-architecture-layout-direction={layoutDirection ?? undefined}
      data-architecture-layout-direction-reason={layoutDirectionReason ?? undefined}
      className="min-w-9 text-center tabular-nums"
    >
      {Math.round(displayScale * 100)}%
    </span>
  );

  return (
    <div
      data-architecture-zoom-tier="true"
      role="group"
      aria-label={t('architecture.plantuml.zoomTier', { defaultValue: 'Zoom level' })}
      style={{ gap: touchUi ? TOUCH_CONTROL_GAP_PX : 4 }}
      className="pointer-events-auto flex max-w-full flex-wrap items-center rounded-lg border border-border/60 bg-background/90 p-1 text-[11px] text-muted-foreground shadow-sm"
    >
      {!readoutInCluster && zoomReadout}
      {neighbourhoodStatus !== null && (
        <span
          data-architecture-neighbourhood-status="true"
          className="min-w-0 max-w-full truncate"
        >
          {neighbourhoodStatus}
        </span>
      )}
      {backButton}
      {explosionButton}
      {drillButton}
    </div>
  );
}

/**
 * The row above the canvas: the panel owns the row itself (the one-line readout
 * sits on its left) and hands this renderer the right-hand cell; standalone,
 * the renderer draws the row.
 */
export function PlantUmlGraphHeaderControls({
  compactToolbar,
  ...tier
}: ZoomTierInputs) {
  return (
    <span
      data-architecture-graph-header-controls="true"
      // Desktop pins the tier to the header's right edge; the compact tier's
      // Adjust sheet stacks its sections, so the same row is left-aligned
      // there (right-aligned, it left a strip of empty space down the left).
      className={`flex min-w-0 max-w-full flex-wrap items-center gap-1 ${
        compactToolbar ? 'w-full justify-start' : 'justify-end'
      }`}
    >
      <ZoomTierGroup compactToolbar={compactToolbar} {...tier} />
    </span>
  );
}

/**
 * The compact tier's menu content: the view label, the export action and the
 * visible-node summary, drawn at the same 44px targets inside the panel's
 * overflow menu. The zoom tier is NOT here — it lives in the in-flow row above
 * the canvas on every tier.
 */
export function PlantUmlGraphCompactControls({
  view,
  graph,
  drawn,
  detailReading,
  touchTargetStyle,
  onExport,
}: {
  readonly view: ArchitectureDiagramView;
  readonly graph: ArchitectureRendererProps['graph'];
  readonly drawn: DrawnReading;
  readonly detailReading?: ArchitectureDetailReading;
  readonly touchTargetStyle: CSSProperties | undefined;
  readonly onExport?: () => void;
}) {
  const { t } = useTranslation();
  const viewLabel = view.kind === 'overview'
    ? t('architecture.plantuml.overview', { defaultValue: 'Overview' })
    : view.kind === 'group'
      ? t('architecture.plantuml.group', { defaultValue: 'Group: {{group}}', group: view.prefix })
      : view.kind === 'hierarchy'
        ? t('architecture.plantuml.explosion', { defaultValue: 'Explosion view' })
        : t('architecture.plantuml.neighborhood', {
            defaultValue: '{{entity}} · {{hops}} hop(s)',
            entity: view.entityId,
            hops: view.hops,
          });

  // When the panel has a detail knob above this renderer it hands over the two
  // numbers the reader asked about (retained vs. in-scope). Without one — this
  // component rendered directly — the summary stays the local drawn/total
  // reading it always was.
  const visibleSummary = detailReading === undefined ? (
    t('architecture.visibleNodes', {
      defaultValue: '{{visible}} of {{total}} nodes',
      visible: drawn?.view === view ? drawn.nodes : 0,
      total: graph.nodes.length,
    })
  ) : (
    t('architecture.controls.detailReading', {
      defaultValue: 'Showing {{shown}} of {{total}} related nodes',
      shown: detailReading.shown,
      total: detailReading.totalInScope,
    })
  );
  const exportButton = onExport === undefined
    ? null
    : (
      <button
        type="button"
        // The panel owns the menu this button is drawn into, so closing it is
        // the panel's job too (its `onExport` closes the menu after writing).
        onClick={() => onExport()}
        data-architecture-overflow-export="true"
        style={touchTargetStyle}
        className={`${TOOLBAR_BUTTON_CLASS} text-left`}
      >
        {t('architecture.exportMmd', { defaultValue: 'Export .mmd' })}
      </button>
    );
  return (
    <span data-architecture-compact-controls="true" className="flex flex-col gap-1">
      <span className="flex flex-wrap items-center gap-2">
        <span data-architecture-view-label>{viewLabel}</span>
      </span>
      {exportButton}
      <span
        data-architecture-visible-summary
        data-architecture-detail-shown={detailReading?.shown}
        data-architecture-detail-total={detailReading?.totalInScope}
      >
        {visibleSummary}
      </span>
    </span>
  );
}
