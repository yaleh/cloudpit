/**
 * The repaint of the panel's selection when it changes without a re-layout.
 * Extracted from `PlantUmlGraph.tsx` by the architecture viewport god-package
 * split (task
 * `gap-routine-architecture-analysis-god-package-src-architecture-viewport-338-fanout`);
 * the drawing paints it, but the panel selection it mirrors is interaction
 * state, so the effect stays in `viewport/`.
 */
import { useEffect, type RefObject } from 'react';

import type { GraphSelectionController } from '@/modules/architecture/dom/interaction/graphSelectionController';
import {
  clearHighlight,
  highlightSelection,
} from '@/modules/architecture/layout/drawing/graphDom';
import { paintSelectionStyles } from '@/modules/architecture/render/viewport/drawing/selectionPaint';

type PanelRelation = { readonly from: string; readonly to: string; readonly relationType: string };

type SelectionPaintOptions = {
  readonly hostRef: RefObject<HTMLDivElement | null>;
  readonly selectionController: GraphSelectionController;
  readonly selectedNodeId: string | null;
  readonly selectedRelation: PanelRelation | null;
  readonly selectedNodeIds?: readonly string[];
  readonly selectedRelations?: readonly PanelRelation[];
};

/**
 * Repaint the selection whenever the panel changes it. The draw effect applies
 * the same styles to a fresh SVG; this one covers a selection made without a
 * re-layout. The whole set is styled; `selectedNodeId` stays the primary
 * reading the pinned highlight and Delete follow.
 */
export function useSelectionPaintEffect({
  hostRef,
  selectionController,
  selectedNodeId,
  selectedRelation,
  selectedNodeIds,
  selectedRelations,
}: SelectionPaintOptions): void {
  useEffect(() => {
    const host = hostRef.current;
    if (host === null) return;
    const nodeIds = selectedNodeIds ?? (selectedNodeId === null ? [] : [selectedNodeId]);
    const relationList = selectedRelations ?? (selectedRelation === null ? [] : [selectedRelation]);
    selectionController.syncPanelSelection({
      nodeId: selectedNodeId,
      relation: selectedRelation,
      nodeIds,
      relations: relationList,
    });
    paintSelectionStyles(host, nodeIds, relationList);
    if (selectedNodeId !== null) highlightSelection(host, selectedNodeId);
    else if (relationList.length === 0) clearHighlight(host);
  }, [hostRef, selectedNodeId, selectedRelation, selectedNodeIds, selectedRelations, selectionController]);
}
