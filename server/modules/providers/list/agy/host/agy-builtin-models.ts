import type { ProviderModelsDefinition } from '@/shared/types.js';

/**
 * The model catalog measured from `agy models` on agy 1.5.28 through the
 * configured gateway service profile (`docs/evidence/agy-models-catalog/`,
 * 2026-12-10).
 *
 * `agy models` prints `Fetching available models...` and then one
 * `modelId<TAB>displayName` per model. The Gemini builtin rows are the two
 * below; every other row is a gateway aggregator model (`qwen*`, `glm-*`,
 * `gpt-*`, `v4*`) that this static table does not need.
 *
 * This table is the FALLBACK: the adapter asks the installed CLI first and only
 * answers this constant when the command is missing, times out, or comes back
 * empty. Every id here is one the live ACP session's `session/set_model`
 * accepts on the same route (see `set-model-probe.jsonl` in the evidence
 * directory); the official OAuth route advertises four different tier-suffixed
 * variants and answers the ids below with `-32602 Unknown model ID`, so the
 * route a session runs on is what decides which list is selectable. Listing the
 * OAuth tier ids here handed the picker ids the gateway session could never
 * select.
 *
 * The constant lives in the `host/` leaf rather than beside the model adapter
 * because the resident host driver needs it (to resolve a legacy/custom model
 * id onto a built-in before `session/set_model`) and `agy/` already imports
 * `agy/host/`. Keeping it here means the import edge only ever points DOWN into
 * the leaf, so it cannot close the `agy <-> agy/host` directory cycle. The model
 * adapter re-exports it, so its public import site is unchanged.
 */
export const AGY_PREDEFINED_MODELS: ProviderModelsDefinition = {
  OPTIONS: [
    { value: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen (Medium)' },
    { value: 'gemini-4-neon', label: 'Gemini 4 Neon (High)' },
  ],
  DEFAULT: 'gemini-4-hydrogen',
};
