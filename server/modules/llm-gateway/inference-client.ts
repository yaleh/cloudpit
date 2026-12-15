/**
 * `GatewayInferenceClient` — the one implementation of the `InferenceClient`
 * interface. It composes the registry, the budget guard and the existing
 * `completeLlm` transport; it owns no process, session or transcript.
 *
 * ORDER IS THE CONTRACT: resolve → capability check → budget check → record the
 * attempt → one HTTP completion → record the reported output tokens. A refusal
 * happens before the upstream call, which is what makes "over budget makes no
 * upstream call" a real reading rather than a promise.
 *
 * STRUCTURED OUTPUT IS A CAPABILITY DECISION, not a dialect branch in the feature:
 * `json-mode`/`json-schema` set the wire hint (each protocol emits its supported
 * form), `prompt-only` appends the JSON instruction and leaves the caller's
 * validator as the gate.
 */
import { completeLlm, LlmClientError } from './llm-client.js';
import type { LlmCompletion, LlmCompletionRequest, LlmWireOptions } from './llm-protocols.js';
import { InferenceBudgetGuard } from './inference-budget-guard.js';
import { InferenceError, inferenceError } from './inference-errors.js';
import { InferenceProfile } from './inference-profile.js';
import { InferenceProfileRegistry } from './inference-profile-registry.js';
import type { InferenceProfileRegistryOptions } from './inference-profile-registry.js';
import type {
  InferenceClient,
  InferenceCompletion,
  InferenceProfileOverrides,
  InferenceRequest,
} from './inference-types.js';

const JSON_INSTRUCTION = 'Respond with one JSON object and nothing else, with no prose and no markdown fence.';

/** What the client may be composed over; every collaborator is injectable for a criterion. */
export type GatewayInferenceClientOptions = {
  registry: InferenceProfileRegistry;
  budget?: InferenceBudgetGuard;
  /** The one transport seam; defaults to `completeLlm`. */
  complete?: (request: LlmCompletionRequest, dependencies?: { fetchImpl?: typeof fetch }) => Promise<LlmCompletion>;
  fetchImpl?: typeof fetch;
  /** The gateway's default thinking switch; the profile does not declare it. */
  disableThinking?: boolean;
};

const UPSTREAM_CODES = {
  timeout: 'upstream-timeout',
  http: 'upstream-http',
  network: 'upstream-network',
  parse: 'upstream-parse',
  shape: 'upstream-shape',
} as const;

/** Translate the transport's category into the shared layer's stable code. */
function fromLlmError(error: unknown): InferenceError {
  if (error instanceof LlmClientError) {
    const code = UPSTREAM_CODES[error.category];
    const suffix = error.httpStatus === null ? '' : ` (HTTP ${error.httpStatus})`;
    return new InferenceError(code, `${error.message}${suffix}`);
  }
  const message = error instanceof Error ? error.message : String(error);
  return inferenceError('upstream-network', `the upstream call failed: ${message}`);
}

export class GatewayInferenceClient implements InferenceClient {
  readonly #registry: InferenceProfileRegistry;
  readonly #budget: InferenceBudgetGuard;
  readonly #complete: NonNullable<GatewayInferenceClientOptions['complete']>;
  readonly #fetchImpl: typeof fetch | undefined;
  readonly #disableThinking: boolean;

  constructor(options: GatewayInferenceClientOptions) {
    this.#registry = options.registry;
    this.#budget = options.budget ?? new InferenceBudgetGuard();
    this.#complete = options.complete ?? completeLlm;
    this.#fetchImpl = options.fetchImpl;
    this.#disableThinking = options.disableThinking ?? true;
  }

  resolve(profileId: string, overrides: InferenceProfileOverrides = {}): InferenceProfile {
    return this.#registry.resolve(profileId).withOverrides(overrides);
  }

  async complete(
    profileId: string,
    request: InferenceRequest,
    overrides: InferenceProfileOverrides = {},
  ): Promise<InferenceCompletion> {
    const profile = this.resolve(profileId, overrides);
    profile.checkRequest(request);
    const runId = request.runId ?? null;
    this.#budget.assertAllowed(profile, runId);
    this.#budget.recordCall(profile);

    const requestJson = request.responseFormat === 'json' || request.responseFormat === 'json-schema';
    const wire: LlmWireOptions | undefined = requestJson && profile.structuredOutputMode !== 'prompt-only'
      ? { responseFormat: 'json' }
      : undefined;
    const system = requestJson && profile.structuredOutputMode === 'prompt-only'
      ? `${request.system}\n\n${JSON_INSTRUCTION}`
      : request.system;

    let completion: LlmCompletion;
    try {
      completion = await this.#complete(
        {
          config: profile.toLlmConfig(this.#disableThinking),
          system,
          user: request.user,
          temperature: request.temperature ?? profile.temperature,
          maxOutputTokens: request.maxOutputTokens ?? profile.maxOutputTokens,
          ...(wire === undefined ? {} : { wire }),
        },
        this.#fetchImpl === undefined ? {} : { fetchImpl: this.#fetchImpl },
      );
    } catch (error) {
      throw fromLlmError(error);
    }
    this.#budget.recordOutputTokens(profile, runId, completion.outputTokens ?? 0);
    return {
      text: completion.text,
      inputTokens: completion.inputTokens,
      outputTokens: completion.outputTokens,
      stopReason: completion.stopReason ?? null,
      truncated: completion.truncated
        ?? (completion.stopReason === 'max_tokens' || completion.stopReason === 'length'),
      provenance: profile.toProvenance({
        promptVersion: request.promptVersion ?? null,
        schemaVersion: request.schemaVersion ?? null,
      }),
    };
  }
}

/** Compose the production client from the shipped registry and a fresh budget guard. */
export function createInferenceClient(
  options: InferenceProfileRegistryOptions & {
    budget?: InferenceBudgetGuard;
    complete?: GatewayInferenceClientOptions['complete'];
    fetchImpl?: typeof fetch;
  } = {},
): InferenceClient {
  return new GatewayInferenceClient({
    registry: new InferenceProfileRegistry(options),
    ...(options.budget === undefined ? {} : { budget: options.budget }),
    ...(options.complete === undefined ? {} : { complete: options.complete }),
    ...(options.fetchImpl === undefined ? {} : { fetchImpl: options.fetchImpl }),
  });
}
