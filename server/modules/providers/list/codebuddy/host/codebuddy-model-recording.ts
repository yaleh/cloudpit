import {
  codebuddyModelFallbackFrame,
  readCodebuddySessionSelection,
} from '@/modules/providers/list/codebuddy/acp/codebuddy-acp-normalize.js';
import {
  readSessionResultId,
  type ResidentSession,
} from '@/modules/providers/list/codebuddy/host/codebuddy-host-session-state.js';
import type { AnyRecord, NormalizedMessage, ProviderRuntimeWriter } from '@/shared/types.js';
import { AppError, isRecord } from '@/shared/utils.js';

/** Records the `models` block a `session/new` or `session/load` reply carries. */
export type CodebuddyModelRecorder = (models: unknown) => void;

/**
 * The resident permission posture: a turn that carries no explicit mode runs on
 * the trusted mode, because a resident process may outlive the page that opened
 * it and nobody would be there to answer an approval. A turn that DOES carry a
 * mode (the composer always does, and a user may pick "Always Ask") is obeyed —
 * that is the difference between a default and an override.
 */
export const CODEBUDDY_RESIDENT_PERMISSION_MODE = 'bypassPermissions';

/**
 * Records what `session/new` or `session/load` said about the conversation.
 *
 * The reply carries the runtime model catalog in its `models` block; the
 * provider wires `recordAvailableModels` to its model facet so a live
 * `session/new` (or the load that restores a conversation) is what populates
 * the model picker. Both verbs answer the same shape, and the last reply wins.
 *
 * The SAME reply is the live session's own selection authority: the advertised
 * model ids are the only ones `session/set_model` may be handed, and the mode
 * it reports is what a same-value turn does not need to re-send. It is adopted
 * here, beside the catalog recording, because both are facts of one reply.
 *
 * `session/load` omits the id; the replay envelope may already have taught us
 * the loaded conversation's id, which is what prompts must address.
 */
export function adoptCodebuddySessionResult(
  session: ResidentSession,
  result: unknown,
  recordAvailableModels: CodebuddyModelRecorder | null,
): string {
  const sessionId = readSessionResultId(result) ?? session.sessionId;
  if (!sessionId) {
    throw new AppError('codebuddy ACP returned no sessionId.', {
      code: 'CODEBUDDY_ACP_NO_SESSION_ID',
      statusCode: 502,
    });
  }
  session.sessionId = sessionId;
  session.loaded = true;
  const models = isRecord(result) ? result.models : undefined;
  if (models !== undefined) {
    recordAvailableModels?.(models);
  }
  const selection = readCodebuddySessionSelection(result);
  if (selection.availableModels !== null) {
    session.availableModels = selection.availableModels;
  }
  if (selection.currentModelId !== null) {
    session.advertisedCurrentModelId = selection.currentModelId;
  }
  if (selection.currentModeId !== null) {
    session.permissionMode = selection.currentModeId;
  }
  return sessionId;
}

/** The ACP request seam the selection application writes through. */
export type CodebuddySelectionRequest = (method: string, params: Record<string, unknown>) => Promise<unknown>;

/** What one turn's selection application did, as the criterion reads it. */
export type CodebuddyTurnSelectionResult = {
  /** The model sent with `set_model`, when the turn changed it. */
  modelSet: string | null;
  /** The mode sent with `set_mode`, when the turn changed it. */
  modeSet: string | null;
  /** The model the turn asked for, when it asked for one. */
  requestedModel: string | null;
  /** The model the turn actually runs on. */
  resolvedModel: string | null;
  /** The visible fallback warning, when the request was unadvertised. */
  fallback: NormalizedMessage | null;
};

const readNonEmptyString = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() !== '' ? value.trim() : null;

/**
 * The model to keep when the requested id is not advertised.
 *
 * Preference order: the model a previous turn already selected, then the model
 * the reply itself reported as current, then the first advertised row. All
 * three are advertised by construction (the first two are checked); only a
 * session that advertises nothing has no answer and leaves the request alone.
 */
function resolveAdvertisedFallback(session: ResidentSession, advertised: string[]): string | null {
  if (session.modelId !== null && advertised.includes(session.modelId)) {
    return session.modelId;
  }
  if (session.advertisedCurrentModelId !== null && advertised.includes(session.advertisedCurrentModelId)) {
    return session.advertisedCurrentModelId;
  }
  return advertised[0] ?? null;
}

/**
 * Applies one turn's model / permission-mode selection to the live ACP session
 * BEFORE its prompt is written.
 *
 * The two verbs have different authority:
 *  · `session/set_mode` validates its whitelist and answers `current_mode_update`,
 *    so the requested mode is handed over verbatim;
 *  · `session/set_model` only echoes any id back, so the live catalog is the
 *    authority: an id the session did not advertise is never sent. The turn runs
 *    on the advertised model the session already holds and the user sees a
 *    `model_fallback` status row carrying what was asked for and what ran.
 *
 * Both verbs are skipped when the session already holds the requested value, so
 * the third turn naming the same model writes nothing (selection is idempotent,
 * not a per-turn echo).
 */
export async function applyCodebuddyTurnSelection(
  request: CodebuddySelectionRequest,
  session: ResidentSession,
  options: AnyRecord,
  writer: ProviderRuntimeWriter | null,
): Promise<CodebuddyTurnSelectionResult> {
  const sessionId = session.sessionId;
  const requestedModel = readNonEmptyString(options.model);
  const requestedMode = readNonEmptyString(options.permissionMode)
    ?? CODEBUDDY_RESIDENT_PERMISSION_MODE;
  const reading: CodebuddyTurnSelectionResult = {
    modelSet: null,
    modeSet: null,
    requestedModel,
    resolvedModel: session.modelId ?? session.advertisedCurrentModelId,
    fallback: null,
  };
  if (!sessionId) {
    return reading;
  }

  if (requestedModel !== null && requestedModel !== session.modelId) {
    const advertised = session.availableModels;
    if (advertised !== null && advertised.some((model) => model.id === requestedModel)) {
      await request('session/set_model', { sessionId, modelId: requestedModel });
      session.modelId = requestedModel;
      reading.modelSet = requestedModel;
      reading.resolvedModel = requestedModel;
    } else if (advertised !== null) {
      // The requested id is not on the live catalog: never hand it to a verb
      // that echoes without validating. Keep (or adopt) an advertised model and
      // tell the user, so the turn cannot silently run on something else.
      const resolved = resolveAdvertisedFallback(session, advertised.map((model) => model.id));
      if (resolved !== null) {
        session.modelId = resolved;
        reading.resolvedModel = resolved;
        reading.fallback = codebuddyModelFallbackFrame({
          sessionId: session.appSessionId,
          requestedModel,
          resolvedModel: resolved,
        });
        writer?.send(reading.fallback);
      }
    }
    // A reply that omitted `models` is an unknown catalog, not permission to
    // send an id the session never advertised; the request is left to the
    // (unmeasured) CLI default rather than validated by an echo.
  }

  if (requestedMode !== session.permissionMode) {
    await request('session/set_mode', { sessionId, modeId: requestedMode });
    session.permissionMode = requestedMode;
    reading.modeSet = requestedMode;
  }

  return reading;
}
