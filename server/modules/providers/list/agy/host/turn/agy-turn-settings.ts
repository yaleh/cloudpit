/**
 * The per-turn settings one agy resident dispatch applies to its live ACP
 * session: the model and the permission mode.
 *
 * Both are conversation facts, not process-launch facts, so they are sent
 * between `session/new`/`session/load` and `session/prompt`. Kept out of the
 * driver class because they are pure orchestration over the client verbs (they
 * own no process and no session map), and because the driver file is already
 * inside the oversize baseline: moving them here is a line-for-line move, not a
 * new layer.
 */
import type { AgyAcpClient } from '@/modules/providers/list/agy/acp/agy-acp-client.js';
import { createAgyPermissionModeFrame } from '@/modules/providers/list/agy/acp/agy-acp-normalize.js';
import {
  agyPermissionModeFromId,
  agyResidentModeId,
} from '@/modules/providers/list/agy/host/resident/agy-resident-launch.js';
import type { AgyResidentSession } from '@/modules/providers/list/agy/host/resident/agy-resident-state.js';
import {
  AGY_DEFAULT_PERMISSION_MODE,
  AGY_PERMISSION_MODES,
} from '@/modules/providers/list/agy/host/turn/agy-permission-modes.js';
import {
  AGY_MODEL_NOT_ADVERTISED,
  AGY_MODEL_SET_FAILED,
  type AgyResolvedModelFallback,
  type AgyTurnModelResolution,
  agyModelErrorFrame,
  agyModelFallbackFrame,
  resolveAgyTurnModel,
} from '@/modules/providers/list/agy/host/turn/agy-turn-model-resolution.js';
import type { ProviderRuntimeWriter } from '@/shared/types.js';
import { createCompleteMessage } from '@/shared/utils.js';

import { agyFailureFrameExtras, agyTurnFailure } from './agy-turn-failure.js';

/**
 * The app permission mode one turn runs under.
 *
 * The turn's own request wins when it names a mode the capability matrix
 * advertises (the composer always sends the picker's value). Anything else —
 * an omitted value on a restored/null row, or a mode this provider does not
 * have — resolves to the matrix's `defaultPermissionMode`. For agy that is
 * `bypassPermissions`: a resident process has nobody guaranteed to answer a
 * card, so it opens in the posture the other resident providers pin.
 */
export function agyEffectivePermissionMode(requestedMode: string | null): string {
  if (requestedMode && (AGY_PERMISSION_MODES as readonly string[]).includes(requestedMode)) {
    return requestedMode;
  }
  return AGY_DEFAULT_PERMISSION_MODE;
}

/**
 * Applies one turn's permission mode to the live ACP session.
 *
 * `session/set_mode` is sent only when the ACP id the app mode maps to differs
 * from the mode the session reports: the server is the authority (it seeds the
 * field in `session/new`/`session/load` and corrects it with
 * `current_mode_update`), so an unchanged turn sends nothing. `bypassPermissions`
 * has no ACP id of its own — it maps to `default`, where the agent still asks
 * and the broker auto-answers — and is never sent as an unknown mode id.
 *
 * The effective app mode is recorded on the session (the broker's auto-allow
 * and the status frame read it), and the live reading is forwarded afterwards
 * (`permission_mode` status frame) so the page can tell the person when the
 * runtime is not in the mode the page shows.
 */
export async function applyAgyTurnMode(
  client: AgyAcpClient,
  session: AgyResidentSession,
  acpSessionId: string,
  requestedMode: string | null,
  writer: ProviderRuntimeWriter | null,
): Promise<void> {
  const effectiveMode = agyEffectivePermissionMode(requestedMode);
  session.permissionMode = effectiveMode;
  const modeId = agyResidentModeId(effectiveMode);
  if (session.modeId !== modeId) {
    await client.setMode(acpSessionId, modeId);
    session.modeId = modeId;
  }
  emitAgyPermissionModeFrame(session, writer);
}

/** Forwards the effective mode to this turn's writer, when both are known. */
export function emitAgyPermissionModeFrame(  session: AgyResidentSession,
  writer: ProviderRuntimeWriter | null,
): void {
  const permissionMode = session.permissionMode
    ?? (session.modeId ? agyPermissionModeFromId(session.modeId) : null);
  if (!writer || !permissionMode) {
    return;
  }
  writer.send(createAgyPermissionModeFrame({
    sessionId: session.appSessionId,
    modeId: session.modeId ?? agyResidentModeId(permissionMode),
    permissionMode,
  }));
}

/**
 * The turn-path wrapper: applies the mode and turns a failure into the run's
 * terminal frames.
 *
 * A `session/set_mode` the runtime refused must not let the prompt run under
 * whatever mode the session is still in — that is precisely the cosmetic-mode
 * defect. `false` means this turn has already been reported as failed.
 */
export async function applyAgyTurnModeForTurn(input: {
  client: AgyAcpClient;
  session: AgyResidentSession;
  acpSessionId: string;
  requestedMode: string | null;
  writer: ProviderRuntimeWriter | null;
  appSessionId: string;
}): Promise<boolean> {
  const { client, session, acpSessionId, requestedMode, writer, appSessionId } = input;
  try {
    await applyAgyTurnMode(client, session, acpSessionId, requestedMode, writer);
    return true;
  } catch (error) {
    const failure = agyTurnFailure(error);
    console.error(
      `[agy] ACP set_mode failed session=${session.appSessionId} requested=${requestedMode ?? 'none'} `
        + `code=${failure.code ?? 'unknown'} :: ${failure.message}`,
    );
    if (writer) {
      writer.send({
        kind: 'error',
        sessionId: acpSessionId,
        provider: 'agy',
        content: failure.message,
        timestamp: new Date().toISOString(),
        code: 'AGY_MODE_SET_FAILED',
        ...agyFailureFrameExtras(failure),
      });
      writer.send(createCompleteMessage({
        provider: 'agy', sessionId: appSessionId, actualSessionId: acpSessionId, exitCode: 1,
      }));
    }
    return false;
  }
}

/** The driver-owned callbacks the model step reports through. */
export type AgyTurnModelDeps = {
  client: AgyAcpClient;
  session: AgyResidentSession;
  acpSessionId: string;
  requestedModel: string | null;
  writer: ProviderRuntimeWriter | null;
  /** Whether this host's child is on the native gateway route. */
  gateway: boolean;
  serviceProfileId: string | null;
  /**
   * Maps a requested id onto a built-in model this runtime advertises for the
   * session's route, or null when that route has no verified static table.
   */
  resolveBuiltinModel: (modelId: string, route: 'official' | 'gateway') => string | null;
  /** Injected repair sink; a rejected/failed repair never blocks the turn. */
  recordResolvedModel: ((fallback: AgyResolvedModelFallback) => unknown) | null;
  /** Drops one service profile's cached catalog after an unadvertised id. */
  invalidateProfileCatalog: ((serviceProfileId: string | null) => void) | null;
};

/** Resolves the requested model against the live advertised list and applies it. */
export async function applyAgyTurnModel(deps: AgyTurnModelDeps): Promise<AgyTurnModelResolution> {
  const { client, session, acpSessionId, requestedModel, writer, serviceProfileId } = deps;
  const route = deps.gateway ? 'gateway' : 'official';
  const resolution = resolveAgyTurnModel({
    requestedModel, currentModelId: session.modelId, advertisedModels: session.availableModels,
    route,
    // A route with no verified static table answers null, which `resolveAgyTurnModel`
    // treats as "never select an unverified id" — see its official fail-closed arm.
    builtinFallback: requestedModel ? deps.resolveBuiltinModel(requestedModel, route) : null,
  });
  // A model the live session does not advertise means the profile catalog the
  // picker served is stale. Drop it now (before the fallback/error frames) so
  // the next picker read rediscovers the gateway's CURRENT list; the turn
  // guard itself does not depend on this — a missing callback only skips the
  // hint. A failed refresh never blocks the turn.
  if (
    resolution.action === 'fallback'
    || (resolution.action === 'error' && resolution.code === AGY_MODEL_NOT_ADVERTISED)
  ) {
    try {
      deps.invalidateProfileCatalog?.(serviceProfileId);
      console.info(`[agy] model catalog refresh profile=${serviceProfileId ?? 'implicit'} reason=unknown-model`);
    } catch (error) {
      console.error(`[agy] model catalog invalidation failed session=${session.appSessionId}: ${error instanceof Error ? error.message : 'unknown error'}`);
    }
  }
  if (resolution.action === 'fallback' || (resolution.action === 'set' && resolution.fallback)) {
    writer?.send(agyModelFallbackFrame({ requestedModel: resolution.requestedModel, resolvedModel: resolution.modelId, serviceProfileId }));
  }
  if (resolution.action === 'fallback') {
    // The row still names the unadvertised id; repair it under the SAME profile.
    console.warn(`[agy] model fallback session=${session.appSessionId} requested=${resolution.requestedModel} resolved=${resolution.modelId} profile=${serviceProfileId ?? 'implicit'} reason=not-advertised`);
    try {
      await deps.recordResolvedModel?.({
        appSessionId: session.appSessionId,
        requestedModel: resolution.requestedModel,
        resolvedModel: resolution.modelId,
        serviceProfileId,
        reason: 'not-advertised',
      });
    } catch (error) {
      console.error(`[agy] model repair failed session=${session.appSessionId}: ${error instanceof Error ? error.message : 'unknown error'}`);
    }
  }
  const selects = resolution.action === 'set' || resolution.action === 'fallback';
  if (selects && resolution.modelId !== session.modelId) {
    try {
      await client.setModel(acpSessionId, resolution.modelId);
      session.modelId = resolution.modelId;
    } catch (error) {
      // A set_model the live catalog still refused: report it and let the
      // dispatch layer emit the terminal complete.
      writer?.send(agyModelErrorFrame({ sessionId: acpSessionId, code: AGY_MODEL_SET_FAILED, requestedModel: resolution.requestedModel, supportedModels: [], serviceProfileId }));
      throw error;
    }
  }
  return resolution;
}
