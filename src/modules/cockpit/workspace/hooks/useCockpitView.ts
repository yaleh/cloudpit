import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { MouseEvent } from 'react';
import type { Location, NavigateFunction } from 'react-router-dom';

import { useDeviceSettings } from '@/shared/hooks/useDeviceSettings';
import type { CockpitHubState, CockpitHubView } from '@/shared/types';
import type { CockpitHubConnection } from '@/modules/cockpit/hooks/useCockpitHub';
import type { CockpitProject, CockpitView } from '@/modules/cockpit/contract/cockpitView';
import {
  cockpitViewPath,
  parseCockpitView,
  resolveCockpitProject,
} from '@/modules/cockpit/contract/cockpitView';
import { useQuayStatus } from '@/modules/quay';
import { useInitiativeReading } from '@/modules/cockpit/hooks/useInitiatives';
import type { FleetReading } from '@/modules/cockpit/workspace/hooks/useCockpitFleet';

/**
 * The hub's view → the page's view. The hub speaks in `quay://` project segments (fleet
 * registry ids); the page fetches and links by Cloudpit project id. An unregistered segment
 * has no board to show, so it stays on the fleet rather than inventing a URL.
 */
function cockpitViewForHubView(
  projects: readonly CockpitProject[],
  hubView: CockpitHubView,
): CockpitView {
  if (hubView.type === 'fleet') return { type: 'wall' };
  // The hub's segment is a fleet registry id; the spoken project name is still accepted as an
  // alias because the intent parser may hand one through.
  const project =
    resolveCockpitProject(projects, hubView.project) ??
    projects.find((candidate) => candidate.name.toLowerCase() === hubView.project.toLowerCase()) ??
    null;
  // The URL carries the FLEET registry id (the project segment every `quay://` address uses),
  // never the Cloudpit project id — a stored UUID link is rewritten by the page's own effect.
  return project === null
    ? { type: 'wall' }
    : { type: 'board', project: project.fleetProjectId ?? project.projectId };
}

/**
 * Keeps `?debug=1` across a view navigation. The debug switch is a reading preference, not part
 * of the view; dropping it whenever the view changes would turn itself off the first time the
 * person navigated.
 */
function withDebugQuery(path: string, search: string): string {
  const params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
  if (params.get('debug') !== '1') return path;
  return `${path}${path.includes('?') ? '&' : '?'}debug=1`;
}

/** The fleet registry segment a page view addresses, or null (wall / fleet / unregistered). */
export function fleetSegmentForView(
  projects: readonly CockpitProject[],
  view: CockpitView,
): string | null {
  if (view.type !== 'board') return null;
  return resolveCockpitProject(projects, view.project)?.fleetProjectId ?? null;
}

/**
 * True when the URL spells a view explicitly (`?view=fleet`, `?view=board&project=…`).
 *
 * THIS IS THE DIFFERENCE BETWEEN A NAVIGATION AND A LANDING. A bare `/cockpit` is where the
 * person happens to arrive; a `view` parameter was put there by someone — a sidebar mode switch,
 * a project row's 「在驾驶舱中查看」, a pasted link — and states what they asked to see. The hub's
 * held view must not override the latter (that is the stale-hub bug this page used to have),
 * while it still owns the former (the cross-device "another display drove it" semantics).
 */
function hasExplicitCockpitView(search: string): boolean {
  const params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
  const value = params.get('view');
  return value !== null && value.trim() !== '';
}

export type CockpitViewInput = {
  hub: CockpitHubConnection;
  hubState: CockpitHubState;
  fleet: FleetReading;
  projects: CockpitProject[];
  navigate: NavigateFunction;
  location: Location;
};

/**
 * The URL is the view, and the hub is mirrored into it.
 *
 * WHY THE PAGE OWNS NO TRANSITIONS. The desktop browser is a display: a global hotkey, or any
 * key pressed while its window is in the background, never reaches the page. The input comes
 * from a device that is always in hand, so the two roles talk through one shared state — the
 * hub — and this hook only (a) renders the state it was last broadcast, (b) turns a key press
 * or a submitted phrase into an EVENT, and (c) reports what it is showing so the hub's input
 * pack describes the display rather than the device that happened to speak.
 *
 * THE ORDER IS THE WHOLE POINT. A URL that spells a view explicitly is a deliberate
 * navigation and WINS over whatever the hub held from another display; only a bare `/cockpit`
 * adopts the hub's held view.
 */
export function useCockpitView({
  hub,
  hubState,
  fleet,
  projects,
  navigate,
  location,
}: CockpitViewInput) {
  // `?debug=1` is the only place machine handles are drawn: URIs, first-frame timings and
  // device ids are diagnostics, not something a person reads on a status bar.
  const debug = useMemo(() => {
    const params = new URLSearchParams(location.search.startsWith('?') ? location.search.slice(1) : location.search);
    return params.get('debug') === '1';
  }, [location.search]);

  // A deep link (`?view=board&project=…`) is restored into the hub ONCE, after the fleet reads,
  // because the fleet registry id that addresses the hub is only known then.
  const seededRef = useRef(false);
  // Whether the page was opened on an explicit view. Captured at mount: the URL changes as the
  // page mirrors the hub later, and the entry decision must keep reading the ORIGINAL address.
  const initialViewExplicitRef = useRef(hasExplicitCockpitView(location.search));
  // Who wins the view on entry: `pending` until the roster can translate a deep link, then
  // `url` (a deliberate navigation was opened) or `hub` (a bare `/cockpit` adopts what the hub
  // holds). A reconnection moves it back to `hub` — see the reconnect effect below.
  const viewDirectionRef = useRef<'pending' | 'url' | 'hub'>('pending');
  // The hub revision at the moment the entry URL chose its view. A frame the hub broadcast
  // BEFORE that moment describes where the hub was, not where this page asked to go; it must
  // not rewrite the URL. Frames after it are the hub acknowledging the entry (or another
  // display genuinely driving the cockpit) and are mirrored normally.
  const urlDirectionRevRef = useRef(0);
  // Wakes the mirror effect for decisions that are not a hub revision: the entry direction
  // being settled, and a reconnection adopting the hub again.
  const [viewReconcileNonce, setViewReconcileNonce] = useState(0);
  // Connection edge tracking: the FIRST connect is not a reconnection (a deep link must
  // survive the socket coming up after mount); only a later false→true adopts the hub.
  const connectedRef = useRef(hub.connected);
  const everConnectedRef = useRef(hub.connected);
  // Set on a reconnection so the mirror effect follows the hub even when its view key is
  // unchanged (the transport, not the view, is what changed).
  const forceHubMirrorRef = useRef(false);
  // The last hub view the mirror effect acted on, so a repeat frame adds no history entry.
  const lastHubViewRef = useRef<string>('fleet');

  const urlView = useMemo(() => parseCockpitView(location.search), [location.search]);
  /**
   * THE URL IS THE VIEW.
   *
   * A view change is a browser navigation, so the back button returns to the previous view —
   * one of the walkthrough items folded into this task. The hub still owns board intents (its
   * `setView` / `zoom` / `back` events are mirrored INTO the URL by the effect below), but the
   * page renders the URL rather than keeping a second copy of the hub's view.
   */
  const view: CockpitView = urlView;

  /**
   * THE PHONE'S CARDS SHELL. Below the mobile breakpoint, `view=cards` is a page of its own: the
   * header, the count, the filter chips, the cards and the input. The deploy strip, the project
   * strip and the Focus row are the WALL/FLEET/BOARD navigation chrome; on a phone they consumed
   * the first screen and pushed the filters below the fold. They stay exactly where they were on
   * every other view and on a wide screen. `trackPWA: false` — only the width decides this tier.
   */
  const { isMobile } = useDeviceSettings({ trackPWA: false });
  const phoneCards = isMobile && view.type === 'cards';

  // The initiative view's reading (GET /api/quay/initiatives). It is fetched only while that
  // view is showing; its four states are drawn by the view so a fleet that cannot answer is
  // never misread as "no initiatives".
  const initiative = useInitiativeReading(view.type === 'initiatives');

  // `?attention=1` is the badge's way into the fleet: the projects waiting for a person come
  // first. The view stays `fleet`, so the URL still describes WHERE the person is; the flag only
  // says how the tiles are ordered. `sort` is stable, so equal readings keep the fleet's order.
  const attentionFirst =
    view.type === 'fleet' &&
    new URLSearchParams(
      location.search.startsWith('?') ? location.search.slice(1) : location.search,
    ).get('attention') === '1';
  // ONE ordering feeds both the tile render and the focus contract: sorting only inside the view
  // would leave the arrows snapping over the pre-sort grid.
  const orderedProjects = useMemo(
    () =>
      attentionFirst
        ? [...projects].sort(
            (left, right) => Number(right.tasks.needsHuman > 0) - Number(left.tasks.needsHuman > 0),
          )
        : projects,
    [attentionFirst, projects],
  );

  // The view's project segment may be either handle: the cockpit's own URL writes the
  // Cloudpit id, while the sidebar's entry links speak the fleet registry id. Resolve it once
  // so the snapshot request, the board contract and the hub all use the Cloudpit id.
  const viewProject = useMemo(
    () => (view.type === 'board' ? resolveCockpitProject(projects, view.project) : null),
    [projects, view],
  );
  // The snapshot route is keyed by the Cloudpit project id. While the roster is still loading
  // a deep-linked fleet id cannot be translated yet; wait instead of requesting a 404 under the
  // wrong id (a later roster failure falls back to the raw segment, so the stage still tries).
  const boardProjectId =
    view.type === 'board'
      ? viewProject?.projectId ?? (fleet.status === 'loading' ? null : view.project)
      : null;
  // The board reads through the Quay module's own hook — the same snapshot request, cache
  // bypass and window handling the Quay tab uses. `isActive` keeps it idle on the fleet view.
  const { view: boardView, refresh: refreshBoard } = useQuayStatus(
    boardProjectId,
    true,
    boardProjectId !== null,
  );

  // The board's project segment: the fleet registry id, never the Cloudpit project id.
  const boardFleetProjectId: string | null = view.type === 'board'
    ? viewProject?.fleetProjectId
      ?? (boardView.status === 'loaded' ? boardView.snapshot.fleetProjectId ?? null : null)
    : null;

  // Decide who owns the view on entry, once the fleet roster can translate a deep link.
  //
  // THE ORDER IS THE WHOLE POINT. A URL that spells a view explicitly is a deliberate
  // navigation and WINS over whatever the hub held from another display: the page keeps the URL
  // it was asked to show and tells the hub (`setView`), so the other displays follow. Only a
  // bare `/cockpit` adopts the hub's held view — that is where "another display drove it" still
  // means something. Before this decision the mirror effect stays out of the way, so a stale
  // `?view=board&project=A` frame cannot erase a `?view=board&project=B` link.
  useEffect(() => {
    // While the roster is still loading, a fleet id in the URL has no translation yet — and a
    // gateway error must not leave the direction permanently undecided, so only `loading` waits.
    if (seededRef.current || fleet.status === 'loading') return;
    seededRef.current = true;
    urlDirectionRevRef.current = hubState.rev;
    setViewReconcileNonce((nonce) => nonce + 1);
    if (!initialViewExplicitRef.current) {
      viewDirectionRef.current = 'hub';
      return;
    }
    viewDirectionRef.current = 'url';
    // The hub has no wall stage — the wall and 「全部项目」 are both its `fleet`. Saying so
    // explicitly is also what moves a board held by another display back to the fleet.
    if (urlView.type !== 'board') {
      hub.dispatch({ type: 'setView', view: { type: 'fleet' } });
      return;
    }
    const segment = fleetSegmentForView(projects, urlView);
    // An unregistered project has no hub address; the URL still wins, but there is nothing to
    // tell the hub (the page's own board is the only place it exists).
    if (segment !== null) {
      hub.dispatch({ type: 'setView', view: { type: 'board', project: segment } });
    }
  }, [fleet.status, hub, hubState.rev, projects, urlView]);

  // A reconnection is not a navigation: the display comes back and follows the hub again, even
  // when the URL still spells the view it was opened with. The FIRST connection is exempt —
  // the socket coming up after mount must not undo a deep link.
  useEffect(() => {
    const wasConnected = connectedRef.current;
    const hadConnectedBefore = everConnectedRef.current;
    connectedRef.current = hub.connected;
    if (hub.connected) everConnectedRef.current = true;
    if (wasConnected || !hub.connected || !hadConnectedBefore || !seededRef.current) return;
    viewDirectionRef.current = 'hub';
    forceHubMirrorRef.current = true;
    setViewReconcileNonce((nonce) => nonce + 1);
  }, [hub.connected]);

  // A hub-originated view becomes a browser navigation (PUSH), so 「后退」 returns to the view
  // the person came from. Wall/「全部项目」 are page-local views: the hub never needs to name them,
  // and turning every key press into a history entry would be noise.
  //
  // NOTHING HERE RUNS BEFORE THE ENTRY DIRECTION IS DECIDED (`pending`): until the roster has
  // translated a deep link, the only frames in hand describe where the HUB was, and mirroring
  // them is exactly how a `?view=board&project=B` link used to land on A and stay there.
  useEffect(() => {
    if (hubState.rev === 0) return;
    if (viewDirectionRef.current === 'pending') return;
    const key =
      hubState.view.type === 'board' ? `board:${hubState.view.project.toLowerCase()}` : 'fleet';
    const forced = forceHubMirrorRef.current;
    forceHubMirrorRef.current = false;
    // The URL was a deliberate navigation on entry. Only frames the hub broadcast AFTER that
    // decision can speak for it: the hub agreeing with the URL is our `setView` acknowledged
    // (ordinary mirroring resumes), and anything else is a later push from another display.
    if (viewDirectionRef.current === 'url' && !forced) {
      if (hubState.rev <= urlDirectionRevRef.current) return;
      const hubMatchesUrl =
        hubState.view.type === 'fleet'
          ? urlView.type !== 'board'
          : urlView.type === 'board' &&
            (fleetSegmentForView(projects, urlView) ?? urlView.project).toLowerCase() ===
              hubState.view.project.toLowerCase();
      viewDirectionRef.current = 'hub';
      lastHubViewRef.current = key;
      if (hubMatchesUrl) return;
    } else if (!forced && lastHubViewRef.current === key) {
      return;
    }
    lastHubViewRef.current = key;
    if (hubState.view.type === 'board') {
      const target = cockpitViewForHubView(projects, hubState.view);
      const segment = target.type === 'board' ? target.project : hubState.view.project;
      // The URL already describes this board (possibly with `?debug=1`): not a navigation.
      if (urlView.type === 'board' && urlView.project.toLowerCase() === segment.toLowerCase()) {
        return;
      }
      navigate(withDebugQuery(cockpitViewPath({ type: 'board', project: segment }), location.search));
      return;
    }
    // The hub went back to its fleet stage: follow it from a board to the wall.
    if (urlView.type === 'board') {
      navigate(withDebugQuery(cockpitViewPath({ type: 'wall' }), location.search));
    }
  }, [
    hubState.rev,
    hubState.view,
    location.search,
    navigate,
    projects,
    urlView,
    viewReconcileNonce,
  ]);

  // A URL stored by an older cockpit carries the Cloudpit project id. Once the roster can
  // translate it, rewrite it to the fleet registry id with REPLACE — the same view, spelled in
  // the address space the rest of the app uses, so no history entry is added for the rename.
  useEffect(() => {
    if (urlView.type !== 'board' || fleet.status !== 'loaded') return;
    const project = resolveCockpitProject(projects, urlView.project);
    const fleetId = project?.fleetProjectId ?? null;
    if (fleetId === null || fleetId === urlView.project) return;
    navigate(withDebugQuery(cockpitViewPath({ type: 'board', project: fleetId }), location.search), {
      replace: true,
    });
  }, [fleet.status, location.search, navigate, projects, urlView]);

  /**
   * A page-local view switch (wall ⇄ 「全部项目」). A PUSH, so the browser's back returns to the
   * previous view; a repeat of the view already drawn is not a navigation and adds no entry.
   */
  const switchView = useCallback(
    (next: CockpitView) => {
      const alreadyThere =
        next.type === view.type &&
        (next.type !== 'board' || (view.type === 'board' && next.project === view.project));
      if (alreadyThere) return;
      navigate(withDebugQuery(cockpitViewPath(next), location.search));
    },
    [location.search, navigate, view],
  );

  /**
   * The attention badge's destination: the fleet view with the waiting projects on top. The
   * segment's own href stays the ordinary cockpit path, so a modified click (new tab) and the
   * browser's context menu still get a usable link; only a plain click takes this ordering.
   */
  const openAttentionFleet = useCallback(
    (event: MouseEvent<HTMLAnchorElement>) => {
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      navigate(withDebugQuery(`${cockpitViewPath({ type: 'fleet' })}&attention=1`, location.search));
    },
    [location.search, navigate],
  );

  return {
    debug,
    urlView,
    view,
    phoneCards,
    initiative,
    attentionFirst,
    orderedProjects,
    viewProject,
    boardProjectId,
    boardView,
    refreshBoard,
    boardFleetProjectId,
    seededRef,
    switchView,
    openAttentionFleet,
  };
}
