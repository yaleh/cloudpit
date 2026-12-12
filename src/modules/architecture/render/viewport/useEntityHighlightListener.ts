/**
 * The cross-panel entry point of the canvas: a sibling panel selects an entity
 * by its stable id (e.g. a file referenced in chat), and the graph pins the
 * selection and drills into that entity's neighbourhood from the payload
 * already in hand — no request. Extracted from `PlantUmlGraph.tsx` by the
 * architecture viewport god-package split (task
 * `gap-routine-architecture-analysis-god-package-src-architecture-viewport-338-fanout`);
 * it is an interaction listener, so it stays in `viewport/`.
 */
import { useEffect, type RefObject } from 'react';

import { ENTITY_HIGHLIGHT_EVENT } from '@/modules/architecture/dom/graphConstants';
import type { GraphSelectionController } from '@/modules/architecture/dom/interaction/graphSelectionController';
import type {
  ArchitectureRendererNode,
  ArchitectureRendererProps,
} from '@/modules/architecture/dom/rendererContract';
import { highlightSelection } from '@/modules/architecture/layout/drawing/graphDom';
import {
  DEFAULT_NEIGHBORHOOD_HOPS,
  type ArchitectureDiagramView,
} from '@/modules/architecture/layout/plantuml/archguardToPlantUml';

type EntityHighlightOptions = {
  readonly hostRef: RefObject<HTMLDivElement | null>;
  readonly graphRef: RefObject<ArchitectureRendererProps['graph']>;
  readonly viewRef: RefObject<ArchitectureDiagramView>;
  readonly selectionController: GraphSelectionController;
  readonly setView: (view: ArchitectureDiagramView) => void;
};

export function useEntityHighlightListener({
  hostRef,
  graphRef,
  viewRef,
  selectionController,
  setView,
}: EntityHighlightOptions): void {
  useEffect(() => {
    if (typeof window === 'undefined') return;

    const onExternalHighlight = (event: Event): void => {
      const id = (event as CustomEvent<{ id?: unknown }>).detail?.id;
      if (typeof id !== 'string' || id.length === 0) return;
      const graph = graphRef.current;
      if (graph === null) return;
      const node: ArchitectureRendererNode | undefined = graph.nodes
        .find((candidate) => candidate.id === id);
      if (node === undefined) return;
      selectionController.focusNode(id);
      const host = hostRef.current;
      if (host !== null) highlightSelection(host, id);
      const current = viewRef.current;
      if (current === null) return;
      const hops = current.kind === 'neighborhood' && current.entityId === id
        ? current.hops + 1
        : DEFAULT_NEIGHBORHOOD_HOPS;
      setView({ kind: 'neighborhood', entityId: id, hops });
    };

    window.addEventListener(ENTITY_HIGHLIGHT_EVENT, onExternalHighlight);
    return () => window.removeEventListener(ENTITY_HIGHLIGHT_EVENT, onExternalHighlight);
  }, [graphRef, hostRef, selectionController, setView, viewRef]);
}
