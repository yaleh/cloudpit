/**
 * The direct-HTTP LLM gateway leaf — barrel.
 *
 * WHY A LEAF. This directory owns the generic capability (one completion over the
 * operator's OpenAI- or Anthropic-compatible gateway), not any feature. Its out-edges
 * are `node:*` builtins and itself only; the inbound edges from `reply-suggestions`,
 * `quay`, `observation` and `voice-realtime` are the AC-394 (c) leaf shape, which is
 * why the directory is registered in the import-cycle budget's manifest and pin.
 *
 * Consumers: `server/modules/reply-suggestions/reply-suggestions-client.ts` (its
 * default completion seam, error class and request/answer types),
 * `server/modules/quay/counter-voice.ts` and
 * `server/modules/observation/session-digest-llm.ts` (the same completion call and
 * the opaque credential factory), `server/modules/quay/counter-voice-settings.ts`
 * and `server/modules/observation/session-digest-llm-settings.ts` (the protocol and
 * auth-scheme names their flat readings carry), and
 * `server/modules/voice-realtime/voice-realtime-summary.ts` (the OpenAI strategy and
 * the client; it no longer carries an HTTP client of its own).
 */
// consumer: reply-suggestions-client.ts, counter-voice.ts, session-digest-llm.ts,
// voice-realtime-summary.ts — the one completion path.
export { completeLlm, LlmClientError } from './llm-client.js';
export type { LlmClientErrorCategory } from './llm-client.js';
// consumers: the same four call sites — the request/answer vocabulary.
export type {
  LlmAuthScheme,
  LlmClientConfig,
  LlmCompletion,
  LlmCompletionRequest,
  LlmProtocol,
  LlmProtocolName,
  LlmWireOptions,
} from './llm-protocols.js';
// consumer: voice-realtime-summary.ts composes its default endpoint through the
// OpenAI strategy; reply-suggestions-client.ts reads an endpoint for its criterion.
export { anthropicProtocol, openaiProtocol, selectProtocol } from './llm-protocols.js';
// consumers: reply-suggestions-settings.ts re-exports the class for its settings
// type; counter-voice.ts and session-digest-llm.ts build one through the factory so
// a raw key resolved by their own settings readers stays opaque on the way in.
export { ApiCredential, credentialFromKey } from './llm-credential.js';
// consumers: reply-suggestions (default fallback), quay's task-history generation service,
// the inference criteria — the shared profile layer above this transport.
export {
  InferenceProfile,
  type InferenceCapabilityName,
} from './inference-profile.js';
export {
  InferenceProfileRegistry,
  defaultInferenceSettingsPath,
  INFERENCE_SETTINGS_PATH_ENV,
  type InferenceProfileRegistryOptions,
} from './inference-profile-registry.js';
export type { LegacyDefaultReading, LegacyGatewayFields } from './inference-legacy-gateway.js';
export { InferenceBudgetGuard, type InferenceBudgetGuardOptions } from './inference-budget-guard.js';
export {
  GatewayInferenceClient,
  createInferenceClient,
  type GatewayInferenceClientOptions,
} from './inference-client.js';
export {
  InferenceError,
  inferenceError,
  isInferenceError,
  type InferenceErrorCode,
} from './inference-errors.js';
export type {
  InferenceAuthScheme,
  InferenceBudgetPolicy,
  InferenceCapabilities,
  InferenceClient,
  InferenceCompletion,
  InferenceProfileFields,
  InferenceProfileOverrides,
  InferenceProfileView,
  InferenceProvenance,
  InferenceProtocol,
  InferenceRequest,
  StructuredOutputMode,
} from './inference-types.js';
// Settings → Inference (THSR-007): the service and the HTTP face over the shared document.
// Consumers: `modules/settings/settings.routes.ts` mounts the router under the authenticated
// settings prefix; the settings criterion drives the service directly over a temporary home.
export { createInferenceSettingsService } from './inference-settings.service.js';
export { createInferenceSettingsRouter } from './inference-settings.routes.js';
export {
  INFERENCE_DOCUMENT_SCHEMA,
  INFERENCE_SECRET_MASK,
  MISSING_INFERENCE_REVISION,
} from './inference-settings.secrets.js';
export type {
  InferenceDraftReading,
  InferenceLegacyReading,
  InferenceProfileReading,
  InferenceSettingsReading,
  InferenceSettingsService,
  InferenceSettingsServiceOptions,
  InferenceTestReading,
} from './inference-settings.types.js';
