import { useMemo } from 'react';

import type { CockpitHubState, QuayFocusableObject } from '@/shared/types';
import { buildQuayInFlightContract, type QuayPanelView } from '@/modules/quay';
import {
  buildCockpitFleetContract,
  buildInitiativeContract,
  buildObservationWallContract,
} from '@/modules/cockpit/contract/cockpitView';
import type { CockpitProject, CockpitView } from '@/modules/cockpit/contract/cockpitView';
import type { InitiativeReadingConnection } from '@/modules/cockpit/hooks/useInitiatives';
import type { ObservationWallEntry, ObservationWallView } from '@/modules/cockpit/hooks/useObservationWall';
import type { FleetReading } from '@/modules/cockpit/workspace/hooks/useCockpitFleet';
import { fleetGridColumns } from '@/modules/cockpit/workspace/hooks/useCockpitViewport';

export type CockpitFocusInput = {
  view: CockpitView;
  wallView: ObservationWallView;
  wallEntries: ObservationWallEntry[];
  initiativeView: InitiativeReadingConnection['view'];
  fleet: FleetReading;
  orderedProjects: CockpitProject[];
  boardView: QuayPanelView;
  boardFleetProjectId: string | null;
  viewportWidth: number;
  hubState: CockpitHubState;
};

/**
 * The objects each view declares, and the one the hub currently names.
 *
 * Focus is the hub's: the page only looks the address up in the set it is drawing. An address
 * the current view does not declare renders as "no focus" (never as a local fallback). The
 * grid column count MIRRORS `CockpitStage`'s classes so the hub's arrow snapping reads the
 * grid the display actually drew.
 */
export function useCockpitFocus({
  view,
  wallView,
  wallEntries,
  initiativeView,
  fleet,
  orderedProjects,
  boardView,
  boardFleetProjectId,
  viewportWidth,
  hubState,
}: CockpitFocusInput) {
  // The wall's declared objects: one per entry, with the same grid cells the tiles are drawn in.
  const wallFocusables = useMemo(
    () =>
      wallView.status === 'loaded'
        ? buildObservationWallContract(wallView.wall.entries, fleetGridColumns(viewportWidth)).focusables
        : [],
    [wallView, viewportWidth],
  );

  const fleetFocusables = useMemo(
    () =>
      fleet.status === 'loaded'
        ? buildCockpitFleetContract(orderedProjects, fleetGridColumns(viewportWidth)).focusables
        : [],
    [fleet, orderedProjects, viewportWidth],
  );

  const boardFocusables = useMemo<QuayFocusableObject[]>(() => {
    if (view.type !== 'board' || boardView.status !== 'loaded') {
      return [];
    }
    return buildQuayInFlightContract(boardFleetProjectId, boardView.snapshot.inFlight)?.focusables ?? [];
  }, [view, boardView, boardFleetProjectId]);

  // The initiative view's declared objects: one per active initiative, addressed by the
  // fleet's reserved URI. A closed initiative is drawn as history and declares no object.
  const initiativeFocusables = useMemo<QuayFocusableObject[]>(
    () =>
      initiativeView.status === 'loaded'
        ? buildInitiativeContract(initiativeView.reading.initiatives).focusables
        : [],
    [initiativeView],
  );

  const focusables =
    view.type === 'wall'
      ? wallFocusables
      : view.type === 'fleet'
        ? fleetFocusables
        : view.type === 'initiatives'
          ? initiativeFocusables
          : boardFocusables;
  // Focus is the hub's: the page only looks the address up in the set it is drawing. An address
  // the current view does not declare renders as "no focus" (never as a local fallback).
  const focusObject = useMemo(
    () =>
      hubState.focusUri === null
        ? null
        : focusables.find((object) => object.uri === hubState.focusUri) ?? null,
    [focusables, hubState.focusUri],
  );

  const focusedProjectName =
    focusObject === null
      ? null
      : orderedProjects.find((project) => {
          const segment = project.fleetProjectId ?? null;
          return segment !== null &&
            focusObject.uri.toLowerCase().startsWith(`quay://${segment.toLowerCase()}/`);
        })?.name ?? null;
  // The fleet tile a person sees ringed for attention. The ring is a NEEDS-YOU marker, not the
  // keyboard focus ring, so the footer names it separately; otherwise a fleet whose display has
  // not (yet) reported a focusable set reads 「Focus: none」 while a tile is visibly ringed.
  const attentionProject =
    view.type === 'fleet'
      ? (orderedProjects.find((project) => project.tasks.needsHuman > 0) ?? null)
      : null;
  // The status bar names what the person calls the object, never its storage address. On the
  // wall that is the tile's title; on a board it is the task id, or the ordinal when the object
  // is not a task. The raw `quay://` / `cloudcli://` handle lives behind `?debug=1` only.
  const focusedHumanLabel =
    focusObject === null
      ? null
      : view.type === 'wall'
        ? (wallEntries.find((entry) => entry.object.uri === focusObject.uri)?.object.title ??
          focusObject.label)
        : view.type === 'initiatives'
          ? (initiativeView.status === 'loaded'
              ? initiativeView.reading.initiatives.find(
                  (candidate) => candidate.uri === focusObject.uri,
                )?.slug ?? focusObject.label
              : focusObject.label)
          : (() => {
            const parsed = focusObject.uri.startsWith('quay://') ? focusObject.uri.split('/') : [];
            // quay://<project>/task/<id> — the id is the readable part.
            return parsed.length >= 5 && parsed[3] === 'task' ? parsed[4]! : focusObject.label;
          })();

  return {
    wallFocusables,
    fleetFocusables,
    boardFocusables,
    initiativeFocusables,
    focusables,
    focusObject,
    focusedProjectName,
    attentionProject,
    focusedHumanLabel,
  };
}
