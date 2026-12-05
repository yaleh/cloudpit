import type { RefObject } from 'react';
import type { TFunction } from 'i18next';

import type {
  CockpitHubState,
  CockpitPendingSend,
  CockpitPendingSendTarget,
  QuayFocusableObject,
} from '@/shared/types';
import type { CockpitProject, CockpitTiming, CockpitView } from '@/modules/cockpit/contract/cockpitView';
import type { CockpitPushToTalk } from '@/modules/cockpit/hooks/useCockpitPushToTalk';
import type { CockpitEcho } from '@/modules/cockpit/workspace/hooks/useCockpitEcho';
import type { FleetReading } from '@/modules/cockpit/workspace/hooks/useCockpitFleet';
import CockpitInput from '@/modules/cockpit/workspace/CockpitInput';

export type CockpitFooterProps = {
  t: TFunction;
  view: CockpitView;
  phoneCards: boolean;
  focusObject: QuayFocusableObject | null;
  focusedHumanLabel: string | null;
  focusedProjectName: string | null;
  attentionProject: CockpitProject | null;
  fleet: FleetReading;
  viewUri: string | null;
  debug: boolean;
  lastTiming: CockpitTiming | null;
  hubState: CockpitHubState;
  echo: CockpitEcho | null;
  pendingSend: CockpitPendingSend | null;
  pendingTarget: CockpitPendingSendTarget | null;
  pendingSessionLabel: string;
  voiceNotice: string | null;
  pinNotice: string | null;
  intentText: string;
  setIntentText: (text: string) => void;
  handleSubmit: (text: string) => void;
  confirmSend: () => void;
  cancelSend: () => void;
  pinTarget: () => Promise<void>;
  pushToTalk: CockpitPushToTalk;
  intentInputRef: RefObject<HTMLTextAreaElement>;
};

/**
 * The cockpit footer: the readable status bar (`?debug=1` adds the machine handles), the
 * echo overlay, the unmatched-phrase notice, the voice failure, the confirmation card and the
 * input box.
 */
export default function CockpitFooter({
  t,
  view,
  phoneCards,
  focusObject,
  focusedHumanLabel,
  focusedProjectName,
  attentionProject,
  fleet,
  viewUri,
  debug,
  lastTiming,
  hubState,
  echo,
  pendingSend,
  pendingTarget,
  pendingSessionLabel,
  voiceNotice,
  pinNotice,
  intentText,
  setIntentText,
  handleSubmit,
  confirmSend,
  cancelSend,
  pinTarget,
  pushToTalk,
  intentInputRef,
}: CockpitFooterProps) {
  return (
    <footer className="relative shrink-0 border-t border-border/40 bg-background px-4 py-2" data-testid="cockpit-status">
      <div className="mb-1 flex flex-nowrap items-center gap-x-4 overflow-hidden whitespace-nowrap text-xs text-muted-foreground sm:mb-2 sm:flex-wrap sm:gap-y-1">
        {/*
          The status bar says only what a person can read: the focused object's NAME, never its
          storage handle. `quay://…`, first-frame timings and device ids are diagnostics and
          live behind `?debug=1` below.
        */}
        {!phoneCards && (
        <span className="truncate" data-testid="cockpit-focus">
          {t('cockpit.focus')}: {focusedHumanLabel ?? t('cockpit.noFocus')}
          {/* A fleet tile's readable name is its ordinal AND its project; naming only the
              ordinal leaves 「Focus: ①」 as vague as 「none」. */}
          {view.type === 'fleet' && focusedProjectName !== null && ` · ${focusedProjectName}`}
        </span>
        )}
        {view.type === 'fleet' && focusObject === null && attentionProject !== null && (
          <span
            className="font-medium text-amber-700 dark:text-amber-300"
            data-testid="cockpit-fleet-attention"
          >
            {t('cockpit.fleetNeedsYou', { name: attentionProject.name })}
          </span>
        )}
        {focusObject !== null && focusedProjectName !== null && view.type !== 'fleet' && (
          <span data-testid="cockpit-focus-name">
            {focusedHumanLabel} · {focusedProjectName}
          </span>
        )}
        {/*
          ONE line per non-ok locator state. `missing` is already stated once by the stage's
          fleet notice (「找不到 quay-fleet」); `incompatible` and `no-handshake` are different
          facts the stage's missing-CLI sentence would misreport, so they get their own line
          here. This is intentionally English-only, like the Quay panel's own status lines.
        */}
        {fleet.status === 'loaded'
          && (fleet.fleetState === 'incompatible' || fleet.fleetState === 'no-handshake') && (
          <span
            className={fleet.fleetState === 'incompatible'
              ? 'text-amber-700 dark:text-amber-300'
              : 'text-muted-foreground'}
            data-testid="cockpit-fleet-state"
            data-fleet-state={fleet.fleetState}
          >
            {fleet.fleetState === 'incompatible'
              ? `quay-fleet${fleet.fleetBinPath === null ? '' : ` at ${fleet.fleetBinPath}`} speaks an incompatible contract — ${fleet.fleetReason ?? 'no reason reported'}`
              : `quay-fleet${fleet.fleetBinPath === null ? '' : ` at ${fleet.fleetBinPath}`} did not complete the version handshake${fleet.fleetVersion === null ? '' : ` (v${fleet.fleetVersion})`} — continuing as compatible`}
          </span>
        )}
        {debug && (
          <span className="flex flex-wrap items-center gap-x-4 gap-y-1" data-testid="cockpit-debug">
            <span data-testid="cockpit-view-uri" data-cockpit-view-uri={viewUri ?? undefined}>
              {viewUri ?? ''}
            </span>
            <span data-testid="cockpit-focus-uri" data-cockpit-focus={focusObject?.uri ?? undefined}>
              {focusObject?.uri ?? ''}
            </span>
            {lastTiming !== null && (
              <span data-testid="cockpit-timing">
                {t('cockpit.timingLast', { ms: Math.round(lastTiming.ms) })}
              </span>
            )}
            {hubState.lastEventSource !== null && (
              <span
                data-testid="cockpit-event-source"
                data-cockpit-source-role={hubState.lastEventSource.role}
                data-cockpit-source-device={hubState.lastEventSource.deviceId}
                title={hubState.lastEventSource.deviceId}
              >
                ← {hubState.lastEventSource.deviceName ?? hubState.lastEventSource.deviceId}
              </span>
            )}
          </span>
        )}
      </div>

      {/* Every input gets an echo; done/refused fade after a few seconds, confirmation waits.
          THE ECHO IS AN OVERLAY, NOT A FOOTER ROW: an in-flow banner grew the footer, shrank
          the stage and clipped its last line on every submit. Anchored to the footer's top
          edge, it draws over the stage without changing either one's size. */}
      {echo !== null && (
        <div
          role="status"
          className={
            echo.kind === 'refused'
              ? 'cockpit-echo-overlay absolute bottom-full left-0 right-0 z-10 mb-2 flex flex-wrap items-center gap-x-2 gap-y-0.5 rounded border border-amber-500/50 bg-amber-500/10 px-2 py-1 text-xs text-amber-800 shadow-sm dark:text-amber-200'
              : 'cockpit-echo-overlay absolute bottom-full left-0 right-0 z-10 mb-2 flex flex-wrap items-center gap-x-2 gap-y-0.5 rounded border border-border/60 bg-muted px-2 py-1 text-xs text-foreground shadow-sm'
          }
          data-testid="cockpit-echo"
          data-echo-kind={echo.kind}
        >
          <span data-testid="cockpit-echo-text">
            {echo.kind === 'refused' ? '⚠ ' : echo.kind === 'confirm' ? '? ' : '✓ '}
            {echo.text}
          </span>
          {echo.reason !== undefined && echo.reason !== '' && (
            <span data-testid="cockpit-echo-reason">{echo.reason}</span>
          )}
          {echo.next !== undefined && echo.next !== '' && (
            <span data-testid="cockpit-echo-next">{echo.next}</span>
          )}
        </div>
      )}

      {/*
        A phrase the hub could not place is stated verbatim rather than guessed at. When the
        hub found no destination it is a notice, not a confirmation card: nothing will be sent.
      */}
      {pendingSend !== null && pendingTarget === null && (
        <p className="mb-2 text-xs text-amber-700 dark:text-amber-300" data-testid="cockpit-intent-unmatched">
          {pendingSend.reason === 'no-focus'
            ? t('cockpit.noFocusTarget', { text: pendingSend.text })
            : t('cockpit.noTargetSession', { text: pendingSend.text })}
        </p>
      )}

      {voiceNotice !== null && (
        <p className="mb-2 text-xs text-red-600 dark:text-red-400" data-testid="cockpit-voice-error">
          {voiceNotice}
        </p>
      )}

      {/*
        The confirmation card, built by the hub from the DISPLAY's visible set. It shows the
        destination in the person's own words — the text it will send, project, conversation
        and the references that ride along — and nothing leaves until the button (or Enter) is
        pressed. 「取消」 and Backspace abandon it.
      */}
      {pendingSend !== null && pendingTarget !== null && (
        <div
          className="mb-2 rounded border border-border/60 bg-muted/40 px-2 py-1.5"
          data-testid="cockpit-send-preview"
          data-cockpit-session={pendingTarget.sessionId}
          data-cockpit-send-source={pendingTarget.source}
          data-cockpit-send-refs={JSON.stringify([
            ...(pendingSend.focusUri === null ? [] : [pendingSend.focusUri]),
            ...pendingSend.visible.map((object) => object.uri),
          ])}
        >
          <p className="text-xs" data-testid="cockpit-send-preview-line">
            {t('cockpit.sendPreview', {
              project: pendingTarget.projectName ?? pendingTarget.projectId ?? '',
              session: pendingSessionLabel,
              text: pendingSend.text,
            })}
          </p>
          <p className="text-[11px] text-muted-foreground" data-testid="cockpit-send-references">
            {t('cockpit.sendReferences', {
              refs: [
                ...(pendingSend.focusUri === null ? [] : [pendingSend.focusUri]),
                ...pendingSend.visible.map((object) => `${object.label} → ${object.uri}`),
              ].join('；'),
            })}
          </p>
          <p className="text-[11px] text-muted-foreground" data-testid="cockpit-send-source">
            {pendingTarget.source === 'pinned'
              ? t('cockpit.sendTargetPinned')
              : pendingTarget.fleetUnavailableReason !== null
                ? t('cockpit.sendTargetRecentUnavailable')
                : t('cockpit.sendTargetRecent')}
          </p>
          <div className="mt-1 flex flex-wrap items-center gap-2">
            <button
              type="button"
              data-testid="cockpit-send-confirm"
              onClick={confirmSend}
              className="rounded bg-foreground px-2 py-0.5 text-[11px] text-background"
            >
              {t('cockpit.sendConfirm')}
            </button>
            <button
              type="button"
              data-testid="cockpit-send-cancel"
              onClick={cancelSend}
              className="rounded border border-border/60 px-2 py-0.5 text-[11px]"
            >
              {t('cockpit.sendCancel')}
            </button>
            <button
              type="button"
              data-testid="cockpit-pin-target"
              onClick={() => void pinTarget()}
              disabled={pendingTarget.projectId === null}
              title={t('cockpit.pinTarget')}
              className="rounded border border-border/60 px-2 py-0.5 text-[11px] disabled:opacity-50"
            >
              {pendingTarget.source === 'pinned' ? t('cockpit.pinned') : t('cockpit.pinTarget')}
            </button>
            {pinNotice !== null && (
              <span className="text-[11px] text-muted-foreground" data-testid="cockpit-pin-notice">
                {pinNotice}
              </span>
            )}
          </div>
        </div>
      )}

      <CockpitInput
        value={intentText}
        onValueChange={setIntentText}
        onSubmit={handleSubmit}
        voiceState={pushToTalk.state}
        onVoiceToggle={pushToTalk.toggle}
        voiceInFlight={pushToTalk.inFlight}
        textareaRef={intentInputRef}
      />
    </footer>
  );
}
