import { useEffect, useState, useSyncExternalStore } from 'react';

/**
 * The lane switcher's state owner.
 *
 * A discussion is a read-only branch of the main conversation, so the two lines
 * must never share a writable surface: a draft typed on one line, the selection
 * a reader made, the scroll position of the preview, and above all the *target*
 * a send would go to all belong to the lane they were made in. This file keeps
 * those per-lane facts in one React-free controller, keyed by lane id, so the
 * component can only ever read the active lane's slice.
 *
 * The controller deliberately owns no browser API of its own: `popstate` is
 * wired by {@link useDiscussionLanes}, which means the state machine can be
 * driven directly in a unit test and by the component in the app.
 */

/** The id every caller uses for the writable main line. */
export const MAIN_LANE_ID = 'main';

/** The narrow breakpoint the switcher reads. Wide side-by-side is a later option; the base form is single-area. */
export const NARROW_LANE_QUERY = '(max-width: 767px)';

export type DiscussionLaneKind = 'main' | 'discussion';

export type DiscussionLaneSelection = {
  messageId: string;
  text: string;
};

export type DiscussionLaneMessage = {
  id: string;
  role: 'user' | 'assistant';
  content: string;
};

/** The immutable description of one lane, as the host supplies it. */
export type DiscussionLaneInput = {
  id: string;
  kind: DiscussionLaneKind;
  title: string;
  /** Where a discussion forked from, e.g. `from turn 2 · after “the plan”`. */
  anchorLabel?: string;
  messages?: readonly DiscussionLaneMessage[];
};

/** One lane plus the mutable state owned for it. */
export type DiscussionLane = DiscussionLaneInput & {
  messages: readonly DiscussionLaneMessage[];
  draft: string;
  scrollTop: number;
  selection: DiscussionLaneSelection | null;
  expanded: boolean;
  /** Discussions are read-only; the main line is not. */
  readOnly: boolean;
  /** Whether a submit on this lane is allowed at all. */
  canSend: boolean;
  /** Where a submit on this lane would go. A discussion never targets the main line. */
  sendTarget: string;
};

export type DiscussionLanesSnapshot = {
  lanes: readonly DiscussionLane[];
  activeLaneId: string;
  previousLaneId: string | null;
  canGoBack: boolean;
  narrow: boolean;
};

/** The answer a submit on a lane resolves to before any network call is made. */
export type DiscussionLaneSendDecision = {
  laneId: string;
  target: string;
  allowed: boolean;
  reason: string | null;
};

export type DiscussionLanesConfig = {
  lanes: readonly DiscussionLaneInput[];
  initialLaneId?: string;
  /** Test/integration override; otherwise read from `matchMedia` at creation. */
  narrow?: boolean;
};

export type DiscussionLaneController = {
  getSnapshot: () => DiscussionLanesSnapshot;
  subscribe: (listener: () => void) => () => void;
  syncLanes: (lanes: readonly DiscussionLaneInput[]) => void;
  setNarrow: (narrow: boolean) => void;
  setActiveLane: (laneId: string) => void;
  goBack: () => void;
  setDraft: (laneId: string, draft: string) => void;
  setScroll: (laneId: string, scrollTop: number) => void;
  setSelection: (laneId: string, selection: DiscussionLaneSelection | null) => void;
  toggleExpanded: (laneId: string) => void;
  resolveSend: (laneId: string) => DiscussionLaneSendDecision;
};

type LaneRuntime = {
  draft: string;
  scrollTop: number;
  selection: DiscussionLaneSelection | null;
  expanded: boolean;
};

function emptyRuntime(): LaneRuntime {
  return { draft: '', scrollTop: 0, selection: null, expanded: false };
}

/** `kind !== 'main'` is the single read-only rule; the policy lives here, not in the view. */
function isReadOnly(kind: DiscussionLaneKind): boolean {
  return kind !== 'main';
}

function detectNarrowViewport(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia(NARROW_LANE_QUERY).matches;
}

function pushBrowserHistory(laneId: string): void {
  if (typeof window === 'undefined' || typeof window.history?.pushState !== 'function') {
    return;
  }
  try {
    // The address itself is not a route we own; the state is only a marker so a
    // hardware/browser back produces the `popstate` the lane stack listens for.
    window.history.pushState({ discussionLaneId: laneId }, '');
  } catch {
    // A sandboxed frame can refuse history writes; the in-memory stack still works.
  }
}

/**
 * Cheap identity of the lane descriptors. The controller only re-syncs when a
 * lane's id/kind/label/message shape actually changed, so a host that rebuilds
 * its `lanes` array each render cannot spin the controller.
 */
function laneSignature(lane: DiscussionLaneInput): string {
  const messages = lane.messages ?? [];
  const latest = messages.length > 0 ? messages[messages.length - 1] : null;
  return [
    lane.id,
    lane.kind,
    lane.title,
    lane.anchorLabel ?? '',
    messages.length,
    latest?.id ?? '',
    latest?.content.length ?? 0,
  ].join('\u0000');
}

function lanesSignature(lanes: readonly DiscussionLaneInput[]): string {
  return lanes.map(laneSignature).join('\u0001');
}

/**
 * Builds the state machine for one switcher. React-free by design: the hook
 * below is the only place that touches the browser.
 */
export function createDiscussionLaneController({
  lanes,
  initialLaneId,
  narrow,
}: DiscussionLanesConfig): DiscussionLaneController {
  const descriptors = new Map<string, DiscussionLaneInput>();
  const runtime = new Map<string, LaneRuntime>();
  const order: string[] = [];
  const history: string[] = [];
  const listeners = new Set<() => void>();

  let signature = '';
  let narrowViewport = narrow ?? detectNarrowViewport();
  let activeLaneId = initialLaneId ?? lanes[0]?.id ?? MAIN_LANE_ID;
  let snapshot: DiscussionLanesSnapshot;

  function replaceDescriptors(next: readonly DiscussionLaneInput[]): void {
    const seen = new Set<string>();
    order.length = 0;
    for (const lane of next) {
      if (seen.has(lane.id)) continue;
      seen.add(lane.id);
      order.push(lane.id);
      descriptors.set(lane.id, lane);
      if (!runtime.has(lane.id)) {
        runtime.set(lane.id, emptyRuntime());
      }
    }
    for (const id of [...descriptors.keys()]) {
      if (!seen.has(id)) {
        descriptors.delete(id);
        runtime.delete(id);
      }
    }
    signature = lanesSignature(next);
  }

  function buildSnapshot(): DiscussionLanesSnapshot {
    const view: DiscussionLane[] = [];
    for (const id of order) {
      const descriptor = descriptors.get(id);
      const state = runtime.get(id);
      if (!descriptor || !state) continue;
      const readOnly = isReadOnly(descriptor.kind);
      view.push({
        ...descriptor,
        messages: descriptor.messages ?? [],
        draft: state.draft,
        scrollTop: state.scrollTop,
        selection: state.selection,
        expanded: state.expanded,
        readOnly,
        canSend: !readOnly,
        sendTarget: id,
      });
    }
    const previousLaneId = history.length > 1 ? history[history.length - 2] ?? null : null;
    return {
      lanes: view,
      activeLaneId,
      previousLaneId,
      canGoBack: history.length > 1,
      narrow: narrowViewport,
    };
  }

  function commit(): void {
    snapshot = buildSnapshot();
    for (const listener of listeners) listener();
  }

  function syncLanes(next: readonly DiscussionLaneInput[]): void {
    if (lanesSignature(next) === signature) return;
    replaceDescriptors(next);
    const keptHistory = history.filter((id) => descriptors.has(id));
    if (keptHistory.length === 0) {
      activeLaneId = order[0] ?? activeLaneId;
      history.length = 0;
      history.push(activeLaneId);
    } else {
      activeLaneId = keptHistory[keptHistory.length - 1];
      history.length = 0;
      history.push(...keptHistory);
    }
    commit();
  }

  function setNarrow(next: boolean): void {
    if (next === narrowViewport) return;
    narrowViewport = next;
    commit();
  }

  function setActiveLane(laneId: string): void {
    if (laneId === activeLaneId || !descriptors.has(laneId)) return;
    activeLaneId = laneId;
    history.push(laneId);
    pushBrowserHistory(laneId);
    commit();
  }

  function goBack(): void {
    if (history.length <= 1) return;
    history.pop();
    activeLaneId = history[history.length - 1] ?? activeLaneId;
    commit();
  }

  function setDraft(laneId: string, draft: string): void {
    const state = runtime.get(laneId);
    if (!state || state.draft === draft) return;
    state.draft = draft;
    commit();
  }

  function setScroll(laneId: string, scrollTop: number): void {
    const state = runtime.get(laneId);
    if (!state || state.scrollTop === scrollTop) return;
    state.scrollTop = scrollTop;
    commit();
  }

  function setSelection(laneId: string, selection: DiscussionLaneSelection | null): void {
    const state = runtime.get(laneId);
    if (!state) return;
    state.selection = selection;
    commit();
  }

  function toggleExpanded(laneId: string): void {
    const state = runtime.get(laneId);
    if (!state) return;
    state.expanded = !state.expanded;
    commit();
  }

  function resolveSend(laneId: string): DiscussionLaneSendDecision {
    const descriptor = descriptors.get(laneId);
    if (!descriptor) {
      return { laneId, target: laneId, allowed: false, reason: 'unknown-lane' };
    }
    if (isReadOnly(descriptor.kind)) {
      // A discussion is a read-only branch. Its target is itself — never the main
      // line — and the submit is refused rather than silently re-homed.
      return { laneId, target: laneId, allowed: false, reason: 'read-only' };
    }
    return { laneId, target: laneId, allowed: true, reason: null };
  }

  replaceDescriptors(lanes);
  if (!descriptors.has(activeLaneId)) {
    activeLaneId = order[0] ?? MAIN_LANE_ID;
  }
  history.push(activeLaneId);
  snapshot = buildSnapshot();

  return {
    getSnapshot: () => snapshot,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    syncLanes,
    setNarrow,
    setActiveLane,
    goBack,
    setDraft,
    setScroll,
    setSelection,
    toggleExpanded,
    resolveSend,
  };
}

/** Subscribes a component to one controller's snapshot. */
export function useLaneSnapshot(controller: DiscussionLaneController): DiscussionLanesSnapshot {
  return useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);
}

/**
 * Creates (once) and binds a switcher controller: descriptor sync, the narrow
 * reading, and the hardware/browser back path all live here so the component is
 * a pure projection of the snapshot.
 */
export function useDiscussionLanes(config: DiscussionLanesConfig): {
  controller: DiscussionLaneController;
  snapshot: DiscussionLanesSnapshot;
} {
  // Built once per mount; the lazy initializer keeps construction out of the
  // render path's dependency on a mutable ref.
  const [controller] = useState(() => createDiscussionLaneController(config));

  const lanes = config.lanes;
  const narrowOverride = config.narrow;

  useEffect(() => {
    // `syncLanes` compares a descriptor signature and returns early when the
    // content did not change, so a host that rebuilds the array each render
    // cannot spin the controller.
    controller.syncLanes(lanes);
  }, [controller, lanes]);

  useEffect(() => {
    controller.setNarrow(narrowOverride ?? detectNarrowViewport());
  }, [controller, narrowOverride]);

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const onPopState = () => controller.goBack();
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [controller]);

  const snapshot = useLaneSnapshot(controller);
  return { controller, snapshot };
}
