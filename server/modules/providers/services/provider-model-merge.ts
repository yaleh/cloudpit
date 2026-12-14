import type {
  CustomProviderModelRecord,
  LLMProvider,
  ProviderModelConfig,
  ProviderModelOption,
  ProviderModelsDefinition,
  ProviderModelPublicConfig,
} from '@/shared/types.js';

/**
 * The public projection of a custom model's config: secret rows carry only
 * `isSet`, never the value. Shared by the model catalog merge and the service's
 * mutation responses.
 */
export const toPublicConfig = (
  config: ProviderModelConfig | null,
): ProviderModelPublicConfig | null => (
  config === null
    ? null
    : {
      ...(config.codexProviderId === undefined ? {} : { codexProviderId: config.codexProviderId }),
      env: config.env.map((row) => {
        if (row.kind === 'secret') {
          return { key: row.key, kind: 'secret' as const, isSet: true as const };
        }
        if (row.kind === 'unset') {
          return { key: row.key, kind: 'unset' as const };
        }
        return { key: row.key, kind: row.kind, ...(row.value === undefined ? {} : { value: row.value }) };
      }),
    }
);

/**
 * The picker row for one custom model.
 *
 * A model bound to a project Codex provider carries the provider id in its label
 * (`model · provider`) so two entries with the same display name — one bound to
 * each endpoint — stay distinguishable in the merged catalog. The same id is
 * published as `modelProviderId` (the legacy identity field) and as a normalized
 * `binding` with the registry's display label; a custom entry is never expanded
 * into variants (its binding is already specific). An entry with no binding
 * keeps its bare name: it inherits the Codex global default.
 */
export const toCustomProviderModelOption = (
  record: CustomProviderModelRecord,
  providerLabels: ReadonlyMap<string, string>,
): ProviderModelOption => {
  const providerId = record.config?.codexProviderId?.trim() || undefined;
  return {
    value: record.modelId,
    label: providerId === undefined ? record.model : `${record.model} · ${providerId}`,
    ...(providerId === undefined
      ? {}
      : {
        modelProviderId: providerId,
        binding: {
          id: providerId,
          label: providerLabels.get(providerId) ?? providerId,
          isDefault: false,
        },
      }),
    recordId: record.recordId,
    isCustom: true,
    config: toPublicConfig(record.config),
    ...(record.effort
      ? {
        effort: {
          ...(record.effort.default === undefined ? {} : { default: record.effort.default }),
          values: record.effort.values.map((value) => ({ value })),
        },
      }
      : {}),
  };
};

/**
 * Assistant labels the picker renders as its top-level sections.
 *
 * A runtime is not a model vendor: Codex can serve Qwen/GLM through a registered
 * provider, and Claude's custom entries can name any model id. The product label
 * is therefore the stable section title, with the vendor kept as secondary text.
 */
const ASSISTANT_LABELS: Record<LLMProvider, { productLabel: string; vendorLabel: string }> = {
  claude: { productLabel: 'Claude', vendorLabel: 'Anthropic' },
  codex: { productLabel: 'Codex', vendorLabel: 'OpenAI' },
  cursor: { productLabel: 'Cursor', vendorLabel: 'Cursor' },
  opencode: { productLabel: 'OpenCode', vendorLabel: 'OpenCode' },
  codebuddy: { productLabel: 'CodeBuddy', vendorLabel: 'Tencent' },
  dsh: { productLabel: 'DeepSeek', vendorLabel: 'DeepSeek' },
  agy: { productLabel: 'Antigravity', vendorLabel: 'Google' },
};

/**
 * Merges the provider's predefined catalog with the user's custom rows, adding
 * the assistant labels and the provider's effort vocabulary.
 *
 * `effortLevels` comes from the capability matrix, never from the union of the
 * built-in models: discovery can report a narrower set (an OpenCode upstream
 * exposes fewer levels), and that must not shrink what a custom row may declare.
 */
export const mergeProviderModels = (
  provider: LLMProvider,
  predefined: ProviderModelsDefinition,
  custom: CustomProviderModelRecord[],
  providerLabels: ReadonlyMap<string, string>,
  effortLevels: readonly string[] = [],
): ProviderModelsDefinition => {
  return {
    OPTIONS: [
      ...predefined.OPTIONS.map((option) => ({ ...option, isCustom: false })),
      ...custom.map((record) => toCustomProviderModelOption(record, providerLabels)),
    ],
    DEFAULT: predefined.DEFAULT,
    ASSISTANT: { id: provider, ...ASSISTANT_LABELS[provider] },
    EFFORT_LEVELS: [...effortLevels],
  };
};
