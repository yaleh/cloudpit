import { useTranslation } from 'react-i18next';

import type { InferenceSettingsReading } from '@/modules/settings/hooks/useInferenceProfiles';

/**
 * The no-document state. It names the source currently in effect and offers the two ways to
 * create the shared document; both produce an editable review and write nothing until Save.
 */
export default function InferenceEmptyState({
  reading,
  busy,
  onDefaults,
  onLegacy,
}: {
  reading: InferenceSettingsReading;
  busy: boolean;
  onDefaults: () => void;
  onLegacy: () => void;
}) {
  const { t } = useTranslation('settings');
  const legacy = reading.legacy;
  const legacyUsable = legacy !== null && legacy.present && legacy.complete;
  const legacyInEffect = reading.source === 'legacy';

  return (
    <div className="space-y-3 rounded-md border border-dashed border-border p-4" data-inference-empty>
      <div>
        <h3 className="text-sm font-semibold text-foreground">
          {legacyInEffect ? t('inference.empty.legacyTitle') : t('inference.empty.title')}
        </h3>
        <p className="mt-1 text-xs text-muted-foreground" data-inference-empty-source={reading.source}>
          {t('inference.empty.source', { source: t(`inference.source.${reading.source}`) })}
          {' · '}
          {t('inference.empty.revision', { revision: reading.revision })}
        </p>
        {legacyInEffect && (
          <p className="mt-1 text-xs text-amber-700 dark:text-amber-300" data-inference-legacy-in-effect>
            {t('inference.empty.legacyInEffect')}
          </p>
        )}
        {legacy !== null && legacy.problems.length > 0 && (
          <ul className="mt-1 list-inside list-disc text-[11px] text-muted-foreground">
            {legacy.problems.map((problem) => <li key={problem}>{problem}</li>)}
          </ul>
        )}
      </div>

      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className="rounded-md border border-primary/50 bg-primary/10 px-3 py-1.5 text-sm font-medium text-primary hover:bg-primary/20 disabled:opacity-50"
          disabled={busy}
          data-inference-setup-defaults
          onClick={onDefaults}
        >
          {t('inference.empty.defaultsAction')}
        </button>
        <button
          type="button"
          className="rounded-md border border-border px-3 py-1.5 text-sm font-medium text-foreground hover:bg-muted disabled:opacity-50"
          disabled={busy || !legacyUsable}
          data-inference-import-legacy
          onClick={onLegacy}
        >
          {t('inference.empty.legacyAction')}
        </button>
      </div>
      <p className="text-[11px] text-muted-foreground">
        {legacyUsable ? t('inference.empty.legacyHint') : t('inference.empty.legacyUnavailable')}
      </p>
    </div>
  );
}
