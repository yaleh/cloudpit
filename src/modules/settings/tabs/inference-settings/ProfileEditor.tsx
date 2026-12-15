import { useTranslation } from 'react-i18next';

import type {
  InferenceProfileDraft,
  InferenceTestReading,
} from '@/modules/settings/hooks/useInferenceProfiles';

/**
 * One profile's editor. Field-level errors are keyed `<id>.<field>` — the same vocabulary the
 * hook builds from local validation and from the server's `profile-invalid` message, so an error
 * always lands on the input that owns it. Secrets are write-only: the password input starts
 * blank, is never pre-filled from a reading, and shows the stored state as text beside it.
 */

const inputClass =
  'w-full min-w-0 rounded-md border border-border bg-background px-2 py-1.5 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-ring disabled:opacity-50';
const selectClass = inputClass;

export type ProfileEditorProps = {
  draft: InferenceProfileDraft;
  fieldErrors: Record<string, string>;
  busy: boolean;
  testing: boolean;
  testResult: InferenceTestReading | null;
  onChange: (patch: Partial<InferenceProfileDraft>) => void;
  onValidate: () => void;
  onTest: () => void;
};

export default function ProfileEditor({
  draft,
  fieldErrors,
  busy,
  testing,
  testResult,
  onChange,
  onValidate,
  onTest,
}: ProfileEditorProps) {
  const { t } = useTranslation('settings');
  const key = (field: string): string => `${draft.id}.${field}`;
  const error = (field: string): string | undefined => fieldErrors[key(field)];

  const text = (field: keyof InferenceProfileDraft, labelKey: string, type = 'text') => (
    <label className="block min-w-0 space-y-1">
      <span className="text-xs font-medium text-foreground">{t(`inference.editor.${labelKey}`)}</span>
      <input
        className={inputClass}
        type={type}
        value={String(draft[field] ?? '')}
        disabled={busy}
        aria-label={t(`inference.editor.${labelKey}`)}
        aria-invalid={error(field) !== undefined}
        data-inference-field={field}
        onChange={(event) => onChange({ [field]: event.target.value } as Partial<InferenceProfileDraft>)}
      />
      {error(field) !== undefined && (
        <span className="block text-[11px] text-destructive" data-inference-field-error={field}>
          {t('inference.editor.fieldInvalid')}: {error(field)}
        </span>
      )}
    </label>
  );

  const number = (
    keyName: string,
    labelKey: string,
    update: (value: number) => Partial<InferenceProfileDraft>,
  ) => (
    <label className="block min-w-0 space-y-1">
      <span className="text-xs font-medium text-foreground">{t(`inference.editor.${labelKey}`)}</span>
      <input
        className={inputClass}
        type="number"
        value={String(keyName === 'timeoutMs' ? draft.timeoutMs
          : keyName === 'maxOutputTokens' ? draft.maxOutputTokens
            : keyName === 'temperature' ? draft.temperature
              : keyName === 'budget.callsPerMinute' ? draft.budget.callsPerMinute
                : keyName === 'budget.callsPerDay' ? draft.budget.callsPerDay
                  : keyName === 'budget.maxOutputTokensPerRun' ? draft.budget.maxOutputTokensPerRun
                    : keyName === 'capabilities.maxContextTokens' ? draft.capabilities.maxContextTokens
                      : draft.capabilities.maxOutputTokens)}
        disabled={busy}
        aria-label={t(`inference.editor.${labelKey}`)}
        aria-invalid={error(keyName) !== undefined}
        data-inference-field={keyName}
        onChange={(event) => onChange(update(Number(event.target.value)))}
      />
      {error(keyName) !== undefined && (
        <span className="block text-[11px] text-destructive" data-inference-field-error={keyName}>
          {t('inference.editor.fieldInvalid')}: {error(keyName)}
        </span>
      )}
    </label>
  );

  const select = (
    keyName: string,
    labelKey: string,
    value: string,
    options: readonly string[],
    update: (value: string) => Partial<InferenceProfileDraft>,
  ) => (
    <label className="block min-w-0 space-y-1">
      <span className="text-xs font-medium text-foreground">{t(`inference.editor.${labelKey}`)}</span>
      <select
        className={selectClass}
        value={value}
        disabled={busy}
        aria-label={t(`inference.editor.${labelKey}`)}
        aria-invalid={error(keyName) !== undefined}
        data-inference-field={keyName}
        onChange={(event) => onChange(update(event.target.value))}
      >
        {options.map((option) => (
          <option key={option} value={option}>{option === '' ? t('inference.editor.authNone') : option}</option>
        ))}
      </select>
      {error(keyName) !== undefined && (
        <span className="block text-[11px] text-destructive" data-inference-field-error={keyName}>
          {t('inference.editor.fieldInvalid')}: {error(keyName)}
        </span>
      )}
    </label>
  );

  return (
    <div className="space-y-3 rounded-md border border-border bg-muted/20 p-3" data-inference-editor={draft.id}>
      <div className="grid gap-3 sm:grid-cols-2">
        {text('id', 'idLabel')}
        {text('model', 'modelLabel')}
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        {select('protocol', 'protocolLabel', draft.protocol, ['anthropic', 'openai'], (value) => ({
          protocol: value as InferenceProfileDraft['protocol'],
        }))}
        {text('baseUrl', 'baseUrlLabel')}
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        {select('authScheme', 'authSchemeLabel', draft.authScheme, ['', 'x-api-key', 'bearer'], (value) => ({
          authScheme: value as InferenceProfileDraft['authScheme'],
        }))}
        {text('apiKeyFile', 'apiKeyFileLabel')}
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        {text('apiKeyVar', 'apiKeyVarLabel')}
        <label className="block min-w-0 space-y-1">
          <span className="text-xs font-medium text-foreground">{t('inference.editor.secretLabel')}</span>
          <input
            className={inputClass}
            type="password"
            autoComplete="new-password"
            value={draft.secret}
            placeholder={draft.credential.set ? t('inference.editor.secretStored') : t('inference.editor.secretPlaceholder')}
            disabled={busy}
            aria-label={t('inference.editor.secretLabel')}
            data-inference-field="secret"
            onChange={(event) => onChange({ secret: event.target.value })}
          />
          <span className="block text-[11px] text-muted-foreground" data-inference-credential-state={draft.credential.set ? 'set' : 'unset'}>
            {draft.credential.set ? t('inference.editor.credentialStored') : t('inference.editor.credentialMissing')}
          </span>
        </label>
      </div>

      <div className="grid gap-3 sm:grid-cols-3">
        {number('timeoutMs', 'timeoutLabel', (value) => ({ timeoutMs: value }))}
        {number('maxOutputTokens', 'maxOutputTokensLabel', (value) => ({ maxOutputTokens: value }))}
        {number('temperature', 'temperatureLabel', (value) => ({ temperature: value }))}
      </div>

      <fieldset className="space-y-2 rounded-md border border-border/60 p-2">
        <legend className="px-1 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
          {t('inference.editor.capabilitiesTitle')}
        </legend>
        <div className="grid gap-3 sm:grid-cols-2">
          {select('capabilities.structuredOutput', 'structuredOutputLabel', draft.capabilities.structuredOutput,
            ['json-schema', 'json-mode', 'prompt-only'],
            (value) => ({ capabilities: { ...draft.capabilities, structuredOutput: value as InferenceProfileDraft['capabilities']['structuredOutput'] } }))}
          {number('capabilities.maxContextTokens', 'maxContextTokensLabel', (value) => ({
            capabilities: { ...draft.capabilities, maxContextTokens: value },
          }))}
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          {number('capabilities.maxOutputTokens', 'capabilityMaxOutputLabel', (value) => ({
            capabilities: { ...draft.capabilities, maxOutputTokens: value },
          }))}
          <label className="flex items-center gap-2 pt-4 text-sm text-foreground">
            <input
              type="checkbox"
              checked={draft.capabilities.longInput}
              disabled={busy}
              data-inference-field="capabilities.longInput"
              onChange={(event) => onChange({ capabilities: { ...draft.capabilities, longInput: event.target.checked } })}
            />
            {t('inference.editor.longInputLabel')}
          </label>
        </div>
      </fieldset>

      <fieldset className="space-y-2 rounded-md border border-border/60 p-2">
        <legend className="px-1 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
          {t('inference.editor.budgetTitle')}
        </legend>
        <div className="grid gap-3 sm:grid-cols-3">
          {number('budget.callsPerMinute', 'callsPerMinuteLabel', (value) => ({
            budget: { ...draft.budget, callsPerMinute: value },
          }))}
          {number('budget.callsPerDay', 'callsPerDayLabel', (value) => ({
            budget: { ...draft.budget, callsPerDay: value },
          }))}
          {number('budget.maxOutputTokensPerRun', 'runTokensLabel', (value) => ({
            budget: { ...draft.budget, maxOutputTokensPerRun: value },
          }))}
        </div>
      </fieldset>

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          className="rounded-md border border-border px-3 py-1.5 text-sm text-foreground hover:bg-muted disabled:opacity-50"
          disabled={busy}
          data-inference-validate
          onClick={onValidate}
        >
          {t('inference.editor.validate')}
        </button>
        <button
          type="button"
          className="rounded-md border border-border px-3 py-1.5 text-sm text-foreground hover:bg-muted disabled:opacity-50"
          disabled={busy}
          data-inference-test
          onClick={onTest}
        >
          {testing ? t('inference.editor.testing') : t('inference.editor.test')}
        </button>
        <span className="min-w-0 flex-1 text-[11px] text-muted-foreground" data-inference-test-cost>
          {t('inference.editor.testCost')}
        </span>
      </div>

      {testResult !== null && (
        <p
          className={testResult.ok ? 'text-[11px] text-emerald-700 dark:text-emerald-300' : 'text-[11px] text-destructive'}
          data-inference-test-result={testResult.ok ? 'ok' : 'failed'}
        >
          {testResult.ok
            ? t('inference.editor.testOk', {
              model: testResult.model,
              latency: testResult.latencyMs,
              tokens: testResult.usage.outputTokens ?? '?',
            })
            : `${t('inference.editor.testFailed')}: ${testResult.code} — ${testResult.message}`}
        </p>
      )}
    </div>
  );
}
