/**
 * Resolves the model id one agy turn should run on against the LIVE ACP
 * session's own `models.availableModels` list.
 *
 * WHY THIS IS A SEPARATE LEAF. The resident ACP server advertises the model ids
 * it will accept in the same `session/new` / `session/load` reply that names
 * the conversation, and answers `-32602 Unknown model ID` to
 * `session/set_model` for anything else. The old dispatch path discarded that
 * list and passed the persisted model id straight through, so a gateway catalog
 * that had renamed or removed a row killed the turn before any prompt. This leaf
 * makes the advertised list the authority: a requested id is selected only when
 * the live session advertises it, an unadvertised id falls back to the session's
 * already-running model (a visible `model_fallback` frame), and a session with
 * no valid model at all answers a visible `kind: 'error'`.
 *
 * It is pure — no process, no connection, no driver — so both the dispatch path
 * and the live reconfigure path share one decision, and a criterion can exercise
 * it directly.
 */
import type { AgyAdvertisedModel } from '@/modules/providers/list/agy/host/resident/agy-resident-state.js';
import type { NormalizedMessage } from '@/shared/types.js';
import { createNormalizedMessage } from '@/shared/utils.js';

/** Stable code for "neither the requested nor the current model is advertised". */
export const AGY_MODEL_NOT_ADVERTISED = 'AGY_MODEL_NOT_ADVERTISED';

/** Stable code for "the advertised model could not be selected". */
export const AGY_MODEL_SET_FAILED = 'AGY_MODEL_SET_FAILED';

/** Which ACP authentication route the session runs on. */
export type AgyTurnModelRoute = 'official' | 'gateway';

/**
 * What a turn should do with its model:
 *
 *  · `no-change` — the requested id is absent or already current; no verb runs.
 *  · `set`       — select `modelId` with `session/set_model`; `fallback` marks a
 *                  substitution (the resolved built-in differs from the request).
 *  · `fallback`  — the requested id is unadvertised but the session already runs
 *                  an advertised model: keep it, warn, and prompt without a verb.
 *  · `error`     — no advertised model can run the turn; report and do not prompt.
 */
export type AgyTurnModelResolution =
  | { action: 'no-change' }
  | { action: 'set'; modelId: string; requestedModel: string; fallback: boolean }
  | { action: 'fallback'; modelId: string; requestedModel: string }
  | { action: 'error'; code: string; requestedModel: string; supportedModels: string[] };

/**
 * The repair a `fallback` asks the composition root to perform.
 *
 * The driver does not own the session row, so it states the fact it measured —
 * which model the turn actually ran on, and under which already-bound profile —
 * and the injected recorder decides whether the row may be rewritten.
 */
export type AgyResolvedModelFallback = {
  appSessionId: string;
  requestedModel: string;
  resolvedModel: string;
  serviceProfileId: string | null;
  reason: 'not-advertised';
};

export type AgyTurnModelResolutionInput = {
  /** The model the turn asked for, or null when the session's default stands. */
  requestedModel: string | null;
  /** The model the live ACP session currently runs. */
  currentModelId: string | null;
  /** The ids the live session advertised, or null when the reply omitted the field. */
  advertisedModels: ReadonlyArray<AgyAdvertisedModel> | null;
  /** Which authentication route; only meaningful when nothing was advertised. */
  route: AgyTurnModelRoute;
  /**
   * The official built-in the request resolves to; ignored on the gateway route.
   *
   * Null means there is NO route-verified static id (the official OAuth route
   * has no measured static catalog). In that case the turn must not select
   * anything: an unverified id is exactly what `session/set_model` answers
   * `-32602 Unknown model ID` for.
   */
  builtinFallback: string | null;
};

/**
 * Normalizes the ACP `availableModels` array: trims ids, drops blank and
 * duplicate entries, keeps the first name seen. A missing field answers null (the
 * list is unknown, not empty); an empty array answers `[]` (the session
 * advertises nothing).
 */
export function normalizeAgyAdvertisedModels(
  raw: ReadonlyArray<{ modelId?: unknown; name?: unknown }> | null | undefined,
): AgyAdvertisedModel[] | null {
  if (!Array.isArray(raw)) {
    return null;
  }
  const seen = new Set<string>();
  const models: AgyAdvertisedModel[] = [];
  for (const entry of raw) {
    const id = typeof entry?.modelId === 'string' ? entry.modelId.trim() : '';
    if (id === '' || seen.has(id)) {
      continue;
    }
    seen.add(id);
    const name = typeof entry?.name === 'string' && entry.name.trim() !== ''
      ? entry.name.trim()
      : undefined;
    models.push(name === undefined ? { id } : { id, name });
  }
  return models;
}

/**
 * Decides how one turn's model request meets the live advertised list.
 *
 * The advertised list, when present, is the whole authority for both routes: a
 * requested id that is not on it is never selected, and a session whose current
 * model is also absent cannot run the turn. Only when the reply omitted the list
 * does the route matter — the official route keeps its built-in fallback WHEN
 * one was measured for that route, while a gateway route (and an official route
 * with no verified static table, signalled by a null `builtinFallback`) refuses
 * to pass an unvalidated id through and keeps whatever model the session already
 * runs.
 */
export function resolveAgyTurnModel(input: AgyTurnModelResolutionInput): AgyTurnModelResolution {
  const { requestedModel, currentModelId, advertisedModels, route, builtinFallback } = input;
  if (!requestedModel) {
    return { action: 'no-change' };
  }
  if (advertisedModels !== null) {
    const advertised = new Set(advertisedModels.map((model) => model.id));
    if (advertised.has(requestedModel)) {
      return requestedModel === currentModelId
        ? { action: 'no-change' }
        : { action: 'set', modelId: requestedModel, requestedModel, fallback: false };
    }
    if (currentModelId !== null && advertised.has(currentModelId)) {
      return { action: 'fallback', modelId: currentModelId, requestedModel };
    }
    return {
      action: 'error',
      code: AGY_MODEL_NOT_ADVERTISED,
      requestedModel,
      supportedModels: [...advertised],
    };
  }
  if (route === 'official' && builtinFallback !== null) {
    if (builtinFallback === requestedModel) {
      return requestedModel === currentModelId
        ? { action: 'no-change' }
        : { action: 'set', modelId: builtinFallback, requestedModel, fallback: false };
    }
    return { action: 'set', modelId: builtinFallback, requestedModel, fallback: true };
  }
  // No advertised list and no route-verified static id: there is nothing to
  // validate the requested id against, so never pass it through — keep the
  // session's current model. (The gateway route always lands here; the official
  // route lands here when its static table is absent, which is the fail-closed
  // arm that stops an unverified id reaching `session/set_model`.)
  if (requestedModel === currentModelId) {
    return { action: 'no-change' };
  }
  if (currentModelId !== null) {
    return { action: 'fallback', modelId: currentModelId, requestedModel };
  }
  return { action: 'error', code: AGY_MODEL_NOT_ADVERTISED, requestedModel, supportedModels: [] };
}

/** The visible warning a substituted/fallback model rides. */
export function agyModelFallbackFrame(input: {
  requestedModel: string;
  resolvedModel: string;
  serviceProfileId: string | null;
}): NormalizedMessage {
  return createNormalizedMessage({
    kind: 'status',
    status: 'model_fallback',
    provider: 'agy',
    sessionId: null,
    content: `Model "${input.requestedModel}" is not advertised by the live agy ACP session; using "${input.resolvedModel}".`,
    requestedModel: input.requestedModel,
    resolvedModel: input.resolvedModel,
    serviceProfileId: input.serviceProfileId,
  });
}

/** The visible error a turn with no runnable model settles on. */
export function agyModelErrorFrame(input: {
  sessionId: string;
  code: string;
  requestedModel: string;
  supportedModels: string[];
  serviceProfileId: string | null;
}): NormalizedMessage {
  const supported = input.supportedModels.length > 0 ? input.supportedModels.join(', ') : '(none)';
  return createNormalizedMessage({
    kind: 'error',
    provider: 'agy',
    sessionId: input.sessionId,
    content: `Model "${input.requestedModel}" is not advertised by the live agy ACP session and no advertised current model is available; supported models: [${supported}].`,
    code: input.code,
    requestedModel: input.requestedModel,
    supportedModels: input.supportedModels,
    serviceProfileId: input.serviceProfileId,
  });
}
