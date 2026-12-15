/**
 * The agy driver's model/mode seam: establishing or restoring the ACP
 * conversation, applying one turn's `set_mode`/`set_model`, applying a live
 * reconfigure patch, and best-effort session close.
 *
 * WHY THIS IS ITS OWN FILE. These bodies all decide WHICH model and WHAT mode a
 * live ACP conversation runs under, and they share one authority: the session
 * result's advertised list. Before the split they sat on `AgyHostDriver` beside
 * the streaming router and the process hooks; moving them here leaves the
 * facade with the hooks.
 *
 * WHAT STAYS BEHIND. Process lifetime, the session/turn maps and the
 * `session/update` routing stay on the driver (`agy-host-update-router.ts`); this
 * module receives the client it must speak to.
 */
import type { AgyAcpClient, AgyAcpSessionResult } from '@/modules/providers/list/agy/acp/agy-acp-client.js';
import {
  applyAgyTurnMode,
  applyAgyTurnModeForTurn,
  applyAgyTurnModel,
} from '@/modules/providers/list/agy/host/turn/agy-turn-settings.js';
import { agyResidentCwd, agyResidentModel } from '@/modules/providers/list/agy/host/resident/agy-resident-launch.js';
import type { AgyResidentSession } from '@/modules/providers/list/agy/host/resident/agy-resident-state.js';
import {
  type AgyResolvedModelFallback,
  agyModelErrorFrame,
  normalizeAgyAdvertisedModels,
} from '@/modules/providers/list/agy/host/turn/agy-turn-model-resolution.js';
import type { HostReconfigurePatch, HostTurnInput, ProviderRuntimeWriter } from '@/shared/types.js';
import { AppError, createCompleteMessage } from '@/shared/utils.js';

/** The driver-owned callbacks the model step reports through. */
export type AgyModelModeCallbacks = {
  resolveBuiltinModel: (modelId: string, route: 'official' | 'gateway') => string | null;
  recordResolvedModel: ((fallback: AgyResolvedModelFallback) => unknown) | null;
  invalidateProfileCatalog: ((serviceProfileId: string | null) => void) | null;
};

/** Applies one turn's permission mode and model, or reports the turn as failed. */
export async function applyAgyTurnSettings(input: AgyModelModeCallbacks & {
  client: AgyAcpClient;
  session: AgyResidentSession;
  acpSessionId: string;
  turn: HostTurnInput;
  writer: ProviderRuntimeWriter | null;
  appSessionId: string;
  gateway: boolean;
  serviceProfileId: string | null;
}): Promise<boolean> {
  const { client, session, acpSessionId, turn, writer, appSessionId } = input;
  // The mode belongs to the conversation and is applied AFTER it exists
  // (`session/new` or `session/load`) and BEFORE the prompt that would run
  // under it. A failure is terminal for the turn: prompting anyway would run
  // an explicit Default/Plan selection under whatever mode the runtime is
  // still in — the cosmetic-mode defect this closes.
  const requestedMode = typeof turn.options?.permissionMode === 'string' && turn.options.permissionMode
    ? turn.options.permissionMode
    : null;
  if (!await applyAgyTurnModeForTurn({
    client, session, acpSessionId, requestedMode, writer, appSessionId,
  })) {
    return false;
  }
  const requestedModel = agyResidentModel(turn.options ?? {});
  // The live session's advertised list is the authority: an id it did not
  // advertise is never handed to `session/set_model`.
  const resolution = await applyAgyTurnModel({
    client,
    session,
    acpSessionId,
    requestedModel,
    writer,
    gateway: input.gateway,
    serviceProfileId: input.serviceProfileId,
    resolveBuiltinModel: input.resolveBuiltinModel,
    recordResolvedModel: input.recordResolvedModel,
    invalidateProfileCatalog: input.invalidateProfileCatalog,
  });
  if (resolution.action === 'error') {
    writer?.send(agyModelErrorFrame({
      sessionId: acpSessionId,
      ...resolution,
      serviceProfileId: input.serviceProfileId,
    }));
    writer?.send(createCompleteMessage({
      provider: 'agy',
      sessionId: appSessionId,
      actualSessionId: acpSessionId,
      exitCode: 1,
    }));
    return false;
  }
  return true;
}

/** Creates or restores the ACP conversation on first use. */
export async function ensureAgyProviderSession(
  client: AgyAcpClient,
  session: AgyResidentSession,
  turn: HostTurnInput,
  writer: ProviderRuntimeWriter | null,
  activity: () => void,
): Promise<string> {
  const cwd = agyResidentCwd(turn.options ?? {}) || session.cwd;
  session.cwd = cwd;

  if (session.sessionId && !session.providerSessionLoaded) {
    // A restored row names a conversation this process has never spoken to.
    // ACP's restore verb is `session/load`; prompting first is what the real
    // server rejects. A failed load is NOT a fresh conversation: clearing the
    // id here would silently swap the app session's history for an empty one,
    // so the error surfaces and the row's id is preserved for a later repair.
    const loaded = await client.loadSession({ sessionId: session.sessionId, cwd });
    adoptAgySessionResult(session, loaded);
  }
  if (session.sessionId) {
    return session.sessionId;
  }

  const result = await client.newSession({ cwd });
  const sessionId = adoptAgySessionResult(session, result);
  if (writer) {
    writer.send({
      kind: 'session_created',
      newSessionId: sessionId,
      sessionId,
      provider: 'agy',
      timestamp: new Date().toISOString(),
    });
  }
  activity();
  return sessionId;
}

/** Records what `session/new` or `session/load` said about the conversation. */
export function adoptAgySessionResult(
  session: AgyResidentSession,
  result: AgyAcpSessionResult,
): string {
  const sessionId = typeof result.sessionId === 'string' && result.sessionId
    ? result.sessionId
    : session.sessionId;
  if (!sessionId) {
    throw new AppError('agy ACP returned no sessionId.', {
      code: 'AGY_ACP_NO_SESSION_ID',
      statusCode: 502,
    });
  }
  session.sessionId = sessionId;
  session.providerSessionLoaded = true;
  const currentModelId = result.models?.currentModelId;
  if (typeof currentModelId === 'string' && !session.modelId) {
    session.modelId = currentModelId;
  }
  // The conversation's own mode, as `session/new`/`session/load` reported it.
  // It seeds the dedupe key so the first turn only sends `set_mode` when it
  // actually changes the mode the conversation is already in.
  const currentModeId = result.modes?.currentModeId;
  if (typeof currentModeId === 'string' && currentModeId) {
    session.modeId = currentModeId;
  }
  // The live advertised list is the dispatch-time authority; it is re-captured
  // on every new/load so a catalog rename cannot leave a stale id set.
  session.availableModels = normalizeAgyAdvertisedModels(result.models?.availableModels);
  return sessionId;
}

/** Applies one live reconfigure patch; true when it took effect. */
export async function applyAgyReconfigurePatch(input: AgyModelModeCallbacks & {
  clients: Map<string, AgyAcpClient>;
  sessions: Map<string, AgyResidentSession>;
  hostId: string;
  appSessionId: string;
  patch: HostReconfigurePatch;
  writerFor: (appSessionId: string) => ProviderRuntimeWriter | null;
  gateway: boolean;
}): Promise<boolean> {
  const session = input.sessions.get(input.appSessionId);
  const client = input.clients.get(input.hostId);
  if (!session?.sessionId || !client?.isAlive()) {
    return false;
  }
  let applied = false;
  if (input.patch.model && input.patch.model !== session.modelId) {
    // The live advertised list decides whether the requested id can be selected.
    const before = session.modelId;
    await applyAgyTurnModel({
      client,
      session,
      acpSessionId: session.sessionId,
      requestedModel: input.patch.model,
      writer: input.writerFor(input.appSessionId),
      gateway: input.gateway,
      serviceProfileId: null,
      resolveBuiltinModel: input.resolveBuiltinModel,
      recordResolvedModel: input.recordResolvedModel,
      invalidateProfileCatalog: input.invalidateProfileCatalog,
    });
    applied = session.modelId !== before;
  }
  if (input.patch.permissionMode) {
    // The same step the turn path uses: a mode the session already reports
    // is already in effect, and `session/set_mode` is not sent again.
    await applyAgyTurnMode(client, session, session.sessionId, input.patch.permissionMode, null);
    applied = true;
  }
  return applied;
}

/** Best-effort `session/close`; the group kill is what actually guarantees exit. */
export async function closeAgyProviderSession(
  clients: Map<string, AgyAcpClient>,
  hostId: string,
  session: AgyResidentSession,
  closeRequestMs: number,
): Promise<void> {
  const client = clients.get(hostId);
  if (!client?.isAlive() || !session.sessionId) {
    return;
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      client.closeSession(session.sessionId),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, closeRequestMs);
      }),
    ]);
  } catch {
    // The group stop below is the terminal answer; a failed close RPC is not.
  } finally {
    if (timer) {
      clearTimeout(timer);
    }
  }
}
