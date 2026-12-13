import { api } from '@/shared/api';
import type { LLMProvider, ProviderModelsDefinition, SessionLifecycleMode } from '@/shared/types';

/**
 * Allocates a session through the session gateway — the single place this
 * frontend performs that call.
 *
 * Two entries in this module can stand for "the first thing said in a brand-new
 * conversation": the composer's first send (`useChatComposerState`) and Live
 * Voice's entry (`ChatInterface`). Both need a stable, server-allocated session
 * id before anything can be addressed to the session — an ordinary `chat.send`,
 * or a voice connection whose server-side send-whitelist is keyed by that id —
 * so both must read the same response body and agree on what counts as a
 * failure. Kept as one function rather than duplicated so the two cannot drift.
 *
 * Throws on a non-2xx response and on a 2xx whose body carries no session id:
 * either way nothing was allocated, so there is no id to bind the conversation
 * to. The message is composed into the caller's own user-visible text.
 */
export type CreatedChatSession = {
  /** The server-allocated id the conversation is addressed by from now on. */
  sessionId: string;
  /**
   * The server's own name for the session, trimmed, or `''` when it returned
   * none — the caller decides what a blank name falls back to.
   */
  sessionName: string;
  /**
   * The lifecycle mode the server actually stored, when it reported one. The
   * server decides the mode when the creation states none, so this is the
   * authoritative reading of the row the caller is about to address.
   */
  lifecycleMode?: SessionLifecycleMode;
  /**
   * The model the creation actually stated, after the catalog check — the value
   * the minted row carries (absent when the creation stated none, leaving the
   * server's declared default). A caller whose first turn follows the creation
   * must put THIS on the turn, not the picker's pre-hydration value:
   * `chat.send` records the frame's model on the row, so a different value there
   * would overwrite the row with the very model the catalog refused.
   */
  model?: string;
  /** The upstream provider id stated with {@link model}, or `null` for the bare choice. */
  modelProviderId?: string | null;
};

type ProviderModelsApiResponse = {
  success?: boolean;
  data?: { models?: ProviderModelsDefinition };
};

/**
 * The provider's own catalog, as the app's picker reads it, or `null` when this
 * call cannot know it.
 *
 * The catalog is the same definition the server's `assertSelectableModel`
 * resolves against (`GET /api/providers/:provider/models` and the session
 * gateway both read `providerModelsService.getProviderModels`), so membership
 * here is the server's own membership rather than a second list. A failed read
 * answers `null` — indistinguishable, for this decision, from "not known yet",
 * and both are handled the same way: state no model and let the server apply the
 * default it declares.
 */
const readLaunchModelCatalog = async (
  provider: LLMProvider,
): Promise<ProviderModelsDefinition | null> => {
  try {
    const response = await api.providers.models(provider);
    if (response.ok === false) {
      return null;
    }
    const body = (await response.json()) as ProviderModelsApiResponse;
    const models = body?.success ? body.data?.models : undefined;
    if (!models || !Array.isArray(models.OPTIONS)) {
      return null;
    }
    return models;
  } catch {
    return null;
  }
};

type LaunchModelSelection = { model?: string; modelProviderId?: string | null };

/**
 * The model a creation may state, given the provider's live catalog.
 *
 * `POST /api/providers/sessions` answers an unknown model with `400
 * MODEL_UNKNOWN` before the row exists, so a client-side default that the
 * server's catalog does not carry (the codex fallback the picker paints before
 * hydration, when the account's catalog has drifted from it) would make a
 * brand-new session impossible to create at all. The creation therefore states
 * only a value the same catalog accepts:
 *
 *   * a requested model that IS in the catalog is sent verbatim, with its
 *     upstream provider id;
 *   * a requested model the catalog does not carry is replaced with the
 *     catalog's own `DEFAULT` (the value `pickStoredOrCurrent` reconciles the
 *     picker to, so the display and the stored row name the same model);
 *   * when there is no requested model, or no catalog to check it against, no
 *     model is stated and the server applies the default it declares.
 */
const resolveLaunchModelSelection = (
  requested: LaunchModelSelection,
  catalog: ProviderModelsDefinition | null,
): LaunchModelSelection => {
  const requestedModel = typeof requested.model === 'string' ? requested.model.trim() : '';
  if (!requestedModel) {
    return {};
  }
  if (!catalog) {
    return {};
  }
  if (catalog.OPTIONS.some((option) => option.value === requestedModel)) {
    return { model: requestedModel, modelProviderId: requested.modelProviderId ?? null };
  }
  const fallback = catalog.OPTIONS.some((option) => option.value === catalog.DEFAULT)
    ? catalog.DEFAULT
    : catalog.OPTIONS[0]?.value;
  // The provider id belonged to the requested model; a substituted model cannot
  // keep it (a variant exists only for the model it was recorded with).
  return fallback ? { model: fallback, modelProviderId: null } : {};
};

export async function createChatSession(payload: {
  provider: LLMProvider;
  projectPath: string;
  initialMessage?: unknown;
  /**
   * The composer-level selection the session is created with. Both callers hold
   * it (`currentProviderModel` / `currentProviderEffort` / `permissionMode`) and
   * must pass it: the row is minted here, and a session whose first turn is not a
   * composer send — Live Voice's relayed utterance — never gets a second chance
   * to record one, so its runs would launch as the provider CLI's own default.
   */
  model?: string;
  /**
   * The upstream provider id the model runs under, when the picker stated one.
   * Carried verbatim on the creation so the row records it before the first
   * turn (the id cannot be re-derived from a built-in model's bare value).
   */
  modelProviderId?: string | null;
  effort?: string;
  permissionMode?: string;
  /**
   * The lifecycle mode to create the session with, or absent to let the server
   * apply the provider's declared default. It travels on the creation itself so
   * the row is stored with the mode before any turn exists — the first turn can
   * therefore never run under a mode the caller did not choose.
   */
  lifecycleMode?: SessionLifecycleMode;
}): Promise<CreatedChatSession> {
  // Only a creation that states a model needs the catalog read. Without one the
  // server's own default applies, which is exactly what an unreadable catalog
  // falls back to as well.
  const catalog = typeof payload.model === 'string' && payload.model.trim()
    ? await readLaunchModelCatalog(payload.provider)
    : null;
  const launchSelection = resolveLaunchModelSelection(payload, catalog);
  const response = await api.providers.createSession({
    provider: payload.provider,
    projectPath: payload.projectPath,
    ...(payload.initialMessage === undefined ? {} : { initialMessage: payload.initialMessage }),
    ...(payload.effort === undefined ? {} : { effort: payload.effort }),
    ...(payload.permissionMode === undefined ? {} : { permissionMode: payload.permissionMode }),
    ...(payload.lifecycleMode === undefined ? {} : { lifecycleMode: payload.lifecycleMode }),
    ...launchSelection,
  });
  if (!response.ok) {
    throw new Error(`Failed to create session (${response.status})`);
  }
  const body = await response.json();
  const sessionId = typeof body?.data?.sessionId === 'string' ? body.data.sessionId : '';
  if (!sessionId) {
    throw new Error('no session id returned.');
  }
  const sessionName =
    typeof body?.data?.sessionName === 'string' ? body.data.sessionName.trim() : '';
  const reportedMode = body?.data?.lifecycleMode;
  const lifecycleMode: SessionLifecycleMode | undefined =
    reportedMode === 'per-run' || reportedMode === 'resident' ? reportedMode : undefined;
  return {
    sessionId,
    sessionName,
    ...(lifecycleMode === undefined ? {} : { lifecycleMode }),
    ...(launchSelection.model === undefined ? {} : { model: launchSelection.model }),
    ...(launchSelection.model === undefined
      ? {}
      : { modelProviderId: launchSelection.modelProviderId ?? null }),
  };
}
