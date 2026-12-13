import type { TFunction } from 'i18next';

import type {
  InitiativeCounterVoicePort,
  InitiativeDecidePort,
} from '@/modules/cockpit/contract/cockpitView';
import type { InitiativeReadingConnection } from '@/modules/cockpit/hooks/useInitiatives';
import DecisionQueue from '@/modules/cockpit/workspace/DecisionQueue';
import InitiativeView from '@/modules/cockpit/workspace/InitiativeView';

export type CockpitInitiativesStageProps = {
  t: TFunction;
  initiative: InitiativeReadingConnection;
  focusUri: string | null;
  pinnedUris: ReadonlySet<string>;
  pinPendingUri: string | null;
  now: number;
  onFocus: (uri: string) => void;
  onPin: (uri: string) => void;
  decide: InitiativeDecidePort;
  counterVoice: InitiativeCounterVoicePort;
};

/**
 * The cross-project initiatives stage (`?view=initiatives`): the initiative rows with the
 * decision queue beside them. Its four reading states are drawn so a fleet that cannot answer
 * is never misread as "no initiatives".
 */
export default function CockpitInitiativesStage({
  t,
  initiative,
  focusUri,
  pinnedUris,
  pinPendingUri,
  now,
  onFocus,
  onPin,
  decide,
  counterVoice,
}: CockpitInitiativesStageProps) {
  return (
    <div
      className="flex min-h-0 flex-1 flex-col overflow-y-auto lg:flex-row lg:overflow-hidden"
      data-testid="cockpit-initiatives-stage"
    >
      <div className="flex flex-col border-b border-border/40 lg:min-h-0 lg:flex-1 lg:border-b-0 lg:border-r">
        {initiative.view.status === 'loading' && (
          <p className="p-3 text-xs text-muted-foreground" data-testid="initiative-loading">
            {t('cockpit.loading')}
          </p>
        )}
        {initiative.view.status === 'unavailable' && (
          <p
            className="p-3 text-xs text-amber-700 dark:text-amber-300"
            data-testid="initiative-unavailable"
            data-reason={initiative.view.reading.reason}
          >
            {t('cockpit.initiativeUnavailable', { reason: initiative.view.reading.reason })}
          </p>
        )}
        {initiative.view.status === 'error' && (
          <p
            className="p-3 text-xs text-red-600 dark:text-red-400"
            data-testid="initiative-error"
          >
            {initiative.view.message}
          </p>
        )}
        {initiative.view.status === 'loaded' && (
          <InitiativeView
            initiatives={initiative.view.reading.initiatives}
            focusUri={focusUri}
            pinnedUris={pinnedUris}
            pinPendingUri={pinPendingUri}
            now={now}
            onFocus={(uri) => onFocus(uri)}
            onPin={(uri) => onPin(uri)}
          />
        )}
      </div>
      <div className="flex w-full flex-col border-t border-border/40 lg:min-h-0 lg:w-96 lg:border-t-0 lg:border-l">
        {initiative.view.status === 'loaded' || initiative.view.status === 'unavailable' ? (
          <DecisionQueue
            items={initiative.view.reading.decisionQueue}
            audit={initiative.view.status === 'loaded' ? initiative.view.reading.audit : []}
            auditRatio={initiative.view.reading.auditRatio}
            decide={decide}
            counterVoice={counterVoice}
          />
        ) : (
          <p className="p-3 text-xs text-muted-foreground" data-testid="decision-queue-idle">
            {t('cockpit.decisionQueueEmpty')}
          </p>
        )}
      </div>
    </div>
  );
}
