/**
 * The wire shapes and the write vocabulary of Settings → Inference.
 *
 * Declaration-only (plus the fixed field vocabularies a request is checked against): the
 * behaviour lives in `inference-settings.profiles.ts` (readings + document building),
 * `inference-settings.service.ts` (the operations) and `inference-settings.secrets.ts` (bytes).
 */
import type { GatewayInferenceClientOptions } from './inference-client.js';
import type { InferenceErrorCode } from './inference-errors.js';
import type {
  InferenceAuthScheme,
  InferenceBudgetPolicy,
  InferenceCapabilities,
  InferenceProtocol,
} from './inference-types.js';

/** One profile as the panel reads it: its fields plus only the credential's STATE. */
export type InferenceProfileReading = {
  id: string;
  protocol: InferenceProtocol;
  baseUrl: string;
  model: string;
  authScheme: InferenceAuthScheme;
  apiKeyFile: string;
  apiKeyVar: string;
  timeoutMs: number;
  maxOutputTokens: number;
  temperature: number;
  budget: InferenceBudgetPolicy;
  capabilities: InferenceCapabilities;
  credential: { set: boolean; masked: string };
};

/** The legacy reply-suggestions gateway as a reading; `profile` is set only when usable. */
export type InferenceLegacyReading = {
  present: boolean;
  complete: boolean;
  problems: string[];
  profile: InferenceProfileReading | null;
};

/** The document reading: which source is in effect and the revision a save must echo. */
export type InferenceSettingsReading = {
  source: 'file' | 'legacy' | 'none';
  revision: string;
  profiles: InferenceProfileReading[];
  warnings: string[];
  legacy: InferenceLegacyReading | null;
};

/** A draft: nothing is written until the caller PUTs these profiles back. */
export type InferenceDraftReading = {
  source: 'defaults' | 'legacy';
  profiles: InferenceProfileReading[];
  warnings: string[];
};

/** The result of one small completion; a failure carries a stable code, never a path. */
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

/** Everything the service reads; each collaborator is injectable for a criterion. */
export type InferenceSettingsServiceOptions = {
  env?: NodeJS.ProcessEnv;
  homeDir?: string;
  /** An explicitly named document; `undefined` = env-or-default. */
  settingsPath?: string;
  /** The reply-suggestions file to fall back to; `undefined` resolves the shipped path. */
  legacySettingsPath?: string | null;
  /** The one completion transport seam; defaults to the real gateway client. */
  complete?: GatewayInferenceClientOptions['complete'];
  fetchImpl?: typeof fetch;
};

/** The service the routes call. */
export type InferenceSettingsService = {
  read(): InferenceSettingsReading;
  write(input: { body: unknown; headerRevision?: string }): Promise<InferenceSettingsReading>;
  initialDraft(input: { body: unknown }): InferenceDraftReading;
  test(input: { body: unknown }): Promise<InferenceTestReading>;
};

/** The document fields a draft may carry; anything else is refused rather than ignored. */
export const PROFILE_FIELDS = [
  'protocol', 'baseUrl', 'model', 'authScheme', 'apiKeyFile', 'apiKeyVar',
  'timeoutMs', 'maxOutputTokens', 'temperature', 'budget', 'capabilities',
] as const;

/** The top-level keys a profile draft may carry (`credential` is a read-only echo). */
export const PROFILE_WRITE_FIELDS = ['id', ...PROFILE_FIELDS, 'secret', 'credential'] as const;

/** The keys of a `budget` object. */
export const BUDGET_FIELDS = ['callsPerMinute', 'callsPerDay', 'maxOutputTokensPerRun'] as const;

/** The keys of a `capabilities` object. */
export const CAPABILITY_FIELDS = ['structuredOutput', 'maxContextTokens', 'maxOutputTokens', 'longInput'] as const;

/** The one small completion `/test` asks for; deliberately tiny and cheap. */
export const INFERENCE_TEST_REQUEST = {
  system: 'You are a connection probe.',
  user: 'Reply with the single word OK.',
  maxOutputTokens: 8,
};
