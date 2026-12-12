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
import type { AnyRecord, LLMProvider } from '@/shared/types.js';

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
 * The service profile this session's row recorded, or null when it has none.
 *
 * Only agy persists one (`service_profile_id`), so every other provider answers
 * null without reading the column. The row is the sole source: the picker's
 * current value and the profiles' configured order are not inputs.
 */
export function recordedServiceProfileId(provider: LLMProvider, sessionId: string): string | null {
  if (provider !== 'agy') return null;
  const recorded = sessionProfileBindingDb.read(sessionId)?.service_profile_id;
  return typeof recorded === 'string' && recorded.trim() !== '' ? recorded.trim() : null;
}
