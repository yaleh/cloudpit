/**
 * The architecture panel's PURE view-model seam (task
 * `gap-architecture-ui-pure-render-seam`).
 *
 * WHY THIS FILE EXISTS. `ArchitecturePanel.tsx` is the composition root: it owns
 * the request, the controllers, the React state and the event handlers. It also
 * used to own the local DRAW derivation — the element/relation filter over the
 * arrived payload, the hidden-relation cut, the one-node solo slice, the detail
 * tier's ranking, and the layout budget's final cut — as ten separate memoized
 * calls interleaved with the owner wiring. That derivation is a pure function of
 * facts the panel already has (graph, filter, zoom/detail, selection/pins); it
 * needs no hooks, effects, refs or DOM, and it is exactly the part worth testing
 * without a renderer.
 *
 * This module is that function. Its input and output are declared in
 * `architecturePanelModel.ts` (`ArchitecturePanelViewInput` /
 * `ArchitecturePanelView`) beside the rest of the panel's contract, and the
 * owner hook makes ONE call to it. Nothing here imports React, and nothing here
 * touches the DOM: the drawable nodes/edges, the labels' hidden counts and the
 * layout-budget fit are values, so a test can assert them directly (see
 * `architecturePanelView.test.ts`).
 *
 * `graphDom.ts` and `semanticZoomLayout.ts` are deliberately NOT touched: the
 * seam moves the panel's view derivation, not the renderer's drawing rules.
 */
import { rankArchitectureDetail, type ArchitectureDetailRanking } from '@/modules/architecture/dom/readout/detailRanking';
import {
  applyFilter,
  ARCHITECTURE_ELEMENT_KINDS,
  type ArchitectureElementRelationFilter,
  type ArchitectureFilterResult,
} from '@/modules/architecture/dom/readout/elementRelationFilter';
import {
  fitToLayoutBudget,
  LAYOUT_NODE_BUDGET,
  type ArchitectureLayoutBudgetFit,
} from '@/modules/architecture/dom/planning/layoutBudget';
import type {
  ArchitectureDetailReading,
  ArchitectureRendererEdge,
  ArchitectureRendererGraph,
} from '@/modules/architecture/dom/rendererContract';
import { addHidden, EMPTY_HIDDEN } from '@/modules/architecture/layout/panel/panelFilters';
import type { ArchitecturePanelView, ArchitecturePanelViewInput } from '@/modules/architecture/render/architecturePanelModel';

/** The hidden-relation key: the same pair can carry more than one relation kind. */
function hiddenEdgeKey(edge: ArchitectureRendererEdge): string {
  return `${edge.from}\u0000${edge.to}\u0000${edge.relationType}`;
}

/**
 * A node the local filter may not cut: a direct transcript seed (stated by the
 * same rule `applyFilter` applies) or a manual pin. The pin is exempt from the
 * element axis and the isolated-node cut exactly like a direct seed, while still
 * being its own tier in the drawing.
 */
function exemptNodeIds(rawNeighbourhood: ArchitectureRendererGraph | null): ReadonlySet<string> {
  return new Set(
    (rawNeighbourhood?.nodes ?? [])
      .filter((node) => (
        node.mentionTier === 'pinned'
        || (node.distance === 0 && (node.mentionTier === undefined || node.mentionTier === 'direct'))
      ))
      .map((node) => node.id),
  );
}

/**
 * Build every drawable reading from the panel's current facts in one pass.
 *
 * The order is the one the panel has always applied, and it is part of the
 * contract:
 *
 * 1. filter the arrived payload (`applyFilter`), exempting seeds and pins;
 * 2. drop the manually hidden relations (display-only; the nodes stay);
 * 3. apply the one-node "only show it" solo slice;
 * 4. rank the surviving graph at the requested detail tier;
 * 5. fit the ranked graph into the layout budget, keeping the focused/pinned
 *    nodes even when their own importance would place them past the cut.
 *
 * The hidden-count reading is summed from the server's own removal count and
 * the local filter's, because the server counted the request's filter against
 * the UNFILTERED scope while a narrower local selection adds its own cut.
 */
export function buildArchitecturePanelView(input: ArchitecturePanelViewInput): ArchitecturePanelView {
  const {
    rawNeighbourhood,
    granularity,
    filter,
    hiddenEdgeKeys,
    soloNodeId,
    detail,
    serverHidden,
    focusNodeId,
    pinnedIds,
  } = input;

  const filterExemptIds = exemptNodeIds(rawNeighbourhood);
  // The element axis is the class view's alone: a file node carries no kind, so
  // the file view keeps every kind while still honouring the relation/isolated
  // axes (an inert list there needs no second filter shape).
  const displayFilter: ArchitectureElementRelationFilter = {
    kinds: granularity === 'entity' ? filter.kinds : ARCHITECTURE_ELEMENT_KINDS,
    relations: filter.relations,
    hideIsolated: filter.hideIsolated,
    keepMentionedKinds: filter.keepMentionedKinds,
  };
  const filteredGraph: ArchitectureFilterResult | null = rawNeighbourhood === null
    ? null
    : applyFilter(rawNeighbourhood, displayFilter, filterExemptIds);
  const activeNeighbourhood: ArchitectureRendererGraph | null = filteredGraph === null
    ? null
    : {
        nodes: filteredGraph.nodes,
        edges: filteredGraph.edges.filter((edge) => !hiddenEdgeKeys.has(hiddenEdgeKey(edge))),
      };
  const displayNeighbourhood: ArchitectureRendererGraph | null = soloNodeId === null || activeNeighbourhood === null
    ? activeNeighbourhood
    : (() => {
        const node = activeNeighbourhood.nodes.find((candidate) => candidate.id === soloNodeId);
        return node === undefined ? activeNeighbourhood : { nodes: [node], edges: [] };
      })();
  const hiddenReading = addHidden(serverHidden ?? EMPTY_HIDDEN, filteredGraph?.hidden ?? EMPTY_HIDDEN);
  const detailRanking: ArchitectureDetailRanking | null = displayNeighbourhood === null
    ? null
    : rankArchitectureDetail(displayNeighbourhood.nodes, displayNeighbourhood.edges, detail);
  // The two numbers the detail knob reports: retained vs. in-scope (pre-cut).
  const detailReading: ArchitectureDetailReading | undefined = detailRanking === null || displayNeighbourhood === null
    ? undefined
    : { shown: detailRanking.retainedNodeIds.size, totalInScope: displayNeighbourhood.nodes.length };
  // A pin (and the search's focus target) must survive the layout budget's cut:
  // the reader asked for that node explicitly.
  const layoutPinnedIds: readonly string[] = [
    ...new Set([...(focusNodeId === null ? [] : [focusNodeId]), ...pinnedIds]),
  ];
  // PlantUML/ELK runs on the main thread and its cost grows super-linearly with
  // the node count, so an over-budget drawing would freeze the tab. The budget
  // is a local view bound; it never re-enters the fetch.
  const layoutFit: ArchitectureLayoutBudgetFit | null = displayNeighbourhood === null
    ? null
    : fitToLayoutBudget(
        displayNeighbourhood.nodes,
        displayNeighbourhood.edges,
        detail,
        LAYOUT_NODE_BUDGET,
        layoutPinnedIds,
      );

  return {
    filterExemptIds,
    displayFilter,
    filteredGraph,
    activeNeighbourhood,
    displayNeighbourhood,
    hiddenReading,
    detailRanking,
    detailReading,
    layoutPinnedIds,
    layoutFit,
  };
}
