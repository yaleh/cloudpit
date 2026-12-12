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
 * This table is the FALLBACK for ONE route: the adapter asks the installed CLI
 * first and only answers this constant when the command is missing, times out,
 * or comes back empty. Every id here is one the live ACP session's
 * `session/set_model` accepts on the GATEWAY route (see `set-model-probe.jsonl`
 * in the evidence directory); the official OAuth route advertises four
 * different tier-suffixed variants and answers the ids below with `-32602
 * Unknown model ID`. The table is therefore route-scoped, not universal:
 * {@link agyStaticCatalogForRoute} answers it for `gateway` only and fails
 * closed (an empty catalog) for `official`, because no official-route capture
 * exists. Listing the ids below on the official route handed the picker (and
 * the resident turn resolver) ids the official session could never select.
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

/**
 * Which ACP authentication route a session runs on.
 *
 * The two routes advertise different catalogs: the gateway route serves
 * {@link AGY_PREDEFINED_MODELS}'s two ids, the official OAuth route serves four
 * tier-suffixed ids and answers the gateway ids with `-32602 Unknown model ID`.
 * A static fallback is only trustworthy for the route it was measured on.
 */
export type AgyModelRoute = 'official' | 'gateway';

/** The reserved id of the implicit Google Official profile (owner: `agy-profile-catalog.ts`). */
const AGY_GOOGLE_OFFICIAL_PROFILE_ID = 'google-official';

/**
 * Derives a session's route from its persisted service profile.
 *
 * A blank/absent profile and the reserved `google-official` id both mean the
 * implicit official OAuth route; every other profile id is a configured
 * gateway. The profile id is the one fact the resident session stores, so this
 * is the single route-derivation point (the driver can also read the launch
 * env, and its `gateway` boolean agrees with this).
 */
export function agyModelRouteForProfile(serviceProfileId: string | null | undefined): AgyModelRoute {
  const id = typeof serviceProfileId === 'string' ? serviceProfileId.trim() : '';
  return id === '' || id === AGY_GOOGLE_OFFICIAL_PROFILE_ID ? 'official' : 'gateway';
}

/**
 * The static catalog a route may fall back to when live discovery fails.
 *
 * The measured table's provenance is the gateway route, so gateway sessions get
 * it and official sessions get an EMPTY catalog: there is no official-route
 * capture, and inventing one (or lending them the gateway ids the official
 * session refuses) is exactly the defect this task fixes. An empty OPTIONS list
 * plus an empty DEFAULT is the fail-closed reading the picker renders as
 * "catalog unavailable".
 */
export function agyStaticCatalogForRoute(route: AgyModelRoute): ProviderModelsDefinition {
  if (route === 'gateway') {
    return AGY_PREDEFINED_MODELS;
  }
  return { OPTIONS: [], DEFAULT: '' };
}

/**
 * Normalizes a requested model id onto the route's static table, or null when
 * that route has no verified static table.
 *
 * A known id is preserved (the session already runs it); an unknown/legacy id
 * resolves to the table's DEFAULT on the gateway route — the measured built-in
 * the live gateway session accepts — and to null on the official route, where
 * handing out that gateway-only default is the `-32602` this task removes. A
 * null answer means "no verified static id": the caller must keep the
 * session's current model rather than select anything.
 */
export function resolveAgyStaticModelId(
  modelId: string,
  route: AgyModelRoute,
): string | null {
  if (route !== 'gateway') {
    return null;
  }
  return AGY_PREDEFINED_MODELS.OPTIONS.some((option) => option.value === modelId)
    ? modelId
    : AGY_PREDEFINED_MODELS.DEFAULT;
}
