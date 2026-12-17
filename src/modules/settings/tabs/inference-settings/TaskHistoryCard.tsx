import { useTranslation } from 'react-i18next';

import { InferenceCard, InferenceField } from '@/modules/settings/tabs/inference-settings/InferenceField';
import type { ProfileDraft } from '@/modules/settings/hooks/inference/inferenceProfileDraft';

/**
 * The Task history report card: the `task-history` profile — model, timeout, output ceiling,
 * temperature, the report's own batch plan (batch size, section cap) and the call/run budget.
 *
 * This is the card the report panel's `profile-unconfigured` action focuses. Its Save is the
 * same whole-document revision-carrying PUT the other two cards use; there is no separate
 * feature-settings file to edit and no project override.
 */

const primaryButtonClass =
  'rounded-md border border-primary/50 bg-primary/10 px-3 py-1.5 text-sm font-medium text-primary hover:bg-primary/20 disabled:opacity-50';

export type TaskHistoryCardProps = {
  draft: ProfileDraft;
  busy: boolean;
  dirty: boolean;
  focused: boolean;
  fieldErrors: Record<string, string>;
  onChange: (patch: Partial<ProfileDraft>) => void;
  onSave: () => void;
};

export default function TaskHistoryCard({
  draft,
  busy,
  dirty,
  focused,
  fieldErrors,
  onChange,
  onSave,
}: TaskHistoryCardProps) {
  const { t } = useTranslation('settings');
  const error = (field: keyof ProfileDraft): string | undefined =>
    fieldErrors[`task-history.${field}`] === undefined ? undefined : t('inference.fieldInvalid');
  const field = (
    name: keyof ProfileDraft,
    label: string,
    type: 'text' | 'number' = 'text',
  ) => (
    <InferenceField
      id={`task-history.${name}`}
      label={label}
      value={draft[name]}
      type={type}
      disabled={busy}
      error={error(name)}
      onChange={(value) => onChange({ [name]: value })}
    />
  );

  return (
    <InferenceCard
      id="task-history"
      title={t('inference.taskHistory.title')}
      description={t('inference.taskHistory.description')}
      focused={focused}
    >
      <div className="grid gap-2 sm:grid-cols-2">
        {field('model', t('inference.modelLabel'))}
        {field('timeoutMs', t('inference.timeoutLabel'), 'number')}
        {field('maxOutputTokens', t('inference.maxOutputTokensLabel'), 'number')}
        {field('temperature', t('inference.temperatureLabel'), 'number')}
        {field('batchSize', t('inference.taskHistory.batchSizeLabel'), 'number')}
        {field('maxSectionChars', t('inference.taskHistory.maxSectionCharsLabel'), 'number')}
        {field('callsPerMinute', t('inference.callsPerMinuteLabel'), 'number')}
        {field('callsPerDay', t('inference.callsPerDayLabel'), 'number')}
        {field('maxOutputTokensPerRun', t('inference.maxOutputTokensPerRunLabel'), 'number')}
      </div>
      <button
        type="button"
        className={primaryButtonClass}
        disabled={busy || !dirty}
        data-inference-save="task-history"
        onClick={onSave}
      >
        {busy ? t('inference.saving') : t('inference.save')}
      </button>
    </InferenceCard>
  );
}
