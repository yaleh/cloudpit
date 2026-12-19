/**
 * The architecture panel's TYPE CONTRACT — the leaf every view module reads, and the
 * reason the render tree is not one file-level import cycle.
 *
 * WHY THIS FILE EXISTS (finding `file-scc-src-architecture-render-9`, routine
 * `architecture-analysis`, runId `architecture-analysis-1794995539540`).
 * Nine files of `src/modules/architecture/render` formed one file-level SCC:
 * `ArchitecturePanel.tsx` imports the shell, the shell imports the ready view, the ready
 * view imports every fragment module, and each of those imported `ArchitecturePanelScope`
 * (or `ArchitecturePanelModel`) BACK from `ArchitecturePanel.tsx` — a type import still an
 * edge in the file-level reading. The owner file therefore sat in a cycle with its own
 * views. The model type now lives HERE: the fragments depend downward on this leaf, and
 * `ArchitecturePanel.tsx` depends on the fragments, so the direction is one-way and the
 * SCC is closed (the same move `src/shared/api/client.ts` made for the voiceConfig barrel).
 *
 * WHAT IS DECLARED, NOT DERIVED. The model used to be
 * `ReturnType<typeof useArchitecturePanelModel>`, which forced every consumer to import the
 * owner hook's file to name its own props. Inverting the dependency means naming the contract
 * explicitly: the four branch arms below are the panel model's whole surface. The owner hook
 * still constructs the object, and its value must satisfy these arms — a field renamed in the
 * hook is a type error at the shell's `model=` hand-off, not a silently stale contract.
 *
 * This file is types only: no runtime value may be added here, or the leaf would carry
 * behaviour and stop being a leaf.
 *
 * WHY NOT `src/shared/types.ts`. The module standard puts a type read by several files in the
 * shared file, but this contract is a composite of MODULE-PRIVATE readings (the curation, chrome,
 * search and filter controllers, the renderer contract, the panel's DOM handlers). Copying it into
 * the shared barrel would drag those internals into shared code and out through a barrel that is
 * also the frontend/server wire surface, which the same standard forbids. It stays a module-private
 * leaf with a descriptive name, reading exactly like `ArchitecturePanelActionArgs`/
 * `ArchitecturePanelActions` in `useArchitecturePanelActions.ts` — the other half of the same model.
 */
import type { ComponentType, Dispatch, KeyboardEvent as ReactKeyboardEvent, MutableRefObject, ReactElement } from 'react';
import type { TFunction, i18n as I18n } from 'i18next';

import type {
  ArchitectureCurationHiddenEdge,
  ArchitectureCurationItem,
  ArchitectureCurationState,
} from '@/modules/architecture/dom/interaction/curationStore';
import type { ArchitectureSelection, ArchitectureSelectionAction } from '@/modules/architecture/dom/interaction/selectionModel';
import type { ArchitectureLayoutBudgetFit } from '@/modules/architecture/dom/planning/layoutBudget';
import type { ArchitectureGraphStats, ArchitectureProvenance } from '@/modules/architecture/dom/planning/useArchitectureGraph';
import type { ArchitectureDetailRanking, ArchitectureDetailTier } from '@/modules/architecture/dom/readout/detailRanking';
import type {
  ArchitectureElementRelationFilter,
  ArchitectureFilterHidden,
  ArchitectureFilterResult,
  ArchitectureRelationPreset,
} from '@/modules/architecture/dom/readout/elementRelationFilter';
import type { EmptyStateCauseResult } from '@/modules/architecture/dom/readout/emptyStateCause';
import type { ArchitectureReadout } from '@/modules/architecture/dom/readout/readoutNumbers';
import type {
  ArchitectureDetailReading,
  ArchitectureDiffHighlight,
  ArchitectureDrawnPlantUml,
  ArchitectureEntityKind,
  ArchitectureFitRequest,
  ArchitectureRendererEdge,
  ArchitectureRendererGraph,
  ArchitectureRendererHover,
  ArchitectureRendererNode,
  ArchitectureRendererProps,
} from '@/modules/architecture/dom/rendererContract';
import type { ProjectSearchResult } from '@/modules/architecture/hooks/useProjectSearch';
import type { ArchitectureDiagramView } from '@/modules/architecture/layout/plantuml/archguardToPlantUml';
import type { ArchitectureGranularity } from '@/modules/architecture/layout/panel/panelFilters';
import type { ArchitectureFilterController } from '@/modules/architecture/render/architectureFilterController';
import type {
  ArchitectureSearchCandidate,
  ArchitectureSearchController,
} from '@/modules/architecture/render/architectureSearchController';
import type { ArchitectureCurationPage } from '@/modules/architecture/render/curation/ArchitectureCurationManager';
import type { ArchitectureCurationController, ArchitectureCurationToast } from '@/modules/architecture/render/curation/architectureCurationController';
import type {
  ArchitectureExportNotice,
  ArchitectureFitExportController,
  ArchitectureScopeHiddenDelta,
} from '@/modules/architecture/render/curation/architectureFitExportController';
import type { ArchitectureFullscreenState } from '@/modules/architecture/render/useArchitectureFullscreen';
import type {
  ArchitectureChromeController,
  ArchitectureChromeFocusTarget,
  ArchitectureDockTabId,
} from '@/modules/architecture/render/viewport/architectureChromeController';
import type { ArchitectureRefreshStatus } from '@/shared/types';

/** The selected project/session the panel draws, and the seams its host may plug in. */
export type ArchitecturePanelProps = {
  /** The selected project's DB id; the endpoint resolves it to a project root. */
  projectId: string | null;
  /** The selected session whose transcript supplies the graph's seeds. */
  sessionId: string | null;
  /**
   * The project's display name and the session's title, for the text page's
   * copied header. Optional: a standalone embed falls back to the ids.
   */
  projectName?: string | null;
  sessionTitle?: string | null;
  /**
   * The graph renderer implementation, defaulting to the PlantUML/ELK renderer.
   * Any component implementing the renderer contract can be swapped in here
   * without the panel knowing which library draws the graph; tests pass a
   * stand-in to prove exactly that.
   */
  renderer?: ArchitecturePanelRenderer;
  /**
   * Switches the workspace to the Chat tab. The inspector's mention hits call
   * it after asking the shared locator seam to centre the message; the panel
   * does not know how the chat is implemented.
   */
  onOpenChat?: () => void;
  /**
   * Which subgraph opens first. The shipped default is the class (entity)
   * diagram; sibling callers that want the file graph (and the existing test
   * fixtures that encode file ids) can ask for it explicitly without a toggle.
   */
  initialGranularity?: ArchitectureGranularity;
  /**
   * Render the panel as the standalone page (`/session/:sessionId/architecture`):
   * it fills the viewport, its "Put in chat input" actions travel over the
   * BroadcastChannel instead of writing this page's draft, and the Back entry
   * appears in the toolbar. The workspace passes nothing, so the in-page tab
   * keeps its shipped behavior.
   */
  standalone?: boolean;
  /**
   * The standalone page's "Back to session" action, supplied by the route that
   * owns navigation; the panel only draws the entry.
   */
  onBackToSession?: () => void;
  /**
   * The standalone page's query string (`location.search`). It decides the
   * FIRST paint only; a null/absent value leaves every stored knob in charge.
   */
  deepLinkSearch?: string;
  /**
   * The structural differences an observation tile asked this tab to mark (the
   * wall's architecture preview). A deep link's `diffNode`/`diffEdge`/`diffPkg`/
   * `diffPkgEdge` parameters carry the same set, so a preview can open this page
   * without a caller-side prop. Absent/null leaves the drawing exactly as before.
   */
  diffHighlight?: ArchitectureDiffHighlight | null;
};

/**
 * The renderer plus the two optional focus props this panel adds on top of the
 * shared contract. They stay optional so a stand-in written against
 * `ArchitectureRendererProps` alone is still a valid `renderer`.
 */
export type ArchitecturePanelRenderer = ComponentType<
  ArchitectureRendererProps & {
    readonly focusNodeId?: string | null;
    readonly focusToken?: number;
    /** Whether the focus request also opens the node's neighbourhood. */
    readonly focusDrill?: boolean;
    /** Reports the drawn view so the export menu can rebuild that document. */
    readonly onViewChange?: (view: ArchitectureDiagramView) => void;
    /** Manual curation, all optional so a stand-in renderer can ignore them. */
    readonly canCurate?: boolean;
    readonly pinnedNodeIds?: readonly string[];
    readonly onPinNode?: (node: ArchitectureRendererNode) => void;
    readonly onUnpinNode?: (node: ArchitectureRendererNode) => void;
    readonly onRemoveNode?: (node: ArchitectureRendererNode) => void;
    readonly onHideRelation?: (edge: ArchitectureRendererEdge) => void;
    readonly onSoloNode?: (node: ArchitectureRendererNode) => void;
    /** The context menu's "Put in chat input"; the panel composes the message. */
    readonly onPutNodeInChat?: (node: ArchitectureRendererNode) => void;
    readonly onUndo?: () => void;
    /** Multi-select: additive clicks, the marquee, and the whole set's styling. */
    readonly onToggleNodeClick?: (node: ArchitectureRendererNode) => void;
    readonly onToggleEdgeClick?: (edge: ArchitectureRendererEdge) => void;
    readonly onBoxSelect?: (selections: readonly ArchitectureSelection[]) => void;
    readonly onMultiSelectStart?: (node: ArchitectureRendererNode) => void;
    readonly multiSelectMode?: boolean;
    /**
     * Whether the panel is the page-internal fullscreen overlay. The renderer
     * measures the chrome painted over the viewport-sized canvas and fits
     * inside what is left; the standalone page (which shares the full-bleed
     * geometry) keeps the ordinary Fit reading.
     */
    readonly fullscreen?: boolean;
    /**
     * The project whose graph is drawn; the renderer remembers the reader's
     * explicit readable mode per project under it.
     */
    readonly projectId?: string | null;
    /**
     * The coarse drawer's covered band, in CSS pixels: the renderer reserves it
     * so neither a fitted drawing nor the selected box hides behind the drawer.
     */
    readonly bottomObscuredPx?: number;
    readonly selectedNodeIds?: readonly string[];
    readonly selectedRelations?: readonly {
      readonly from: string;
      readonly to: string;
      readonly relationType: string;
    }[];
  }
>;

/** A `{ left, top }` reading in CSS pixels. */
type PanelPoint = { readonly left: number; readonly top: number };

/** The graph facts a tooltip/selection may name — the shapes the model carries, not new behaviour. */
type RelationKey = { from: string; to: string; relationType: string };

/** The curated-panel's pin/exclude group id. */
type CurationGroupId = 'pins' | 'excluded';

/**
 * The branch screens' shared arms: the panel renders one of these before the graph is ready.
 * `no-session` names only the translator; the other two also carry the standalone chrome.
 */

/** Nothing selected yet: the shell renders the empty state and says curation needs a session. */
export type ArchitecturePanelNoSessionScope = {
  readonly branch: 'no-session';
  readonly t: TFunction<'translation', undefined>;
};

/** The graph request is in flight: the standalone chrome plus the loading line. */
export type ArchitecturePanelLoadingScope = {
  readonly branch: 'loading';
  readonly t: TFunction<'translation', undefined>;
  readonly standalone: boolean;
  readonly fillsViewport: boolean;
  readonly standaloneBackButton: ReactElement | null;
};

/**
 * The tab's own first-run / recovery screen.
 *
 * `cause: 'missing'` is the ordinary state of a project that has never been
 * analysed: the screen offers the project-level first analysis. `cause:
 * 'unreadable'` is a present analysis the server cannot parse: the screen says
 * so and offers the same analysis as the recovery. Both are project-scoped, so
 * neither needs a selected session.
 */
export type ArchitecturePanelFirstRunScope = {
  readonly branch: 'first-run';
  readonly t: TFunction<'translation', undefined>;
  readonly standalone: boolean;
  readonly fillsViewport: boolean;
  readonly standaloneBackButton: ReactElement | null;
  readonly cause: 'missing' | 'unreadable';
  /** The server's prose for an unreadable cache; `null` on the missing arm. */
  readonly reason: string | null;
  /** The shared refresh status: running / failed / succeeded, polled by the hook. */
  readonly refresh: ArchitectureRefreshStatus;
  /** Live elapsed time while the analysis runs. */
  readonly elapsedMs: number;
  /** True while the start POST itself is in flight. */
  readonly starting: boolean;
  /** A transport/refusal error from the start POST or the status GET. */
  readonly requestError: string | null;
  /** Starts the whole-project analysis. */
  readonly start: () => void;
};

/** The graph request failed: the same chrome, the message, and the retry action. */
export type ArchitecturePanelErrorScope = {
  readonly branch: 'error';
  readonly t: TFunction<'translation', undefined>;
  readonly standalone: boolean;
  readonly fillsViewport: boolean;
  readonly standaloneBackButton: ReactElement | null;
  readonly message: string;
  readonly reload: () => void;
};

/**
 * The READY arm: every reading the ready tree and its fragments receive. This is the contract
 * the extracted view modules were reaching back into `ArchitecturePanel.tsx` for.
 */
export type ArchitecturePanelReadyScope = {
  readonly branch: 'ready';
  readonly mmd: { readonly file: string; readonly entity: string };
  readonly exportStatus: ArchitectureExportNotice | null;
  readonly showCurationToast: (message: string, undoable?: boolean) => void;
  readonly dispatchSelection: Dispatch<ArchitectureSelectionAction>;
  readonly Renderer: ArchitecturePanelRenderer;
  readonly filter: ArchitectureElementRelationFilter;
  readonly scope: number;
  readonly detail: ArchitectureDetailTier;
  readonly activeNodeIds: Set<string>;
  readonly activeSearchIndex: number;
  readonly addBoxSelection: (boxed: readonly ArchitectureSelection[]) => void;
  readonly alternateGranularity: ArchitectureGranularity;
  readonly alternateTotal: number;
  readonly budgetOmitted: number;
  readonly canCurate: boolean;
  readonly canCurateEntities: boolean;
  readonly canvasHeaderHost: HTMLElement | null;
  readonly changeDetail: (next: ArchitectureDetailTier) => void;
  readonly changeFilter: (next: ArchitectureElementRelationFilter) => void;
  readonly changeGranularity: (next: ArchitectureGranularity) => void;
  readonly changeScope: (next: number) => void;
  readonly chrome: ArchitectureChromeController;
  readonly clearCurationItem: (group: CurationGroupId, id: string) => void;
  readonly clearSelectionOnCanvas: () => void;
  readonly closeDock: () => void;
  readonly closeLegend: () => void;
  readonly coarsePointer: boolean;
  readonly collapseShellSidebar: () => void;
  readonly compactHeaderButtonClass: string;
  readonly compactTargetStyle: { readonly minHeight: '44px'; readonly minWidth: '44px' } | undefined;
  readonly compactToolbar: boolean;
  readonly copyFallbackText: string | null;
  readonly copyFallbackTextareaRef: MutableRefObject<HTMLTextAreaElement | null>;
  readonly curation: ArchitectureCurationController;
  readonly curationCanUndo: boolean;
  readonly curationManagerButtonRef: MutableRefObject<HTMLButtonElement | null>;
  readonly curationManagerOpen: boolean;
  readonly curationState: ArchitectureCurationState;
  readonly curationToast: ArchitectureCurationToast | null;
  readonly detailRanking: ArchitectureDetailRanking | null;
  readonly detailReading: ArchitectureDetailReading | undefined;
  readonly diagramView: ArchitectureDiagramView;
  readonly dismissTouchHint: () => void;
  readonly displayNeighbourhood: ArchitectureRendererGraph | null;
  readonly dockLayoutLocked: boolean;
  readonly dockOpen: boolean;
  readonly dockSummary: string | null;
  readonly dockTab: ArchitectureDockTabId;
  readonly dockTier: 'desktop' | 'drawer' | 'side';
  readonly drawnEmpty: boolean;
  readonly drawnGraph: ArchitectureRendererGraph;
  readonly drawnKindParts: string[];
  readonly drawnPlantUml: ArchitectureDrawnPlantUml | null;
  readonly emptyViewMessage: string;
  readonly emptyStateCause: EmptyStateCauseResult;
  readonly escapeSelection: () => void;
  readonly fillsViewport: boolean;
  readonly filterButtonRef: MutableRefObject<HTMLButtonElement | null>;
  readonly filterMenuOpen: boolean;
  readonly filterPosition: PanelPoint | null;
  readonly fitExport: ArchitectureFitExportController;
  readonly fitRequest: ArchitectureFitRequest | null;
  readonly focusTarget: ArchitectureChromeFocusTarget | null;
  readonly fullscreen: ArchitectureFullscreenState;
  readonly fullscreenButtonRef: MutableRefObject<HTMLButtonElement | null>;
  readonly granularity: ArchitectureGranularity;
  readonly handleCanvasFullscreenKey: (event: ReactKeyboardEvent<HTMLDivElement>) => void;
  readonly handleNodeHover: (reading: ArchitectureRendererHover | null) => void;
  readonly hasSeeds: boolean;
  readonly headerButtonClass: string;
  readonly hiddenReading: ArchitectureFilterHidden;
  readonly hideRelation: (edge: RelationKey) => void;
  readonly hoverHintPosition: PanelPoint | null;
  readonly hoverHintText: string;
  readonly hoverReading: {
    readonly id: string;
    readonly label: string;
    readonly file: string;
    readonly incoming: number;
    readonly outgoing: number;
    readonly hidden: number;
  } | null;
  readonly hoverVisible: boolean;
  readonly i18n: I18n;
  readonly includeToolResults: boolean;
  readonly inspectRelatedNode: (nodeId: string) => void;
  readonly kindLabel: (kind: ArchitectureEntityKind) => string;
  readonly layoutFit: ArchitectureLayoutBudgetFit | null;
  readonly legendButtonRef: MutableRefObject<HTMLButtonElement | null>;
  readonly legendOpen: boolean;
  readonly mentionedKindCounts: Readonly<Partial<Record<ArchitectureEntityKind, number>>>;
  readonly mentionedKinds: ArchitectureEntityKind[];
  readonly multiSelectMode: boolean;
  readonly neighbourhood: ArchitectureRendererGraph;
  readonly onOpenChat: (() => void) | undefined;
  readonly openRefreshDialog: (trigger: HTMLElement | null) => void;
  readonly panelRootRef: MutableRefObject<HTMLDivElement | null>;
  readonly pauseCurationToast: () => void;
  readonly pinItem: (item: ArchitectureCurationItem, label?: string) => void;
  readonly pinNode: (node: ArchitectureRendererNode) => void;
  readonly pinnedIdSet: Set<string>;
  readonly pinnedIds: string[];
  readonly portraitPhone: boolean;
  readonly projectId: string | null;
  readonly projectName: string | null;
  readonly projectSearch: ProjectSearchResult;
  readonly provenance: ArchitectureProvenance;
  readonly readout: ArchitectureReadout;
  readonly readoutOpen: boolean;
  readonly readoutRowRef: MutableRefObject<HTMLDivElement | null>;
  readonly readoutSummary: string;
  readonly refresh: {
    readonly status: ArchitectureRefreshStatus;
    readonly elapsedMs: number;
    readonly starting: boolean;
    readonly requestError: string | null;
    readonly start: () => void;
  };
  readonly refreshDialogOpen: boolean;
  readonly refreshDialogReturnFocusRef: { readonly current: HTMLElement | null };
  readonly refreshFailureReason: string | null;
  readonly refreshRunning: boolean;
  readonly refreshing: boolean;
  readonly relationPresetLabel: (preset: ArchitectureRelationPreset) => string;
  readonly relationTypeLabel: (relationType: string) => string;
  readonly reload: () => void;
  readonly removeNode: (node: ArchitectureRendererNode) => void;
  readonly resolvedDiffHighlight: ArchitectureDiffHighlight | null;
  readonly restoreEdge: (edge: ArchitectureCurationHiddenEdge) => void;
  readonly restoreGroup: (group: ArchitectureCurationPage) => void;
  readonly restoreItem: (group: CurationGroupId, id: string) => void;
  readonly resumeCurationToast: () => void;
  readonly revealNode: (nodeId: string, outOfRange: boolean, drill?: boolean) => void;
  readonly scopeHiddenDelta: ArchitectureScopeHiddenDelta | null;
  readonly scopeHygieneOpen: boolean;
  readonly search: ArchitectureSearchController;
  readonly searchMatches: readonly ArchitectureSearchCandidate[];
  readonly searchOpen: boolean;
  readonly searchPending: boolean;
  readonly searchQuery: string;
  readonly selectNodeOnCanvas: (node: ArchitectureRendererNode) => void;
  readonly selectRelationOnCanvas: (edge: ArchitectureRendererEdge) => void;
  readonly selectedNodeId: string | null;
  readonly selectedNodeIds: string[];
  readonly selectedRelation: RelationKey | null;
  readonly selectedRelations: RelationKey[];
  readonly selection: ArchitectureSelection | null;
  readonly selections: readonly ArchitectureSelection[];
  /**
   * The selected session, or `null` for a project-level reading. The panel draws
   * the whole project when no conversation is selected; manual curation stays
   * per-session and says why it is disabled in that state.
   */
  readonly sessionId: string | null;
  readonly sessionTitle: string | null;
  readonly settings: ArchitectureFilterController;
  readonly sheetControlsHost: HTMLElement | null;
  readonly sheetOpen: boolean;
  readonly sheetTriggerRef: MutableRefObject<HTMLButtonElement | null>;
  readonly shortTouch: boolean;
  readonly showHiddenMentioned: () => void;
  readonly showHiddenSearchMatch: (match: { readonly node: ArchitectureRendererNode }) => void;
  readonly showScopeHiddenKinds: () => void;
  readonly soloNodeId: string | null;
  readonly standalone: boolean;
  readonly standaloneBackButton: ReactElement | null;
  readonly startMultiSelect: (node: ArchitectureRendererNode) => void;
  readonly stats: ArchitectureGraphStats;
  readonly t: TFunction<'translation', undefined>;
  readonly textFilterSummary: string;
  readonly textViewLabel: string;
  readonly toggleKeepMentioned: (kind: ArchitectureEntityKind) => void;
  readonly toggleKind: (kind: ArchitectureEntityKind) => void;
  readonly toggleNodeOnCanvas: (node: ArchitectureRendererNode) => void;
  readonly toggleRelationOnCanvas: (edge: ArchitectureRendererEdge) => void;
  readonly toggleSelection: (entry: ArchitectureSelection) => void;
  readonly topChromePx: number;
  readonly touchDrawerHeight: number;
  readonly touchHintDismissed: boolean;
  readonly trayExpanded: boolean;
  readonly truncation: { truncated: boolean; shown: number; total: number };
  readonly undoCuration: () => void;
  readonly unpinNode: (node: ArchitectureRendererNode) => void;
  readonly unresolvedOpen: boolean;
  readonly visibleHover: ArchitectureRendererHover | null;
};

/**
 * The PURE view-model seam's input (`architecturePanelView.ts`): the facts a
 * render needs, with no React object among them. The owner hook reads each from
 * its controllers/state and makes one call; the engine has no hooks, effects or
 * DOM, so the draw derivation is testable without a renderer.
 */
export type ArchitecturePanelViewInput = {
  /** The payload as it arrived for the current subgraph; null before it loads. */
  readonly rawNeighbourhood: ArchitectureRendererGraph | null;
  /** Which subgraph is on screen — decides whether the element axis applies. */
  readonly granularity: ArchitectureGranularity;
  /** The reader's remembered element/relation selection. */
  readonly filter: ArchitectureElementRelationFilter;
  /** The manually hidden relations, as `from\0to\0relationType` content keys. */
  readonly hiddenEdgeKeys: ReadonlySet<string>;
  /** The one-node "only show it" slice, or null for the whole graph. */
  readonly soloNodeId: string | null;
  /** The detail tier (the zoom-shaped cut) the ranking applies. */
  readonly detail: ArchitectureDetailTier;
  /** What the server reported hiding for the request; absent before it loads. */
  readonly serverHidden: ArchitectureFilterHidden | undefined;
  /** The node a search asked to centre; it survives the layout budget. */
  readonly focusNodeId: string | null;
  /** The curation store's manual pins; they survive the layout budget too. */
  readonly pinnedIds: readonly string[];
};

/**
 * What the pure engine returns: the drawable graph at each stage of the cut,
 * plus the hidden-count, detail and layout readings built from it. Every field
 * is a value the ready tree renders; none is React state.
 */
export type ArchitecturePanelView = {
  /** Direct seeds and pins the local filter may not remove. */
  readonly filterExemptIds: ReadonlySet<string>;
  /** The element/relation filter the current granularity actually applies. */
  readonly displayFilter: ArchitectureElementRelationFilter;
  /** The arrived payload after `applyFilter`, with its own hidden reading. */
  readonly filteredGraph: ArchitectureFilterResult | null;
  /** `filteredGraph` with the manually hidden relations removed. */
  readonly activeNeighbourhood: ArchitectureRendererGraph | null;
  /** `activeNeighbourhood` after the one-node solo slice. */
  readonly displayNeighbourhood: ArchitectureRendererGraph | null;
  /** What the server's request filter plus the local filter removed. */
  readonly hiddenReading: ArchitectureFilterHidden;
  /** The detail tier's ranking over `displayNeighbourhood`. */
  readonly detailRanking: ArchitectureDetailRanking | null;
  /** Retained vs. in-scope counts for the detail knob. */
  readonly detailReading: ArchitectureDetailReading | undefined;
  /** The focused node plus the manual pins, unioned for the layout budget. */
  readonly layoutPinnedIds: readonly string[];
  /** The graph the renderer is handed, after the layout budget's cut. */
  readonly layoutFit: ArchitectureLayoutBudgetFit | null;
};

/** The panel model: one branch screen at a time, ending in the ready tree's full scope. */
export type ArchitecturePanelScope =
  | ArchitecturePanelNoSessionScope
  | ArchitecturePanelFirstRunScope
  | ArchitecturePanelLoadingScope
  | ArchitecturePanelErrorScope
  | ArchitecturePanelReadyScope;

/** Backwards-compatible name: the model IS the scope union, seen from the owner. */
export type ArchitecturePanelModel = ArchitecturePanelScope;
