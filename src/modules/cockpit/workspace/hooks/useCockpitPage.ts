import { useCallback, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate } from 'react-router-dom';

import type { CockpitProject } from '@/modules/cockpit/contract/cockpitView';
import { useCockpitHub } from '@/modules/cockpit/hooks/useCockpitHub';
import { useCockpitFleet } from '@/modules/cockpit/workspace/hooks/useCockpitFleet';
import { fleetSegmentForView, useCockpitView } from '@/modules/cockpit/workspace/hooks/useCockpitView';
import { useViewportWidth } from '@/modules/cockpit/workspace/hooks/useCockpitViewport';
import { useCockpitTimings } from '@/modules/cockpit/workspace/hooks/useCockpitTimings';
import { useCockpitReport } from '@/modules/cockpit/workspace/hooks/useCockpitReport';
import { useCockpitFocus } from '@/modules/cockpit/workspace/hooks/useCockpitFocus';
import { useCockpitWall } from '@/modules/cockpit/workspace/hooks/useCockpitWall';
import { useCockpitEcho } from '@/modules/cockpit/workspace/hooks/useCockpitEcho';
import { useCockpitDictation } from '@/modules/cockpit/workspace/hooks/useCockpitDictation';
import { useCockpitKeyboard } from '@/modules/cockpit/workspace/hooks/useCockpitKeyboard';

/**
 * The cockpit page's data/executor wiring, composed from focused hooks.
 *
 * `CockpitPage` is composition: it calls this once and renders the surface components. Every
 * piece of state, every effect and every write lives here or in the hook it composes — the page
 * itself owns no transitions.
 */
export function useCockpitPage() {
  const { t } = useTranslation();
  const location = useLocation();
  const navigate = useNavigate();
  const hub = useCockpitHub();
  const hubState = hub.state;

  const viewportWidth = useViewportWidth();
  const fleetCtl = useCockpitFleet(t);
  const viewCtl = useCockpitView({
    hub,
    hubState,
    fleet: fleetCtl.fleet,
    projects: fleetCtl.projects,
    navigate,
    location,
  });
  const timingsCtl = useCockpitTimings({
    view: viewCtl.view,
    pendingSend: hubState.pendingSend,
    location,
  });
  const echoCtl = useCockpitEcho({
    t,
    pendingSend: hubState.pendingSend,
    rev: hubState.rev,
    view: viewCtl.view,
    focusUri: hubState.focusUri,
  });

  const { setEcho } = echoCtl;
  const wallCtl = useCockpitWall({
    t,
    initiative: viewCtl.initiative,
    navigate,
    setEcho,
  });
  const focusCtl = useCockpitFocus({
    view: viewCtl.view,
    wallView: wallCtl.wallView,
    wallEntries: wallCtl.wallEntries,
    initiativeView: viewCtl.initiative.view,
    fleet: fleetCtl.fleet,
    orderedProjects: viewCtl.orderedProjects,
    boardView: viewCtl.boardView,
    boardFleetProjectId: viewCtl.boardFleetProjectId,
    viewportWidth,
    hubState,
  });

  const { projectBlock } = fleetCtl;
  const { recordPendingTiming } = timingsCtl;

  /**
   * The hub's view, from a pointer on a project in the strip.
   *
   * A project the fleet cannot address — or whose driver did not answer — is refused OUT LOUD.
   * The strip draws it as disabled, and a pointer still lands an echo naming the reason and the
   * next step: silently returning made a deliberate disable indistinguishable from a broken
   * click, which is exactly the ambiguity this task removes.
   */
  const openProject = useCallback(
    (project: CockpitProject) => {
      const blocked = projectBlock(project);
      if (blocked !== null) {
        setEcho({
          kind: 'refused',
          text: t('cockpit.projectOpenRefused', { name: project.name }),
          reason: blocked.reason,
          next: blocked.next,
        });
        return;
      }
      const segment = project.fleetProjectId ?? null;
      // Unreachable for an unblocked project; keeping the guard makes the type honest.
      if (segment === null) return;
      recordPendingTiming('pointer', project.name);
      hub.dispatch({ type: 'setView', view: { type: 'board', project: segment } });
    },
    [hub, projectBlock, recordPendingTiming, setEcho, t],
  );

  const dictationCtl = useCockpitDictation({
    t,
    hub,
    pendingSend: hubState.pendingSend,
    projects: fleetCtl.projects,
    focusables: focusCtl.focusables,
    fleetPort: fleetCtl.fleetPort,
    setEcho,
    setPinNotice: echoCtl.setPinNotice,
    setVoiceNotice: echoCtl.setVoiceNotice,
    setSentProjectId: echoCtl.setSentProjectId,
    armEcho: echoCtl.armEcho,
    recordPendingTiming,
  });

  useCockpitKeyboard({
    t,
    hub,
    pendingSend: hubState.pendingSend,
    view: viewCtl.view,
    focusables: focusCtl.focusables,
    focusObject: focusCtl.focusObject,
    wallPreviewUri: wallCtl.wallPreviewUri,
    intentInputRef: dictationCtl.intentInputRef,
    openWallEntry: wallCtl.openWallEntry,
    closeWallPreview: wallCtl.closeWallPreview,
    confirmSend: dictationCtl.confirmSend,
    cancelSend: dictationCtl.cancelSend,
    recordPendingTiming,
    setEcho,
  });

  // True when the hub's view is one this page can describe. The wall and 「全部项目」 are both
  // the hub's `fleet` stage (the wall adds objects the fleet grid does not address); a board is
  // described only when the fleet registry can mint its address. A deep link to an unregistered
  // project therefore keeps its board and does NOT report a stage the hub cannot describe.
  const hubDescribesView = useMemo(() => {
    if (viewCtl.view.type !== 'board') return hubState.view.type === 'fleet';
    const segment = fleetSegmentForView(fleetCtl.projects, viewCtl.view);
    return (
      segment !== null &&
      hubState.view.type === 'board' &&
      hubState.view.project.toLowerCase() === segment.toLowerCase()
    );
  }, [fleetCtl.projects, hubState.view, viewCtl.view]);

  useCockpitReport({
    view: viewCtl.view,
    boardFleetProjectId: viewCtl.boardFleetProjectId,
    focusables: focusCtl.focusables,
    projects: fleetCtl.projects,
    fleetStatus: fleetCtl.fleet.status,
    connected: hub.connected,
    seededRef: viewCtl.seededRef,
    reportVisible: hub.reportVisible,
    hubDescribesView,
  });

  return {
    ...fleetCtl,
    ...viewCtl,
    ...wallCtl,
    ...focusCtl,
    ...echoCtl,
    ...dictationCtl,
    timings: timingsCtl.timings,
    openProject,
    hub,
    hubState,
  };
}

export type CockpitPageState = ReturnType<typeof useCockpitPage>;
