/**
 * The launch-options bag a resident host is opened with, and the persisted
 * service profile it must carry.
 *
 * WHY A SEPARATE FILE. `provider-runtime.service.ts` is over the size ratchet's
 * pin, so the restore-options assembly — which reads the session row and the
 * last recorded selection — lives here instead of growing that file. The
 * runtime imports both functions; nothing else changes about the bag's shape.
 */
import { sessionProfileBindingDb, sessionsDb } from '@/modules/database/index.js';
import { providerModelsService } from '@/modules/providers/services/provider-models.service.js';
import type { AnyRecord, LLMProvider, SessionLaunchSelection } from '@/shared/types.js';

/**
 * Assembles the launch bag for one session's resident process.
 *
 * Assembled from the same two sources the websocket dispatch reads when a person
 * sends a message, so a process opened by the [Start] control comes up the way
 * the next turn would have brought it up: `cwd`/`projectPath` off the session row
 * (the CLI is spawned in one and file tools resolve against the other, and
 * neither has a client to supply it here), and `model`/`effort`/`permissionMode`
 * from the values `providerModelsService` recorded on the last send.
 *
 * The provider-native session id is deliberately absent. It is not a client
 * option in the first place — every launch resolves it through the runtime
 * context — and the resident driver injects it itself, so stating it here would
 * be a second spelling of one fact rather than a missing one.
 *
 * A session whose row cannot be read still gets a launch: the project path is
 * simply omitted and the CLI runs where the server does, which is the answer for
 * a session that was never given one. Refusing to start over a display detail
 * would be the worse trade.
 */
export async function defaultResidentLaunchOptions(
  provider: LLMProvider,
  sessionId: string,
): Promise<AnyRecord> {
  const projectPath = sessionsDb.getSessionById(sessionId)?.project_path ?? null;
  const selection = await providerModelsService.resolveSessionModel(provider, { sessionId });
  const serviceProfileId = recordedServiceProfileId(provider, sessionId);

  // A resident process runs under the posture its driver pins, whether or not
  // the row ever recorded a mode. Recording it there (with `inherited`
  // provenance) is what lets a reader tell that posture apart from a mode the
  // user explicitly picked; it is a no-op once the row records any mode, so an
  // explicit Always Ask survives a launch. The bag itself is left as the row
  // stated it — every resident driver already defaults to the same posture, and
  // a provider whose driver pins none (agy) inherits nothing.
  providerModelsService.recordInheritedPermissionMode(provider, sessionId);

  return {
    sessionId,
    ...(projectPath ? { cwd: projectPath, projectPath } : {}),
    model: selection.model,
    effort: selection.effort ?? undefined,
    permissionMode: selection.permissionMode ?? undefined,
    // The upstream provider the session's model was bound to (row
    // `model_provider_id`); the resident driver compiles it into `-c` spawn args.
    ...(selection.modelProviderId ? { modelProviderId: selection.modelProviderId } : {}),
    // The agy service profile the ROW recorded: restore must never infer it
    // from the current Settings order. Absent means the implicit official route.
    ...(serviceProfileId ? { serviceProfileId } : {}),
  };
}

/**
 * The launch metadata one provider persists and reads back for a session.
 *
 * Providers differ here: agy binds a session to the service profile (and model)
 * its offer belonged to, while every other provider has no such identity to
 * record. Stating that difference as a provider-owned capability keeps both the
 * creation route and the restore assembly from naming a provider: they ask the
 * registry for the strategy and persist/read whatever it declares.
 *
 * Absence is the fail-closed answer — a provider with no capability records
 * nothing at creation and reports no recorded profile at restore, even if a
 * row carries a leftover value.
 */
export interface IProviderLaunchMetadata {
  /** Persists the provider-specific metadata a session is created under. */
  bindSessionMetadata(input: {
    sessionId: string;
    selection: Pick<SessionLaunchSelection, 'model' | 'serviceProfileId'>;
  }): void;
  /** The service profile this session's row recorded, or null when it has none. */
  recordedServiceProfileId(sessionId: string): string | null;
}

/**
 * Launch-metadata strategies, keyed by the provider id that owns them.
 *
 * A read-only lookup table rather than module state: the strategies are pure
 * declarations over the session row store, so nothing mutates the table after
 * this module evaluates.
 */
const PROVIDER_LAUNCH_METADATA: Readonly<Record<string, IProviderLaunchMetadata>> = Object.freeze({
  agy: Object.freeze({
    bindSessionMetadata({ sessionId, selection }) {
      // A profile-only binding is not an identity agy can restore: the model is
      // half of the offer the session was created under. The creation route used
      // to state this as `selection.model && selection.serviceProfileId`; the
      // predicate is the capability's now.
      if (!selection.model || !selection.serviceProfileId) {
        return;
      }
      sessionProfileBindingDb.write(sessionId, {
        model: selection.model,
        serviceProfileId: selection.serviceProfileId,
      });
    },
    recordedServiceProfileId(sessionId) {
      const recorded = sessionProfileBindingDb.read(sessionId)?.service_profile_id;
      return typeof recorded === 'string' && recorded.trim() !== '' ? recorded.trim() : null;
    },
  } satisfies IProviderLaunchMetadata),
} satisfies Record<string, IProviderLaunchMetadata>);

/** The launch-metadata strategy registered for `provider`, or undefined when it has none. */
export function resolveProviderLaunchMetadata(provider: string): IProviderLaunchMetadata | undefined {
  return Object.prototype.hasOwnProperty.call(PROVIDER_LAUNCH_METADATA, provider)
    ? PROVIDER_LAUNCH_METADATA[provider]
    : undefined;
}

/**
 * Persists whatever launch metadata the provider's own strategy records.
 *
 * The creation route calls this instead of branching on the provider id; a
 * provider with no capability is a no-op, so an unrelated selection can never
 * write another provider's binding column.
 */
export function bindProviderLaunchMetadata(
  provider: LLMProvider,
  sessionId: string,
  selection: Pick<SessionLaunchSelection, 'model' | 'serviceProfileId'>,
): void {
  resolveProviderLaunchMetadata(provider)?.bindSessionMetadata({ sessionId, selection });
}

/**
 * The service profile this session's row recorded, or null when it has none.
 *
 * Only agy registers a launch-metadata strategy, so every other provider answers
 * null without reading the column. The row is the sole source: the picker's
 * current value and the profiles' configured order are not inputs.
 */
export function recordedServiceProfileId(provider: LLMProvider, sessionId: string): string | null {
  return resolveProviderLaunchMetadata(provider)?.recordedServiceProfileId(sessionId) ?? null;
}

/**
 * The options bag one resident turn is dispatched with.
 *
 * The caller's own options plus the two bindings a cold start must carry: the
 * upstream provider id for the selected model, and the service profile the
 * session row recorded — otherwise a gateway-bound session's first turn would
 * launch on the official route. The runtime passes its own model-provider
 * resolver so the model library stays that layer's dependency, and the assembly
 * lives here for the same size-ratchet reason the rest of this file does.
 */
export function residentTurnOptions(
  provider: LLMProvider,
  sessionId: string,
  options: AnyRecord,
  resolveModelProviderId: (modelId: string) => string | null,
): AnyRecord {
  const modelProviderId = typeof options.model === 'string'
    ? resolveModelProviderId(options.model)
    : null;
  const serviceProfileId = recordedServiceProfileId(provider, sessionId);
  return {
    ...options,
    ...(modelProviderId ? { modelProviderId } : {}),
    ...(serviceProfileId ? { serviceProfileId } : {}),
  };
}
