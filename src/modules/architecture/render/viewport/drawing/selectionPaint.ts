/**
 * The canvas selection painter: style the panel's node/relation set and mirror
 * it as the `data-architecture-selected` state the keyboard-focus reading is
 * distinguished from. Extracted from `PlantUmlGraph.tsx` by the architecture
 * viewport god-package split (task
 * `gap-routine-architecture-analysis-god-package-src-architecture-viewport-338-fanout`).
 */
import { applySelectionStyles } from '@/modules/architecture/layout/drawing/graphDom';

/**
 * Paint the panel's selection AND publish it as a `data-*` state. The class
 * (`.arch-selected`) is the style; the attribute is the state the keyboard
 * focus reading (`data-architecture-nav-focus`) is distinguishable from — a
 * different class AND a different data attribute for each.
 */
export function paintSelectionStyles(
  host: HTMLElement,
  nodeIds: readonly string[],
  relations: readonly { readonly from: string; readonly to: string }[],
): void {
  applySelectionStyles(host, nodeIds, relations);
  for (const marked of host.querySelectorAll('[data-architecture-selected]')) {
    marked.removeAttribute('data-architecture-selected');
  }
  for (const selected of host.querySelectorAll('.arch-selected')) {
    selected.setAttribute('data-architecture-selected', 'true');
  }
}
