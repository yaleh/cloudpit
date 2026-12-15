/**
 * The direct-HTTP LLM gateway leaf — barrel.
 *
 * WHY A LEAF. This directory owns the generic capability (one completion over the
 * operator's OpenAI- or Anthropic-compatible gateway), not any feature. Its out-edges
 * are `node:*` builtins, `@/shared` and itself only; the inbound edges from
 * `reply-suggestions`, `quay`, `observation` and `voice-realtime` are the AC-394 (c) leaf
 * shape, which is why the directory is registered in the import-cycle budget's manifest.
 *
 * V2 SURFACE (THSR-010). One provider, exactly two fixed profiles (`default`,
 * `task-history`) and one write-only token. The generic profile registry, the legacy
 * reply-suggestions fallback, the drafts and the key-file/env-var fields are gone; an
 * unknown profile id is a stable `profile-not-found` and a missing token is
 * `profile-unconfigured`.
 *
 * Consumers: `server/modules/reply-suggestions/reply-suggestions-client.ts` (its
 * default completion seam, error class and request/answer types),
 * `server/modules/reply-suggestions/reply-suggestions-settings.ts` (the two fixed
 * profiles), `server/modules/quay/counter-voice.ts` and
 * `server/modules/observation/session-digest-llm.ts` (the same completion call and
 * the opaque credential factory), `server/modules/quay/task-history-report.refresh.service.ts`
 * (the shared client), and `server/modules/settings/settings.routes.ts` (the mounted
 * inference settings router).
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
// consumer: reply-suggestions-settings.ts and the task-history generation test — the
// value object a resolved profile is.
export { InferenceProfile, type InferenceCapabilityName } from './inference-profile.js';
// consumers: reply-suggestions-settings.ts (the `default` profile), the settings
// service and the criteria — the v2 reader over the shared document + token.
export {
  InferenceSettingsReader,
  isInferenceProfileId,
  type InferenceSettingsReaderOptions,
  type InferenceSettingsSnapshot,
} from './inference-profile-registry.js';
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
// Settings → Inference (THSR-010): the service and the HTTP face over the v2 document.
// Consumers: `modules/settings/settings.routes.ts` mounts the router under the authenticated
// settings prefix; the settings criterion drives the service directly over a temporary home.
export { createInferenceSettingsService } from './inference-settings.service.js';
export { createInferenceSettingsRouter } from './inference-settings.routes.js';
export {
  INFERENCE_DOCUMENT_SCHEMA,
  INFERENCE_SETTINGS_PATH_ENV,
  MISSING_INFERENCE_REVISION,
  defaultInferenceSettingsPath,
  defaultInferenceTokenPath,
} from './inference-settings.secrets.js';
export {
  INFERENCE_PROFILE_IDS,
  type InferenceProfileId,
  type InferenceProfileSettings,
  type InferenceProvider,
  type InferenceSettingsReading,
  type InferenceSettingsService,
  type InferenceSettingsServiceOptions,
  type InferenceTestReading,
} from './inference-settings.types.js';
