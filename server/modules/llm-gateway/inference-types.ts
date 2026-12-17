/**
 * The vocabulary of the shared inference layer (v2): one provider, two fixed profiles,
 * the one client interface every feature calls.
 *
 * This file is declaration-only. The behaviour lives on `InferenceProfile`,
 * `InferenceSettingsReader`, `GatewayInferenceClient` and `InferenceBudgetGuard`, so a
 * feature depends on a name here and an object there — never on a settings bag.
 *
 * CAPABILITIES ARE DERIVED, NOT CONFIGURED. The old document carried a `capabilities`
 * block the operator could edit; v2 drops it. A profile's structured-output behaviour and
 * its decoding ceilings follow from the provider's protocol, so a document cannot claim a
 * capability the transport does not implement.
 */
import type { ApiCredential } from './llm-credential.js';

/** The wire dialects the gateway already speaks. A third would be a new strategy. */
export type InferenceProtocol = 'anthropic' | 'openai';

/** How the credential travels; the empty string means "the protocol's default". */
export type InferenceAuthScheme = '' | 'x-api-key' | 'bearer';

/** How a profile can ask the upstream for machine-readable output. */
export type StructuredOutputMode = 'json-schema' | 'json-mode' | 'prompt-only';

/** What a profile can do, derived from its protocol and checked BEFORE an upstream call. */
export type InferenceCapabilities = {
  structuredOutput: StructuredOutputMode;
  maxContextTokens: number;
  maxOutputTokens: number;
  longInput: boolean;
};

/** Per-profile call and token budget. Enforced by `InferenceBudgetGuard`. */
export type InferenceBudgetPolicy = {
  callsPerMinute: number;
  callsPerDay: number;
  /** Present only on profiles that declare a per-run ceiling (the report profile). */
  maxOutputTokensPerRun?: number;
};

/** Feature-level overrides: a model name, a decoding knob, never a gateway copy. */
export type InferenceProfileOverrides = {
  model?: string;
  maxOutputTokens?: number;
  temperature?: number;
  timeoutMs?: number;
  budget?: Partial<InferenceBudgetPolicy>;
};

/** One completion request. `responseFormat` is a hint the capability layer resolves. */
export type InferenceRequest = {
  system: string;
  user: string;
  /** `text` means "no structured-output expectation". */
  responseFormat?: 'text' | 'json' | 'json-schema';
  maxOutputTokens?: number;
  temperature?: number;
  /** The logical run a per-run token ceiling is counted against. */
  runId?: string;
  /** Provenance metadata carried through to the caller, never sent upstream. */
  promptVersion?: string;
  schemaVersion?: string;
};

/** What a completed call reports about itself. */
export type InferenceProvenance = {
  profileId: string;
  protocol: InferenceProtocol;
  model: string;
  promptVersion: string | null;
  schemaVersion: string | null;
};

/** One completion: the answer plus whatever the upstream reported. */
export type InferenceCompletion = {
  text: string;
  inputTokens: number | null;
  outputTokens: number | null;
  stopReason: string | null;
  truncated: boolean;
  provenance: InferenceProvenance;
};

/** The immutable fields a reader validates before it builds a profile. */
export type InferenceProfileFields = {
  id: string;
  protocol: InferenceProtocol;
  baseUrl: string;
  model: string;
  authScheme: InferenceAuthScheme;
  timeoutMs: number;
  maxOutputTokens: number;
  temperature: number;
  budget: InferenceBudgetPolicy;
  /** The report profile's batch plan; absent on `default`. */
  batchSize?: number;
  /** The report profile's section cap; absent on `default`. */
  maxSectionChars?: number;
};

/**
 * The read-only view of a resolved profile a feature needs. `InferenceProfile` implements it;
 * naming the view here keeps this declaration-only file free of an import cycle.
 */
export type InferenceProfileView = {
  readonly id: string;
  readonly protocol: InferenceProtocol;
  readonly model: string;
  readonly maxOutputTokens: number;
  readonly temperature: number;
  readonly capabilities: InferenceCapabilities;
  /** The report profile's batch plan; absent on `default`. */
  readonly batchSize?: number;
  /** The report profile's section cap; absent on `default`. */
  readonly maxSectionChars?: number;
  toProvenance(meta?: { promptVersion?: string | null; schemaVersion?: string | null }): InferenceProvenance;
};

/**
 * The feature-facing seam. A feature resolves a profile and completes through it;
 * it never builds a `LlmClientConfig` or reads a settings file itself.
 */
export interface InferenceClient {
  /** Resolve a profile id, applying feature overrides to the returned value object. */
  resolve(profileId: string, overrides?: InferenceProfileOverrides): InferenceProfileView;
  /** Check capabilities and budget, send one completion, report provenance. */
  complete(
    profileId: string,
    request: InferenceRequest,
    overrides?: InferenceProfileOverrides,
  ): Promise<InferenceCompletion>;
}

/** The opaque credential a resolved profile carries; exported for constructor typing. */
export type InferenceCredential = ApiCredential;
