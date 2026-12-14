import { useTranslation } from 'react-i18next';

import type { CockpitPendingSendTarget, QuayObjectUri } from '@/shared/types';
import CockpitStage from '@/modules/cockpit/workspace/CockpitStage';
import type { CockpitFleetStatus } from '@/modules/cockpit/workspace/CockpitStage';
import CockpitHeader, { COCKPIT_HEADER_CONTROL_SIZE_CLASS } from '@/modules/cockpit/workspace/CockpitHeader';
import CockpitProjectStrip from '@/modules/cockpit/workspace/CockpitProjectStrip';
import CockpitInitiativesStage from '@/modules/cockpit/workspace/CockpitInitiativesStage';
import CockpitFooter from '@/modules/cockpit/workspace/CockpitFooter';
import DeployReadiness from '@/modules/cockpit/workspace/DeployReadiness';
import { cockpitViewUri } from '@/modules/cockpit/contract/cockpitView';
import { observationPinnedUris } from '@/modules/cockpit/hooks/useObservationWall';
import { requestInitiativeCounterVoice } from '@/modules/cockpit/hooks/useInitiatives';
import { useCockpitPage } from '@/modules/cockpit/workspace/hooks/useCockpitPage';

/**
 * The cockpit's top-level page (`/cockpit`): a stage over the quay fleet whose focus, view and
 * confirmation card are owned by the SERVER-SIDE cockpit hub.
 *
 * THIS COMPONENT IS COMPOSITION. Every piece of state, every effect and every write lives in
 * `useCockpitPage` (and the focused hooks it composes); the page only arranges the surfaces.
 * That is what keeps the page itself a readable description of the screen rather than the
 * 1,900-line controller it used to be.
 *
 * Nothing here mutates quay. The only write the page performs is the user's explicit 「钉选」
 * action; a confirmed message is sent by the hub through the same session-send service the
 * chat composer uses.
 */
export default function CockpitPage() {
  const { t } = useTranslation();
  const page = useCockpitPage();
  const {
    view,
    fleet,
    phoneCards,
    focusObject,
    focusables,
    orderedProjects,
    boardProjectId,
    boardView,
    boardFleetProjectId,
    wallView,
    wallPreviewEntry,
    wallPinPendingUri,
    wallArchitectureSessionId,
    now,
    hub,
    hubState,
    echo,
    timings,
  } = page;

  const fleetStatus: CockpitFleetStatus = fleet.status;
  const fleetError = fleet.status === 'error' ? fleet.message : null;
  const lastTiming = timings.length > 0 ? timings[timings.length - 1] : null;
  const viewUri = cockpitViewUri(view, boardFleetProjectId);
  const pendingSend = hubState.pendingSend;
  const pendingTarget: CockpitPendingSendTarget | null = pendingSend?.target ?? null;
  // What the card calls the destination: the conversation's TITLE. A session id is a storage
  // handle, not a name — the preview used to print the full UUID, which told the person
  // nothing about where the message would go. Without a title, the honest label is
  // 「unnamed conversation」 plus a short id, never the whole identifier.
  const pendingSessionTitle = pendingTarget?.sessionTitle?.trim() ?? '';
  const pendingSessionLabel =
    pendingTarget === null
      ? ''
      : pendingSessionTitle !== ''
        ? pendingSessionTitle
        : t('cockpit.unnamedSession', { id: pendingTarget.sessionId.slice(0, 8) });

  return (
    <div
      className="flex h-screen flex-col bg-background text-foreground"
      data-testid="cockpit-page"
      data-cockpit-view={view.type}
      data-cockpit-timings={JSON.stringify(timings)}
      data-cockpit-hub-rev={hubState.rev}
      data-cockpit-hub-view={JSON.stringify(hubState.view)}
      // The transport reading, beside the state it delivers: a display that has lost the hub is
      // a diagnosable state for the scenario runner, not something to infer from a frozen rev.
      data-cockpit-hub-connected={hub.connected ? 'true' : 'false'}
      data-cockpit-focus-uri={focusObject?.uri ?? undefined}
      data-cockpit-debug={page.debug ? 'true' : undefined}
    >
      <CockpitHeader
        t={t}
        view={view}
        viewProject={page.viewProject}
        wallView={wallView}
        openAttentionFleet={page.openAttentionFleet}
      />

      {/* The deployment reading is chrome, not a view: it stays put across the wall, the fleet,
          the initiatives and every project stage, the same way the header does. The compact form
          was retired with the chat page's strip — the notices module's slot owns the interrupts,
          and this status panel stays permanent and unaffected by dismissals. On the phone's
          cards page it is navigation chrome the cards page does not use, so it is not drawn. */}
      {!phoneCards && (
        <div className="border-b border-border/40 px-4 py-2">
          <DeployReadiness queue={page.queueReading} />
        </div>
      )}

      <div className="flex min-h-0 flex-1 flex-col md:flex-row">
        {/*
          On a phone the strip becomes a horizontal row above the stage: the same two view
          switches and the same project list, without a fixed 12rem column that would push the
          single-column wall into horizontal overflow. On the phone's cards page the strip is
          not drawn at all: the card list's own project drawer is the project control there.
        */}
        {!phoneCards && (
          <CockpitProjectStrip
            t={t}
            fleet={fleet}
            projects={page.projects}
            view={view}
            sentProjectId={page.sentProjectId}
            projectBlock={page.projectBlock}
            switchView={page.switchView}
            openProject={page.openProject}
            loadFleet={page.loadFleet}
          />
        )}

        {view.type === 'initiatives' ? (
          <CockpitInitiativesStage
            t={t}
            initiative={page.initiative}
            focusUri={focusObject?.uri ?? null}
            pinnedUris={observationPinnedUris()}
            pinPendingUri={page.initiativePinPendingUri}
            now={now}
            onFocus={(uri) => hub.dispatch({ type: 'focus', uri: uri as QuayObjectUri })}
            onPin={(uri) => void page.toggleInitiativePin(uri)}
            decide={page.decidePort}
            counterVoice={requestInitiativeCounterVoice}
          />
        ) : (
          <CockpitStage
            view={view}
            projects={orderedProjects}
            fleetStatus={fleetStatus}
            fleetError={fleetError}
            fleetAvailable={page.fleetAvailable}
            fleetReason={page.fleetReason}
            focusables={focusables}
            focusUri={focusObject?.uri ?? null}
            onFocusObject={(uri) => hub.dispatch({ type: 'focus', uri: uri as QuayObjectUri })}
            boardProjectId={boardProjectId}
            boardFleetProjectId={boardFleetProjectId}
            boardView={boardView}
            onRefreshBoard={page.refreshBoard}
            wallView={wallView}
            wallFocusUri={focusObject?.uri ?? null}
            wallNow={now}
            wallPreview={wallPreviewEntry}
            wallPinPendingUri={wallPinPendingUri}
            wallArchitectureReason={
              wallPreviewEntry !== null &&
              wallPreviewEntry.object.kind === 'architecture' &&
              wallArchitectureSessionId === null
                ? t('cockpit.observationArchitectureUnavailable')
                : null
            }
            onWallFocus={(uri) => hub.dispatch({ type: 'focus', uri: uri as QuayObjectUri })}
            onWallOpen={page.openWallEntry}
            onWallLater={page.closeWallPreview}
            onWallTogglePin={(uri) => void page.toggleWallPin(uri)}
            onWallOpenSession={page.openWallSession}
            onWallOpenArchitecture={page.openWallArchitecture}
            onReloadWall={() => void page.observation.reload()}
          />
        )}
      </div>

      <CockpitFooter
        t={t}
        view={view}
        phoneCards={phoneCards}
        focusObject={focusObject}
        focusedHumanLabel={page.focusedHumanLabel}
        focusedProjectName={page.focusedProjectName}
        attentionProject={page.attentionProject}
        fleet={fleet}
        viewUri={viewUri}
        debug={page.debug}
        lastTiming={lastTiming}
        hubState={hubState}
        echo={echo}
        pendingSend={pendingSend}
        pendingTarget={pendingTarget}
        pendingSessionLabel={pendingSessionLabel}
        voiceNotice={page.voiceNotice}
        pinNotice={page.pinNotice}
        intentText={page.intentText}
        setIntentText={page.setIntentText}
        handleSubmit={page.handleSubmit}
        confirmSend={page.confirmSend}
        cancelSend={page.cancelSend}
        pinTarget={page.pinTarget}
        pushToTalk={page.pushToTalk}
        intentInputRef={page.intentInputRef}
      />
    </div>
  );
}

export { COCKPIT_HEADER_CONTROL_SIZE_CLASS };
