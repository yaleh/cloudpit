/**
 * The option rows CodeBuddy's catalog facet serves.
 *
 * Split out of `codebuddy-models.provider.ts` so the facet stays below the
 * architecture ratchet's new-file ceiling. The runtime rows are the CLI's own
 * `availableModels` entries (each carrying a `_meta` block); the configured rows
 * are the user-level `models.json` entries, offered at cold start and deduped
 * against the runtime list.
 */
import type { CodebuddyModelsCatalogReading } from '@/shared/ports/codebuddy-models.port.js';
import type { AnyRecord, ProviderModelOption } from '@/shared/types.js';
import { isRecord, readOptionalString } from '@/shared/utils.js';

export type CodebuddyAvailableModel = {
  modelId: string;
  name: string;
  description?: string;
  /** The per-model `_meta` block (`maxInputTokens`, `effortOptions`, `credits`, …). */
  meta?: AnyRecord;
};

/**
 * Reads one model's `_meta.effortOptions`.
 *
 * The measured 2.190.0/2.191.x shape is an array of `{ value, name }` objects,
 * not an array of strings. A string entry is still accepted because an older
 * capture and a hand-written fixture both used that form; what must not happen
 * is the old behaviour of filtering every object out and reporting "no effort
 * metadata" for a model that advertises a full vocabulary.
 */
const readEffortOptions = (
  meta: AnyRecord | undefined,
): NonNullable<ProviderModelOption['effort']>['values'] => {
  const raw = meta?.effortOptions;
  if (!Array.isArray(raw)) {
    return [];
  }

  const values: NonNullable<ProviderModelOption['effort']>['values'] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    const value = typeof entry === 'string'
      ? entry.trim()
      : isRecord(entry)
        ? (readOptionalString(entry.value) ?? '')
        : '';
    if (value === '' || seen.has(value)) {
      continue;
    }
    seen.add(value);
    const description = isRecord(entry) ? readOptionalString(entry.name) : undefined;
    values.push(description === undefined ? { value } : { value, description });
  }
  return values;
};

const readContextWindow = (meta: AnyRecord | undefined): number | undefined => {
  const maxInputTokens = meta?.maxInputTokens;
  return typeof maxInputTokens === 'number' && Number.isFinite(maxInputTokens)
    ? maxInputTokens
    : undefined;
};

/** The rows a recorded runtime catalog advertises, with their per-model metadata. */
export function buildRuntimeModelOptions(
  models: readonly CodebuddyAvailableModel[],
): ProviderModelOption[] {
  return models.map((model) => {
    const effortValues = readEffortOptions(model.meta);
    return {
      value: model.modelId,
      label: model.name,
      ...(model.description ? { description: model.description } : {}),
      ...(readContextWindow(model.meta) !== undefined
        ? { contextWindow: readContextWindow(model.meta) }
        : {}),
      ...(effortValues.length > 0
        ? { effort: { values: effortValues } }
        : {}),
    };
  });
}

/**
 * The user-level `models.json` entries, offered at cold start and deduped
 * against the runtime list. The runtime advertises a configured entry as
 * `custom-<vendor>:<id>`; the facet MINTS that same form, because the resident
 * driver only forwards a `session/set_model` whose id is on the live advertised
 * catalog. A raw id would be refused and the turn would fall back silently.
 */
export function buildConfiguredModelOptions(
  reading: CodebuddyModelsCatalogReading,
  runtimeModels: readonly CodebuddyAvailableModel[],
): ProviderModelOption[] {
  const configuredId = (model: { id: string; vendor?: string | null }): string =>
    model.vendor ? `custom-${model.vendor}:${model.id}` : model.id;
  const runtimeIds = new Set(runtimeModels.map((model) => model.modelId));
  return reading.models
    .filter((model) => !runtimeIds.has(configuredId(model)))
    .filter((model) => !runtimeIds.has(model.id))
    .filter((model) => ![...runtimeIds].some((runtimeId) => runtimeId.endsWith(`:${model.id}`)))
    .filter((model) => model.url.trim() !== '')
    .map((model) => ({
      value: configuredId(model),
      label: model.name.trim() === '' ? model.id : model.name,
      description: `Custom model from CodeBuddy models.json (${model.id} → ${model.url})`,
      isCustom: true,
      ...(model.maxInputTokens !== undefined ? { contextWindow: model.maxInputTokens } : {}),
    }));
}
