/**
 * The session-selection wire readings `useChatProviderState` needs: the
 * active-model answer, the selection the composer holds, and the readers that
 * turn one into the other.
 *
 * Extracted from the hook (a file inside the oversize baseline) so the
 * restore-time provenance field did not have to grow it past its pinned line
 * count. Nothing here decides anything: the hook still owns when a selection is
 * read, carried across a write, or dropped.
 */
import type { LLMProvider, PermissionMode, SessionPermissionModeSource } from '@/shared/types';

/** The active-model endpoint's answer, as the composer's selection load reads it. */
export type SessionSelectionApiResponse = {
  success?: boolean;
  data?: {
    provider?: LLMProvider;
    sessionId?: string | null;
    model?: string | null;
    effort?: string | null;
    /**
     * The permission mode the session last sent a message with, or null when
     * no message has carried one yet. Unlike the model there is no client-side
     * fallback: a null here means "provider default", not "the user's pick".
     */
    permissionMode?: string | null;
    /**
     * Where `permissionMode` came from, or absent/null when no mode (or no
     * provenance) was recorded. An absent or unknown value is "unknown origin",
     * never inferred as `explicit`: a legacy row must not be replayed as a user
     * choice. Mirrored by hand — `wireContractTypeSync` reads the field name on
     * both ends.
     */
    modeSource?: string | null;
    /**
     * The upstream provider the session's model is bound to (a Codex
     * `model_providers.<id>` id, recorded by the session's first send). Absent or
     * null means no binding was recorded — the run inherits the provider's own
     * default — which is not the same answer as "the default provider".
     */
    modelProviderId?: string | null;
    /** The agy service profile the model was selected under (never the Codex provider column). */
    serviceProfileId?: string | null;
    /** The label of that profile, so the composer can move its selection without a reload. */
    profileLabel?: string | null;
    /**
     * `session` and `provider` are real answers for this session; `default`
     * means the backend had nothing recorded and returned the catalog default,
     * which the composer replaces with the user's per-provider selection.
     */
    source?: 'session' | 'provider' | 'default';
  };
  error?: {
    code?: string;
    message?: string;
  };
};

/** One session's model/effort/permission selection, as the composer holds it. */
export type SessionProviderSelection = {
  provider: LLMProvider;
  sessionId: string;
  model: string | null;
  effort: string | null;
  permissionMode: PermissionMode | null;
  /**
   * Provenance of `permissionMode`: `explicit` when the user chose it on a send,
   * `inherited`/`legacy` when a launch or a pre-provenance row recorded it, and
   * null when the server stated none. Read verbatim, never inferred.
   */
  modeSource: SessionPermissionModeSource | null;
  /** The upstream provider the open session's model runs under, or null when none was recorded. */
  modelProviderId: string | null;
};

/** Reads a recorded mode out of an API answer, rejecting anything unusable. */
export const readRecordedPermissionMode = (value: unknown): PermissionMode | null => (
  typeof value === 'string' && value.trim() ? value.trim() as PermissionMode : null
);

/**
 * Reads a mode's provenance out of an API answer. An absent or unknown spelling
 * is null ("no provenance stated"), which the restore notice treats as the
 * pre-column behaviour — it never guesses `explicit`.
 */
export const readSessionPermissionModeSource = (value: unknown): SessionPermissionModeSource | null => (
  value === 'explicit' || value === 'inherited' || value === 'legacy' ? value : null
);

/** The key a selection is stored under: software provider plus session id. */
export const getSessionSelectionKey = (provider: LLMProvider, sessionId: string): string => (
  `${provider}:${sessionId}`
);

/**
 * Carries a selection's permission-mode provenance across a model/effort write.
 *
 * Those writes do not read the mode again, so the same session's remembered
 * source must ride along; an unrelated session starts from the answer's own
 * value (or null).
 */
export const readCarriedModeSource = (
  current: SessionProviderSelection | null,
  provider: LLMProvider,
  sessionId: string,
  fallback: SessionPermissionModeSource | null,
): SessionPermissionModeSource | null => (
  current?.provider === provider && current.sessionId === sessionId ? current.modeSource : fallback
);
