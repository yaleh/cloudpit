import { useTranslation } from 'react-i18next';

import { InferenceCard, InferenceField } from '@/modules/settings/tabs/inference-settings/InferenceField';
import type { ProfileDraft } from '@/modules/settings/hooks/inference/inferenceProfileDraft';

/**
 * The Reply suggestions card: the `default` profile — model, timeout, output ceiling,
 * temperature and the call budget reply suggestions reads.
 *
 * The card edits the same v2 document as the Provider and Task history cards; its Save is a
 * whole-document revision-carrying PUT, so two editors can never silently overwrite each other.
 */

const primaryButtonClass =
  'rounded-md border border-primary/50 bg-primary/10 px-3 py-1.5 text-sm font-medium text-primary hover:bg-primary/20 disabled:opacity-50';

export type ReplySuggestionsCardProps = {
  draft: ProfileDraft;
  busy: boolean;
  dirty: boolean;
  focused: boolean;
  fieldErrors: Record<string, string>;
  onChange: (patch: Partial<ProfileDraft>) => void;
  onSave: () => void;
};

export default function ReplySuggestionsCard({
  draft,
  busy,
  dirty,
  focused,
  fieldErrors,
  onChange,
  onSave,
}: ReplySuggestionsCardProps) {
  const { t } = useTranslation('settings');
  const error = (field: keyof ProfileDraft): string | undefined =>
    fieldErrors[`default.${field}`] === undefined ? undefined : t('inference.fieldInvalid');

  return (
    <InferenceCard
      id="reply-suggestions"
      title={t('inference.replySuggestions.title')}
      description={t('inference.replySuggestions.description')}
      focused={focused}
    >
      <div className="grid gap-2 sm:grid-cols-2">
        <InferenceField
          id="default.model"
          label={t('inference.modelLabel')}
          value={draft.model}
          disabled={busy}
          error={error('model')}
          onChange={(model) => onChange({ model })}
        />
        <InferenceField
          id="default.timeoutMs"
          label={t('inference.timeoutLabel')}
          value={draft.timeoutMs}
          type="number"
          disabled={busy}
          error={error('timeoutMs')}
          onChange={(timeoutMs) => onChange({ timeoutMs })}
        />
        <InferenceField
          id="default.maxOutputTokens"
          label={t('inference.maxOutputTokensLabel')}
          value={draft.maxOutputTokens}
          type="number"
          disabled={busy}
          error={error('maxOutputTokens')}
          onChange={(maxOutputTokens) => onChange({ maxOutputTokens })}
        />
        <InferenceField
          id="default.temperature"
          label={t('inference.temperatureLabel')}
          value={draft.temperature}
          type="number"
          disabled={busy}
          error={error('temperature')}
          onChange={(temperature) => onChange({ temperature })}
        />
        <InferenceField
          id="default.callsPerMinute"
          label={t('inference.callsPerMinuteLabel')}
          value={draft.callsPerMinute}
          type="number"
          disabled={busy}
          error={error('callsPerMinute')}
          onChange={(callsPerMinute) => onChange({ callsPerMinute })}
        />
        <InferenceField
          id="default.callsPerDay"
          label={t('inference.callsPerDayLabel')}
          value={draft.callsPerDay}
          type="number"
          disabled={busy}
          error={error('callsPerDay')}
          onChange={(callsPerDay) => onChange({ callsPerDay })}
        />
      </div>
      <button
        type="button"
        className={primaryButtonClass}
        disabled={busy || !dirty}
        data-inference-save="reply-suggestions"
        onClick={onSave}
      >
        {busy ? t('inference.saving') : t('inference.save')}
      </button>
    </InferenceCard>
  );
}
