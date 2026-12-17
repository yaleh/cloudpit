import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { InferenceCard, InferenceField, InferenceSelect } from '@/modules/settings/tabs/inference-settings/InferenceField';
import type { InferenceDraft } from '@/modules/settings/hooks/inference/inferenceProfileDraft';
import type { InferenceTestReading } from '@/modules/settings/hooks/inference/inferenceProfileModel';

/**
 * The Provider card: protocol, base URL and the WRITE-ONLY access token, plus Save and the
 * one-call connection test.
 *
 * The token is never rendered. A stored token reads only "Token saved" with a Replace action;
 * the replacement input starts blank and a blank save keeps the stored value. No key-file path
 * and no environment-variable name exists anywhere on this surface.
 *
 * Test connection uses the SAVED provider (the server resolves the stored token and document),
 * so the card says so; it never writes the document and never generates a report.
 */

const buttonClass =
  'rounded-md border border-border px-3 py-1.5 text-sm font-medium text-foreground hover:bg-muted disabled:opacity-50';
const primaryButtonClass =
  'rounded-md border border-primary/50 bg-primary/10 px-3 py-1.5 text-sm font-medium text-primary hover:bg-primary/20 disabled:opacity-50';

export type ProviderCardProps = {
  draft: InferenceDraft;
  revision: string;
  tokenSet: boolean;
  busy: boolean;
  dirty: boolean;
  focused: boolean;
  fieldErrors: Record<string, string>;
  test: InferenceTestReading | null;
  testing: boolean;
  onChange: (patch: Partial<Pick<InferenceDraft, 'protocol' | 'baseUrl' | 'token'>>) => void;
  onSave: () => void;
  onTest: () => void;
};

export default function ProviderCard({
  draft,
  revision,
  tokenSet,
  busy,
  dirty,
  focused,
  fieldErrors,
  test,
  testing,
  onChange,
  onSave,
  onTest,
}: ProviderCardProps) {
  const { t } = useTranslation('settings');
  // The replace input is open for the revision it was opened on. A successful save answers a
  // new revision, which closes it again and puts the card back to "Token saved" — without an
  // effect (a failed save keeps the typed value because the revision did not change).
  const [replaceAt, setReplaceAt] = useState<string | null>(null);
  const replace = replaceAt === revision && tokenSet;

  const error = (id: string): string | undefined =>
    fieldErrors[id] === undefined ? undefined : t('inference.fieldInvalid');

  return (
    <InferenceCard
      id="provider"
      title={t('inference.provider.title')}
      description={t('inference.provider.description')}
      focused={focused}
    >
      <div className="grid gap-2 sm:grid-cols-2">
        <InferenceSelect
          id="protocol"
          label={t('inference.provider.protocolLabel')}
          value={draft.protocol}
          disabled={busy}
          options={[
            { value: 'anthropic', label: t('inference.provider.protocolAnthropic') },
            { value: 'openai', label: t('inference.provider.protocolOpenai') },
          ]}
          onChange={(value) => onChange({ protocol: value === 'openai' ? 'openai' : 'anthropic' })}
        />
        <InferenceField
          id="baseUrl"
          label={t('inference.provider.baseUrlLabel')}
          value={draft.baseUrl}
          disabled={busy}
          error={error('baseUrl')}
          onChange={(value) => onChange({ baseUrl: value })}
        />
      </div>

      {tokenSet && !replace ? (
        <div className="flex flex-wrap items-center gap-2 text-xs" data-inference-token-status="set">
          <span className="text-foreground">{t('inference.provider.tokenSaved')}</span>
          <button
            type="button"
            className={buttonClass}
            disabled={busy}
            data-inference-token-replace
            onClick={() => setReplaceAt(revision)}
          >
            {t('inference.provider.replace')}
          </button>
        </div>
      ) : (
        <div className="flex flex-col gap-1" data-inference-token-status="missing">
          <InferenceField
            id="token"
            label={t('inference.provider.tokenLabel')}
            value={draft.token}
            type="password"
            autoComplete="new-password"
            disabled={busy}
            error={error('token')}
            onChange={(value) => onChange({ token: value })}
          />
          <p className="text-[11px] text-muted-foreground">{t('inference.provider.tokenHint')}</p>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
        <span className="rounded-full border border-border/60 px-2 py-0.5" data-inference-provider-status>
          {tokenSet ? t('inference.provider.configured') : t('inference.provider.notConfigured')}
        </span>
        <span>{t('inference.provider.testHint')}</span>
      </div>

      {test !== null && test.ok && (
        <p className="text-xs text-emerald-700 dark:text-emerald-300" data-inference-test-result="ok">
          {t('inference.provider.testOk', { model: test.model, latency: test.latencyMs })}
        </p>
      )}
      {test !== null && !test.ok && (
        <p className="text-xs text-destructive" data-inference-test-result="failed">
          {t('inference.provider.testFailed', { code: test.code, message: test.message })}
        </p>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          className={primaryButtonClass}
          disabled={busy || !dirty}
          data-inference-save="provider"
          onClick={onSave}
        >
          {busy ? t('inference.saving') : t('inference.save')}
        </button>
        <button
          type="button"
          className={buttonClass}
          disabled={busy}
          data-inference-test="provider"
          onClick={onTest}
        >
          {testing ? t('inference.provider.testing') : t('inference.provider.test')}
        </button>
      </div>
    </InferenceCard>
  );
}
