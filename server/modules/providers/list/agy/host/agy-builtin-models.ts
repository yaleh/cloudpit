import type { ProviderModelsDefinition } from '@/shared/types.js';

/**
 * The model catalog measured from `agy models` on agy 1.5.25
 * (`docs/proposals/agy-provider-integration.md` §1).
 *
 * `agy models` prints `Fetching available models...` and then one
 * `modelId<TAB>displayName` per model. The four entries below are that reading,
 * and they are the FALLBACK: the adapter asks the installed CLI first and only
 * answers this constant when the command is missing, times out, or comes back
 * empty. A different account tier returns a different list, which is why the
 * CLI is the source.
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
    { value: 'gemini-4-hydrogen-high', label: 'Gemini 4 Hydrogen (High)' },
    { value: 'gemini-4-hydrogen-xhigh', label: 'Gemini 4 Hydrogen (XHigh)' },
    { value: 'gemini-4-hydrogen-medium', label: 'Gemini 4 Hydrogen (Medium)' },
    { value: 'gemini-4-hydrogen-low', label: 'Gemini 4 Hydrogen (Low)' },
  ],
  DEFAULT: 'gemini-4-hydrogen-high',
};
