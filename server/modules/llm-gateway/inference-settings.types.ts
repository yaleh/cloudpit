/**
 * The wire shapes and the write vocabulary of Settings → Inference (v2).
 *
 * Declaration-only (plus the fixed field vocabularies a request is checked against): the
 * behaviour lives in `inference-settings.profiles.ts` (readings + document validation),
 * `inference-profile-registry.ts` (resolution and the token gate),
 * `inference-settings.service.ts` (the operations) and `inference-settings.secrets.ts` (bytes).
 *
 * THE SINGLE PROVIDER. One `{ protocol, baseUrl }` serves every feature; a second gateway is
 * no longer expressible, so the document cannot disagree with itself about where calls go.
 * THE TWO FIXED PROFILES. `default` and `task-history` are the whole set; there is no
 * create/delete/rename/draft operation and an unknown id is a stable `profile-not-found`.
 */
import type { InferenceErrorCode } from './inference-errors.js';
import type { InferenceBudgetPolicy, InferenceProtocol } from './inference-types.js';
import type { LlmCompletion, LlmCompletionRequest } from './llm-protocols.js';

/** The only profile ids a v2 document may declare, in the order a reading presents them. */
export const INFERENCE_PROFILE_IDS = ['default', 'task-history'] as const;

/** One of the two fixed profile ids. */
export type InferenceProfileId = (typeof INFERENCE_PROFILE_IDS)[number];

/** The one provider every completion goes through. */
export type InferenceProvider = {
  protocol: InferenceProtocol;
  baseUrl: string;
};

/** One profile as the document stores it: decoding knobs and the feature's batch plan. */
export type InferenceProfileSettings = {
  model: string;
  timeoutMs: number;
  maxOutputTokens: number;
  temperature: number;
  budget: InferenceBudgetPolicy;
  /** The report profile's batch plan; absent on `default`. */
  batchSize?: number;
  /** The report profile's section cap; absent on `default`. */
  maxSectionChars?: number;
};

/** The document reading: one provider, the two fixed profiles, and the revision a save echoes. */
export type InferenceSettingsReading = {
  revision: string;
  provider: InferenceProvider;
  profiles: Record<InferenceProfileId, InferenceProfileSettings>;
  /** The credential's STATE only: the value never appears in a reading. */
  tokenSet: boolean;
  warnings: string[];
};

/** The result of one small completion; a failure carries a stable code, never a path or a token. */
export type InferenceTestReading =
  | {
    ok: true;
    profileId: string;
    protocol: InferenceProtocol;
    model: string;
    latencyMs: number;
    stopReason: string | null;
    usage: { inputTokens: number | null; outputTokens: number | null };
    text: string;
  }
  | { ok: false; profileId: string | null; latencyMs: number; code: InferenceErrorCode; message: string };

/** The one completion seam the settings service and the client accept (a criterion injects it). */
export type InferenceCompletionSeam = (
  request: LlmCompletionRequest,
  dependencies?: { fetchImpl?: typeof fetch },
) => Promise<LlmCompletion>;

/** Everything the service reads; each collaborator is injectable for a criterion. */
export type InferenceSettingsServiceOptions = {
  env?: NodeJS.ProcessEnv;
  homeDir?: string;
  /** An explicitly named document; `undefined` = env-or-default. */
  settingsPath?: string;
  /** An explicitly named token file; `undefined` = the fixed `~/.config/cloudpit` one. */
  tokenPath?: string;
  /** The one completion transport seam; defaults to the real gateway client. */
  complete?: InferenceCompletionSeam;
  fetchImpl?: typeof fetch;
};

/** The service the routes call. There is no draft, no CRUD and no legacy import. */
export type InferenceSettingsService = {
  read(): InferenceSettingsReading;
  write(input: { body: unknown; headerRevision?: string }): Promise<InferenceSettingsReading>;
  test(input: { body: unknown }): Promise<InferenceTestReading>;
};

/** The keys a provider save may carry; anything else is refused rather than ignored. */
export const PROVIDER_FIELDS = ['protocol', 'baseUrl'] as const;

/** The keys a `default` profile save may carry. */
export const DEFAULT_PROFILE_FIELDS = ['model', 'timeoutMs', 'maxOutputTokens', 'temperature', 'budget'] as const;

/** The keys a `task-history` profile save may carry (the batch plan is its own). */
export const TASK_HISTORY_PROFILE_FIELDS = [
  ...DEFAULT_PROFILE_FIELDS,
  'batchSize',
  'maxSectionChars',
] as const;

/** The keys of a `budget` object. */
export const BUDGET_FIELDS = ['callsPerMinute', 'callsPerDay', 'maxOutputTokensPerRun'] as const;

/** The one small completion `/test` asks for; deliberately tiny and cheap. */
export const INFERENCE_TEST_REQUEST = {
  system: 'You are a connection probe.',
  user: 'Reply with the single word OK.',
  // Some reasoning-capable OpenAI-compatible gateways spend several tokens internally before
  // emitting visible text; eight tokens can end with finish_reason=length and content=null.
  maxOutputTokens: 64,
};
