/**
 * The v2 wire shapes and the one-shot deep-link channel behind Settings → Inference.
 *
 * ONE PROVIDER, TWO FIXED PROFILES. The server document (`inference-settings/v2`) carries a
 * single `{ protocol, baseUrl }` and exactly `default` (reply suggestions) and `task-history`
 * (the report). The panel never invents a third id, never creates or renames one, and never
 * reads a key file: the access token is a write-only state reported as `tokenSet`.
 *
 * Declaration-only: the editable draft projection and validation live in
 * `inferenceProfileDraft.ts`, the HTTP calls in `inferenceProfileApi.ts`, the state machine in
 * `inferenceSettingsController.ts`. Keeping the four apart keeps every file under the
 * repository's line ceiling.
 */

/** The two routes the panel calls; named here rather than in the oversize shared API client. */
export const INFERENCE_SETTINGS_ROUTE = '/api/settings/inference';
export const INFERENCE_TEST_ROUTE = '/api/settings/inference/test';

/** The one-shot deep-link channel the report panel writes before opening Settings. */
export const INFERENCE_FOCUS_STORAGE_KEY = 'cloudpit.inference.focus-profile';

/** The only protocols the v2 document accepts. */
export type InferenceProtocol = 'anthropic' | 'openai';

/** The only profile ids the document declares, in presentation order. */
export const INFERENCE_PROFILE_IDS = ['default', 'task-history'] as const;
export type InferenceProfileId = (typeof INFERENCE_PROFILE_IDS)[number];

export type InferenceBudget = {
  callsPerMinute: number;
  callsPerDay: number;
  maxOutputTokensPerRun?: number;
};

/** One fixed profile as the server stores it (no token, no key path, no capabilities). */
export type InferenceProfileSettings = {
  model: string;
  timeoutMs: number;
  maxOutputTokens: number;
  temperature: number;
  budget: InferenceBudget;
  /** The report profile's batch plan; absent on `default`. */
  batchSize?: number;
  /** The report profile's section cap; absent on `default`. */
  maxSectionChars?: number;
};

export type InferenceProviderSettings = {
  protocol: InferenceProtocol;
  baseUrl: string;
};

/** `GET /api/settings/inference` and the answer a `PUT` returns. */
export type InferenceSettingsReading = {
  revision: string;
  provider: InferenceProviderSettings;
  profiles: Record<InferenceProfileId, InferenceProfileSettings>;
  /** The credential's STATE only: the value never appears in a reading. */
  tokenSet: boolean;
  warnings: string[];
};

/** One small completion's result; a failure carries a stable code, never a path or a token. */
export type InferenceTestReading =
  | {
    ok: true;
    profileId: string;
    protocol: string;
    model: string;
    latencyMs: number;
    stopReason: string | null;
    usage: { inputTokens: number | null; outputTokens: number | null };
    text: string;
  }
  | { ok: false; profileId: string | null; latencyMs: number; code: string; message: string };

/** One of the three cards. The report panel's deep link names the task-history card. */
export type InferenceCardId = 'provider' | 'reply-suggestions' | 'task-history';

/** The card the report panel's `profile-unconfigured` action focuses. */
export const INFERENCE_DEEP_LINK_CARD: InferenceCardId = 'task-history';

export type InferenceSettingsError = {
  kind: 'load' | 'save' | 'conflict' | 'test';
  code: string | null;
  message: string;
};

/** The document on disk is `file`; a revision of `missing` is the unconfigured empty state. */
export function inferenceSource(reading: InferenceSettingsReading): 'file' | 'none' {
  return reading.revision === 'missing' ? 'none' : 'file';
}

/**
 * Reads the report panel's deep-link intent. Deliberately NON-destructive: React's development
 * StrictMode mounts the tab twice, and a read that removed the key would leave the second mount
 * with no intent. The tab clears it once the load has applied it.
 */
export function readFocusCard(): InferenceCardId | null {
  if (typeof window === 'undefined') return null;
  try {
    const value = window.sessionStorage.getItem(INFERENCE_FOCUS_STORAGE_KEY);
    return value === INFERENCE_DEEP_LINK_CARD ? INFERENCE_DEEP_LINK_CARD : null;
  } catch {
    return null;
  }
}

export function clearFocusCard(): void {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.removeItem(INFERENCE_FOCUS_STORAGE_KEY);
  } catch {
    // Nothing to clear when storage is unavailable.
  }
}
