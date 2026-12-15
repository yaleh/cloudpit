/**
 * The wire shapes and the one-shot deep-link channel behind Settings → Inference.
 *
 * Declaration-only: the editable draft projection and validation live in
 * `inferenceProfileDraft.ts`, the effects and state in `useInferenceProfiles.ts`. Keeping the
 * three apart keeps every new file under the repository's line ceiling.
 */

/** The three routes the panel calls; named here rather than in the oversize shared API client. */
export const INFERENCE_SETTINGS_ROUTE = '/api/settings/inference';
export const INFERENCE_DRAFT_ROUTE = '/api/settings/inference/initial-draft';
export const INFERENCE_TEST_ROUTE = '/api/settings/inference/test';

/** The one-shot deep-link channel the report panel writes before opening Settings. */
export const INFERENCE_FOCUS_STORAGE_KEY = 'cloudpit.inference.focus-profile';

export type InferenceProfileReading = {
  id: string;
  protocol: 'anthropic' | 'openai';
  baseUrl: string;
  model: string;
  authScheme: '' | 'x-api-key' | 'bearer';
  apiKeyFile: string;
  apiKeyVar: string;
  timeoutMs: number;
  maxOutputTokens: number;
  temperature: number;
  budget: { callsPerMinute: number; callsPerDay: number; maxOutputTokensPerRun: number };
  capabilities: {
    structuredOutput: 'json-schema' | 'json-mode' | 'prompt-only';
    maxContextTokens: number;
    maxOutputTokens: number;
    longInput: boolean;
  };
  credential: { set: boolean; masked: string };
};

export type InferenceSettingsReading = {
  source: 'file' | 'legacy' | 'none';
  revision: string;
  profiles: InferenceProfileReading[];
  warnings: string[];
  legacy: {
    present: boolean;
    complete: boolean;
    problems: string[];
    profile: InferenceProfileReading | null;
  } | null;
};

export type InferenceDraftReading = {
  source: 'defaults' | 'legacy';
  profiles: InferenceProfileReading[];
  warnings: string[];
};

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

/** One editable profile: the reading plus the write-only secret field (always blank on load). */
export type InferenceProfileDraft = InferenceProfileReading & { secret: string };

/** The visible features that read a profile, named by the profile id they require. */
export type InferenceFeature = 'reply-suggestions' | 'task-history-report';

export function usedByFor(id: string): InferenceFeature[] {
  const users: InferenceFeature[] = [];
  if (id === 'default') users.push('reply-suggestions');
  if (id === 'task-history') users.push('task-history-report');
  return users;
}

export type InferenceProfilesError = {
  kind: 'load' | 'draft' | 'save' | 'conflict' | 'test';
  code: string | null;
  message: string;
};

/** The hook's public result; declared beside the data shapes so the hook file stays state-only. */
export type InferenceProfilesResult = {
  reading: InferenceSettingsReading | null;
  drafts: InferenceProfileDraft[];
  status: 'idle' | 'loading' | 'drafting' | 'saving' | 'testing';
  error: InferenceProfilesError | null;
  fieldErrors: Record<string, string>;
  dirty: boolean;
  /** The profile whose row is expanded into an editor; only used once a document exists. */
  editingId: string | null;
  testResult: InferenceTestReading | null;
  load: () => Promise<void>;
  setEditing: (id: string | null) => void;
  startDraft: (source: 'defaults' | 'legacy') => Promise<void>;
  addProfile: () => void;
  updateDraft: (id: string, patch: Partial<InferenceProfileDraft>) => void;
  removeDraft: (id: string) => void;
  validate: (id?: string) => Record<string, string>;
  save: () => Promise<void>;
  testProfile: (id: string) => Promise<void>;
};

/**
 * Reads the report panel's deep-link intent. Deliberately NON-destructive: React's development
 * StrictMode mounts the tab twice, and a read that removed the key would leave the second mount
 * with no intent. The tab clears it once the load has applied it.
 */
export function readFocusProfile(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.sessionStorage.getItem(INFERENCE_FOCUS_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function clearFocusProfile(): void {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.removeItem(INFERENCE_FOCUS_STORAGE_KEY);
  } catch {
    // Nothing to clear when storage is unavailable.
  }
}
