/**
 * `InferenceProfile` — the immutable value object one of the two fixed profiles resolves to.
 *
 * WHY A CLASS. A profile is a decision, not a bag of optional fields: the reader has already
 * validated it, so every getter answers a value and every rule (capability check, provenance,
 * the wire config) is a method on the same object. A caller cannot "forget" a check because
 * there is no un-checked path to a completion config.
 *
 * THE KEY STAYS OPAQUE. The credential is held in a private field and only leaves through
 * `toLlmConfig()`, whose `credential` is the existing redacting `ApiCredential`.
 * `toProvenance()` carries no key, no key file and no base URL.
 *
 * CAPABILITIES FOLLOW THE PROTOCOL. Anthropic has no JSON response-format switch, so the
 * client appends the JSON instruction; OpenAI accepts a `response_format` hint. Neither is a
 * document field, so an operator cannot declare a behaviour the transport does not have.
 */
import type { ApiCredential } from './llm-credential.js';
import { inferenceError } from './inference-errors.js';
import type {
  InferenceAuthScheme,
  InferenceBudgetPolicy,
  InferenceCapabilities,
  InferenceProfileFields,
  InferenceProfileOverrides,
  InferenceProtocol,
  InferenceProvenance,
  InferenceRequest,
  StructuredOutputMode,
} from './inference-types.js';
import type { LlmClientConfig } from './llm-protocols.js';

/** The capability names `hasCapability` answers. */
export type InferenceCapabilityName = 'structured-output' | 'json-schema' | 'long-input';

/** The fixed capability table; the document carries no `capabilities` block in v2. */
const PROTOCOL_CAPABILITIES: Record<
  InferenceProtocol,
  { structuredOutput: StructuredOutputMode; maxContextTokens: number; maxOutputTokens: number; longInput: boolean }
> = {
  anthropic: { structuredOutput: 'prompt-only', maxContextTokens: 200000, maxOutputTokens: 8192, longInput: true },
  openai: { structuredOutput: 'json-mode', maxContextTokens: 200000, maxOutputTokens: 32768, longInput: true },
};

/** Rough token estimate used only for the context-window check (4 chars ≈ 1 token). */
function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

export class InferenceProfile {
  readonly id: string;
  readonly protocol: InferenceProtocol;
  readonly baseUrl: string;
  readonly model: string;
  readonly authScheme: InferenceAuthScheme;
  readonly timeoutMs: number;
  readonly maxOutputTokens: number;
  readonly temperature: number;
  readonly budget: InferenceBudgetPolicy;
  readonly batchSize: number | undefined;
  readonly maxSectionChars: number | undefined;
  readonly #credential: ApiCredential;

  constructor(fields: InferenceProfileFields, credential: ApiCredential) {
    this.id = fields.id;
    this.protocol = fields.protocol;
    this.baseUrl = fields.baseUrl;
    this.model = fields.model;
    this.authScheme = fields.authScheme;
    this.timeoutMs = fields.timeoutMs;
    this.maxOutputTokens = fields.maxOutputTokens;
    this.temperature = fields.temperature;
    this.budget = { ...fields.budget };
    this.batchSize = fields.batchSize;
    this.maxSectionChars = fields.maxSectionChars;
    this.#credential = credential;
    Object.freeze(this);
  }

  /** The capabilities the transport actually implements for this protocol. */
  get capabilities(): InferenceCapabilities {
    return { ...PROTOCOL_CAPABILITIES[this.protocol] };
  }

  /** How this profile asks for structured output (derived from the protocol). */
  get structuredOutputMode(): StructuredOutputMode {
    return PROTOCOL_CAPABILITIES[this.protocol].structuredOutput;
  }

  /** Explicit capability question, used by callers that branch on a declaration. */
  hasCapability(name: InferenceCapabilityName): boolean {
    if (name === 'structured-output') return this.structuredOutputMode !== 'prompt-only';
    if (name === 'json-schema') return this.structuredOutputMode === 'json-schema';
    return true;
  }

  /**
   * Refuse a request the profile cannot serve BEFORE any upstream call.
   *
   * `prompt-only` is NOT a refusal for a `json` hint: the client appends the JSON
   * instruction and the caller's validator remains the gate. An output ceiling over the
   * protocol's, or a prompt over its context window, IS a refusal.
   */
  checkRequest(request: InferenceRequest): void {
    const capabilities = this.capabilities;
    const wantedTokens = request.maxOutputTokens ?? this.maxOutputTokens;
    if (wantedTokens > capabilities.maxOutputTokens) {
      throw inferenceError(
        'capability-missing',
        `the inference profile cannot emit ${wantedTokens} output tokens (ceiling ${capabilities.maxOutputTokens})`,
        'max-output-tokens',
      );
    }
    if (estimateTokens(request.system) + estimateTokens(request.user) > capabilities.maxContextTokens) {
      throw inferenceError(
        'capability-missing',
        `the request is larger than the inference profile's context window (${capabilities.maxContextTokens} tokens)`,
        'context-window',
      );
    }
  }

  /** A profile with feature overrides applied. The credential and id stay identical. */
  withOverrides(overrides: InferenceProfileOverrides = {}): InferenceProfile {
    const budget: InferenceBudgetPolicy = { ...this.budget };
    for (const key of ['callsPerMinute', 'callsPerDay', 'maxOutputTokensPerRun'] as const) {
      const value = overrides.budget?.[key];
      if (typeof value === 'number' && Number.isFinite(value) && value > 0) budget[key] = value;
    }
    return new InferenceProfile(
      {
        id: this.id,
        protocol: this.protocol,
        baseUrl: this.baseUrl,
        model: overrides.model !== undefined && overrides.model.trim() !== '' ? overrides.model : this.model,
        authScheme: this.authScheme,
        timeoutMs: overrides.timeoutMs ?? this.timeoutMs,
        maxOutputTokens: overrides.maxOutputTokens ?? this.maxOutputTokens,
        temperature: overrides.temperature ?? this.temperature,
        budget,
        ...(this.batchSize === undefined ? {} : { batchSize: this.batchSize }),
        ...(this.maxSectionChars === undefined ? {} : { maxSectionChars: this.maxSectionChars }),
      },
      this.#credential,
    );
  }

  /** The report/run provenance. Deliberately excludes the key, key file and base URL. */
  toProvenance(meta: { promptVersion?: string | null; schemaVersion?: string | null } = {}): InferenceProvenance {
    return {
      profileId: this.id,
      protocol: this.protocol,
      model: this.model,
      promptVersion: meta.promptVersion ?? null,
      schemaVersion: meta.schemaVersion ?? null,
    };
  }

  /** The one path to the gateway config; the credential stays the opaque value object. */
  toLlmConfig(disableThinking: boolean): LlmClientConfig {
    return {
      protocol: this.protocol,
      baseUrl: this.baseUrl,
      model: this.model,
      authScheme: this.authScheme,
      credential: this.#credential,
      disableThinking,
      timeoutMs: this.timeoutMs,
    };
  }
}
