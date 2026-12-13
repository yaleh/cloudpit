/**
 * The DSH driver's conversation-configuration seam: establishing/resuming a
 * conversation, caching the `configOptions` array every session verb returns,
 * applying one option, and closing the conversation.
 *
 * WHY THIS IS ITS OWN FILE. `session/new`, `session/resume` and
 * `session/set_config_option` all return the COMPLETE `configOptions` array, so
 * the live-reconfiguration path and the session-establishment path share one
 * cache writer. Before the split those bodies sat on `DshHostDriver`, whose
 * facade also owns the process, the host map and the turn watchdog; moving them
 * here leaves the facade with the hooks only.
 *
 * WHAT STAYS BEHIND. Which host serves a conversation, the process lifetime and
 * the turn state machine stay on the driver (`driver.ts`); this module receives
 * the process it must speak to.
 */
import type { AnyRecord, HostReconfigurePatch, ProviderRuntimeWriter } from '@/shared/types.js';
import { AppError, isRecord, readOptionalString } from '@/shared/utils.js';

import {
  DSH_ACP_NO_SESSION_ID_CODE,
  cwdMismatch,
  delay,
  readModelProviderId,
} from './driver-contracts.js';
import { isDshAcpCwdMismatch } from './host.js';
import type { DshAcpHost } from './host.js';
import type { DshResidentSession } from './session-state.js';

/** What the configuration seam needs from the driver that owns the state. */
export type DshConversationDeps = {
  /** Records the ACP id a conversation was created/resumed under. */
  attachProviderSession(session: DshResidentSession, providerSessionId: string): void;
  /** Conversations this process created (a restart must resume, not re-create). */
  createdSessionIds: Set<string>;
  /** Quotes the host's sink activity, when the host is still live. */
  activity(session: DshResidentSession): void;
  /** The composition root's config-option recorder (owner-scoped cache). */
  recordConfigOptions: ((configOptions: unknown[], ownerUserId: number) => void) | null;
  /** The owner a host serves, for the recorder above. */
  ownerUserIdFor(hostId: string): number | undefined;
  /** Fallback model-provider id for a `model` patch. */
  defaultModelProviderId: string;
};

/** Creates or resumes the ACP conversation on first use. */
export async function ensureDshProviderSession(
  deps: DshConversationDeps,
  process: DshAcpHost,
  session: DshResidentSession,
  cwd: string,
  writer: ProviderRuntimeWriter | null,
): Promise<string> {
  if (session.providerSessionId) {
    if (session.providerSessionLoaded) return session.providerSessionId;
    let result: unknown;
    try {
      result = await process.request('session/resume', {
        sessionId: session.providerSessionId,
        cwd,
        mcpServers: [],
      });
    } catch (error) {
      if (isDshAcpCwdMismatch(error)) {
        // Fail closed: a mismatched cwd must not silently open a NEW
        // conversation in its place, which would swap this app session's
        // history for an empty one.
        throw cwdMismatch(session, cwd);
      }
      throw error;
    }
    session.providerSessionLoaded = true;
    session.cwd = cwd;
    adoptDshConfigOptions(deps, session, result);
    return session.providerSessionId;
  }

  const result = await process.request('session/new', { cwd, mcpServers: [] });
  const sessionId = isRecord(result) ? readOptionalString(result.sessionId) : null;
  if (!sessionId) {
    throw new AppError('DSH ACP session/new returned no sessionId.', {
      code: DSH_ACP_NO_SESSION_ID_CODE,
      statusCode: 502,
    });
  }
  session.providerSessionLoaded = true;
  session.cwd = cwd;
  deps.attachProviderSession(session, sessionId);
  deps.createdSessionIds.add(sessionId);
  adoptDshConfigOptions(deps, session, result);
  writer?.send({
    kind: 'session_created',
    newSessionId: sessionId,
    sessionId: session.appSessionId,
    provider: 'dsh',
    timestamp: new Date().toISOString(),
  });
  deps.activity(session);
  return sessionId;
}

/** Replaces the session's config cache from the server's complete array. */
export function adoptDshConfigOptions(
  deps: DshConversationDeps,
  session: DshResidentSession,
  result: unknown,
): void {
  if (!isRecord(result) || !Array.isArray(result.configOptions)) return;
  const options = result.configOptions.filter((entry): entry is AnyRecord => isRecord(entry));
  session.configOptions = options;
  const ownerUserId = deps.ownerUserIdFor(session.hostId);
  if (ownerUserId !== undefined) deps.recordConfigOptions?.(options, ownerUserId);
}

/** Applies one live `session/set_config_option` and re-caches what it returned. */
export async function applyDshConfigOption(
  deps: DshConversationDeps,
  process: DshAcpHost,
  session: DshResidentSession,
  configId: 'model' | 'reasoning_effort',
  value: string,
): Promise<void> {
  if (!session.providerSessionId) {
    throw new AppError('DSH ACP conversation has no sessionId for a config change.', {
      code: DSH_ACP_NO_SESSION_ID_CODE,
      statusCode: 502,
    });
  }
  const result = await process.request('session/set_config_option', {
    sessionId: session.providerSessionId,
    configId,
    value,
  });
  adoptDshConfigOptions(deps, session, result);
}

/** Applies one reconfigure patch to the live conversation; true when it took effect. */
export async function applyDshReconfigurePatch(
  deps: DshConversationDeps,
  process: DshAcpHost,
  session: DshResidentSession,
  patch: HostReconfigurePatch,
): Promise<boolean> {
  if (!session.providerSessionId || !session.providerSessionLoaded || !process.isAlive()) {
    return false;
  }
  let applied = false;
  if (patch.model) {
    const providerId = readModelProviderId(session) ?? deps.defaultModelProviderId;
    await applyDshConfigOption(deps, process, session, 'model', JSON.stringify([providerId, patch.model]));
    applied = true;
  }
  if (patch.effort) {
    await applyDshConfigOption(deps, process, session, 'reasoning_effort', patch.effort);
    applied = true;
  }
  return applied;
}

/** Best-effort `session/close`; the group stop is what actually guarantees exit. */
export async function closeDshProviderSession(
  process: DshAcpHost,
  providerSessionId: string,
  closeRequestMs: number,
): Promise<void> {
  if (!process.isAlive()) return;
  try {
    await Promise.race([
      process.request('session/close', { sessionId: providerSessionId }),
      delay(closeRequestMs),
    ]);
  } catch {
    // The process stop is the terminal answer; a failed close RPC is not.
  }
}
