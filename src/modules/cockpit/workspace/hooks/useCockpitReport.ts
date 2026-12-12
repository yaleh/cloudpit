import { useEffect, useMemo, useRef } from 'react';

import type { QuayFocusableObject } from '@/shared/types';
import type { CockpitProject, CockpitView } from '@/modules/cockpit/contract/cockpitView';
import { cockpitViewUri } from '@/modules/cockpit/contract/cockpitView';

export type CockpitReportInput = {
  view: CockpitView;
  boardFleetProjectId: string | null;
  focusables: QuayFocusableObject[];
  projects: CockpitProject[];
  fleetStatus: string;
  connected: boolean;
  /** The entry-direction decision, owned by `useCockpitView`; a report before it is premature. */
  seededRef: { current: boolean };
  reportVisible: (visible: {
    viewUri: string | null;
    focusables: QuayFocusableObject[];
    projects: Array<{
      projectId: string;
      fleetProjectId: string | null;
      name: string;
      projectPath: string;
    }>;
  }) => void;
  hubDescribesView: boolean;
};

/**
 * The display's report: exactly what this page is drawing, published to the hub so the input
 * pack is built from the screen the person is looking at.
 *
 * Serialized as the effect key so a re-render with identical content does not send a duplicate
 * frame. Nothing is reported until the roster is known and the entry direction is decided: an
 * early report would describe a fleet that has not loaded, and the hub would build packs from it.
 */
export function useCockpitReport({
  view,
  boardFleetProjectId,
  focusables,
  projects,
  fleetStatus,
  connected,
  seededRef,
  reportVisible,
  hubDescribesView,
}: CockpitReportInput): void {
  const visibleReport = useMemo(
    () => ({
      viewUri: cockpitViewUri(view, boardFleetProjectId),
      focusables,
      projects: projects.map((project) => ({
        projectId: project.projectId,
        fleetProjectId: project.fleetProjectId ?? null,
        name: project.name,
        projectPath: project.projectPath,
      })),
    }),
    [boardFleetProjectId, focusables, projects, view],
  );
  const visibleReportKey = JSON.stringify(visibleReport);
  // The latest report, kept in a ref so the send effect can key on the SERIALIZED value: a new
  // hub frame re-creates the object identities, and depending on them would report in a loop.
  const visibleReportRef = useRef(visibleReport);
  useEffect(() => {
    visibleReportRef.current = visibleReport;
  });
  useEffect(() => {
    // Nothing to report until the roster is known: an early report would describe a fleet that
    // has not loaded, and the hub would build packs from it.
    if (fleetStatus !== 'loaded' || !connected || !seededRef.current) return;
    if (!hubDescribesView) return;
    reportVisible(visibleReportRef.current);
  }, [fleetStatus, connected, hubDescribesView, reportVisible, visibleReportKey]);
}
