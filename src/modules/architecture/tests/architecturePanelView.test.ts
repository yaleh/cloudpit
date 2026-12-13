import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import type {
  ArchitecturePanelViewInput,
} from '@/modules/architecture/render/architecturePanelModel';
import { buildArchitecturePanelView } from '@/modules/architecture/render/architecturePanelView';
import type {
  ArchitectureRendererEdge,
  ArchitectureRendererGraph,
  ArchitectureRendererNode,
} from '@/modules/architecture/dom/rendererContract';
import type { ArchitectureElementRelationFilter } from '@/modules/architecture/dom/readout/elementRelationFilter';

/**
 * The pure engine behind the architecture panel's drawable readings.
 *
 * These cases exercise `buildArchitecturePanelView` directly, with no React
 * renderer, no DOM and no PlantUML runtime: the empty, filtered, hidden-relation,
 * solo, zoomed (detail) and pinned readings, plus the structural guard that the
 * engine really is React-free. They are the AC1/AC2 seam's own tests; the tab's
 * rendered behavior stays covered by `architectureTab.test.tsx` and the layout /
 * PlantUML suites.
 */

const REPO_ROOT = process.cwd();

const SHOW_ALL: ArchitectureElementRelationFilter = {
  kinds: ['class', 'interface', 'enum', 'abstract', 'function', 'other'],
  relations: 'structural',
  hideIsolated: false,
  keepMentionedKinds: [],
};

function node(
  id: string,
  options: Partial<ArchitectureRendererNode> = {},
): ArchitectureRendererNode {
  return { id, label: id, distance: 1, ...options };
}

function edge(from: string, to: string, relationType = 'dependency'): ArchitectureRendererEdge {
  return { from, to, relationType };
}

function input(overrides: Partial<ArchitecturePanelViewInput> = {}): ArchitecturePanelViewInput {
  return {
    rawNeighbourhood: null,
    granularity: 'entity',
    filter: SHOW_ALL,
    hiddenEdgeKeys: new Set(),
    soloNodeId: null,
    detail: 'all',
    serverHidden: undefined,
    focusNodeId: null,
    pinnedIds: [],
    ...overrides,
  };
}

describe('buildArchitecturePanelView', () => {
  it('answers an empty payload with the identity readings, not an error', () => {
    const view = buildArchitecturePanelView(input());

    expect(view.filteredGraph).toBeNull();
    expect(view.activeNeighbourhood).toBeNull();
    expect(view.displayNeighbourhood).toBeNull();
    expect(view.detailRanking).toBeNull();
    expect(view.detailReading).toBeUndefined();
    expect(view.layoutFit).toBeNull();
    expect(view.layoutPinnedIds).toEqual([]);
    expect(view.displayFilter.kinds).toEqual(SHOW_ALL.kinds);
  });

  it('applies the element axis on the entity view and keeps every kind on the file view', () => {
    const graph: ArchitectureRendererGraph = {
      nodes: [node('c1', { kind: 'class' }), node('f1', { kind: 'function' })],
      edges: [],
    };
    const filter: ArchitectureElementRelationFilter = { ...SHOW_ALL, kinds: ['class'] };

    const entity = buildArchitecturePanelView(input({ rawNeighbourhood: graph, granularity: 'entity', filter }));
    expect(entity.filteredGraph?.nodes.map((entry) => entry.id)).toEqual(['c1']);
    expect(entity.filteredGraph?.hidden.byKind.function).toBe(1);
    expect(entity.displayNeighbourhood?.nodes.map((entry) => entry.id)).toEqual(['c1']);

    const file = buildArchitecturePanelView(input({ rawNeighbourhood: graph, granularity: 'file', filter }));
    expect(file.displayFilter.kinds).toEqual(SHOW_ALL.kinds);
    expect(file.filteredGraph?.nodes.map((entry) => entry.id)).toEqual(['c1', 'f1']);
  });

  it('keeps a directly mentioned entity when its kind switch says to', () => {
    const graph: ArchitectureRendererGraph = {
      nodes: [
        node('seed', { kind: 'function', distance: 0, mentionTier: 'direct' }),
        node('f2', { kind: 'function', distance: 2 }),
      ],
      edges: [],
    };
    const filter: ArchitectureElementRelationFilter = {
      ...SHOW_ALL,
      kinds: ['class'],
      keepMentionedKinds: ['function'],
    };

    const view = buildArchitecturePanelView(input({ rawNeighbourhood: graph, filter }));
    expect(view.filteredGraph?.nodes.map((entry) => entry.id)).toEqual(['seed']);
    expect([...view.filterExemptIds]).toEqual(['seed']);
  });

  it('removes manually hidden relations as a display cut while the nodes stay', () => {
    const graph: ArchitectureRendererGraph = {
      nodes: [node('a'), node('b')],
      edges: [edge('a', 'b', 'dependency'), edge('a', 'b', 'call')],
    };

    const view = buildArchitecturePanelView(input({
      rawNeighbourhood: graph,
      // `call` keeps every relation kind, so the only cut below is the manual one.
      filter: { ...SHOW_ALL, relations: 'call' },
      hiddenEdgeKeys: new Set(['a\u0000b\u0000dependency']),
    }));

    expect(view.activeNeighbourhood?.nodes.map((entry) => entry.id)).toEqual(['a', 'b']);
    expect(view.activeNeighbourhood?.edges.map((entry) => entry.relationType)).toEqual(['call']);
  });

  it('narrows to the one-node solo slice and drops every edge', () => {
    const graph: ArchitectureRendererGraph = {
      nodes: [node('a'), node('b'), node('c')],
      edges: [edge('a', 'b'), edge('b', 'c')],
    };

    const view = buildArchitecturePanelView(input({ rawNeighbourhood: graph, soloNodeId: 'b' }));

    expect(view.activeNeighbourhood?.nodes.map((entry) => entry.id)).toEqual(['a', 'b', 'c']);
    expect(view.displayNeighbourhood?.nodes.map((entry) => entry.id)).toEqual(['b']);
    expect(view.displayNeighbourhood?.edges).toEqual([]);
  });

  it('cuts fewer nodes at the zoomed detail tier and keeps the seed', () => {
    const nodes: ArchitectureRendererNode[] = [
      node('seed', { distance: 0, mentionTier: 'direct' }),
      ...Array.from({ length: 20 }, (_, index) => node(`far-${index}`, { distance: 2 })),
    ];
    const graph: ArchitectureRendererGraph = { nodes, edges: [] };

    const all = buildArchitecturePanelView(input({ rawNeighbourhood: graph, detail: 'all' }));
    const core = buildArchitecturePanelView(input({ rawNeighbourhood: graph, detail: 'core' }));

    expect(all.detailRanking?.retainedNodeIds.size).toBe(21);
    expect(core.detailRanking?.retainedNodeIds.size).toBeLessThan(all.detailRanking!.retainedNodeIds.size);
    expect(core.detailRanking?.retainedNodeIds.has('seed')).toBe(true);
    expect(core.detailReading).toEqual({
      shown: core.detailRanking?.retainedNodeIds.size,
      totalInScope: 21,
    });
    // The renderer receives the ranked graph, not the uncut payload.
    expect(all.layoutFit?.graph.nodes.length).toBe(21);
    expect(core.layoutFit?.graph.nodes.length).toBe(core.detailRanking?.retainedNodeIds.size);
  });

  it('unions the search focus and the manual pins for the layout budget', () => {
    const graph: ArchitectureRendererGraph = { nodes: [node('f'), node('p'), node('x')], edges: [] };

    const view = buildArchitecturePanelView(input({
      rawNeighbourhood: graph,
      focusNodeId: 'f',
      pinnedIds: ['p', 'x'],
    }));

    expect(new Set(view.layoutPinnedIds)).toEqual(new Set(['f', 'p', 'x']));
  });

  it('sums the server hidden reading with the local filter cut', () => {
    const graph: ArchitectureRendererGraph = {
      nodes: [node('c1', { kind: 'class' }), node('f1', { kind: 'function' })],
      edges: [],
    };
    const filter: ArchitectureElementRelationFilter = { ...SHOW_ALL, kinds: ['class'] };

    const view = buildArchitecturePanelView(input({
      rawNeighbourhood: graph,
      filter,
      serverHidden: { byKind: { function: 2 }, byRelation: {}, isolated: 1 },
    }));

    expect(view.hiddenReading.byKind.function).toBe(3);
    expect(view.hiddenReading.isolated).toBe(1);
  });
});

describe('the pure engine is React-free', () => {
  it('imports neither React nor a hook from the engine source', () => {
    const source = readFileSync(
      resolve(REPO_ROOT, 'src', 'modules', 'architecture', 'render', 'architecturePanelView.ts'),
      'utf8',
    );

    expect(source).not.toMatch(/from\s+['"]react['"]/);
    expect(source).not.toMatch(/\buse(State|Effect|Memo|Ref|Callback|Reducer|LayoutEffect|SyncExternalStore)\b/);
  });
});
