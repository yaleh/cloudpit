import type { CodebuddyAcpLaunch } from '@/modules/providers/list/codebuddy/acp/codebuddy-acp-transport.js';
import type { CodebuddyAdvertisedModel } from '@/modules/providers/list/codebuddy/acp/codebuddy-acp-normalize.js';
import type { NormalizedMessage, ProviderCommand, ProviderRuntimeWriter } from '@/shared/types.js';
import { isRecord } from '@/shared/utils.js';

/**
 * The per-session state and pure protocol readers of the CodeBuddy resident
 * host driver.
 *
 * Kept out of `codebuddy-host-driver.ts` so the driver stays inside the
 * module-size ratchet; nothing here touches a process, a socket or the driver's
 * maps — these are the shapes and the one-shot readers the driver composes.
 */

export type ActiveTurn = {
  writer: ProviderRuntimeWriter | null;
  /** Stable identity of the turn (the block key changes per segment). */
  turnKey: string;
  blockKey: string;
  segmentSerial: number;
  providerSessionId: string | null;
  /** Resolves exactly once; a cancel and a reply race here. */
  outcome: Promise<TurnOutcome>;
  settle: (outcome: TurnOutcome) => void;
  settled: boolean;
  /** Whether this driver asked the agent to cancel this turn. */
  cancelIssued: boolean;
};

export type TurnOutcome = {
  stopReason: string | null;
  /** `_meta["codebuddy.ai/outcome"]`; separates a permission reject from a cancel. */
  outcome: string | null;
  error: { message: string } | null;
  cancelledByUser: boolean;
};

export type ReplayState = {
  active: boolean;
  totalItems: number | null;
  messages: NormalizedMessage[];
};

export type CodebuddyReplayReading = {
  totalItems: number | null;
  messages: NormalizedMessage[];
};

export type CodebuddyResidentSessionReading = {
  appSessionId: string;
  hostId: string | null;
  pid: number | null;
  sessionId: string | null;
  busy: boolean;
  lastStopReason: string | null;
  lastOutcome: string | null;
  availableCommands: ProviderCommand[] | null;
  replayedMessages: number;
  /** The model this conversation's resident turns last put it on, or null. */
  modelId: string | null;
};

export type ResidentSession = {
  appSessionId: string;
  hostId: string;
  sessionId: string | null;
  cwd: string;
  /** Whether this process has been told about `sessionId`. */
  loaded: boolean;
  /** True between a `session/load` request and its reply (identity adoption). */
  loading: boolean;
  /** Resolves when an inbound envelope names the conversation being loaded. */
  identityResolve: (() => void) | null;
  turnSerial: number;
  lastStopReason: string | null;
  lastOutcome: string | null;
  availableCommands: ProviderCommand[] | null;
  /** The model a turn selected via `set_model`; null until one did. */
  modelId: string | null;
  /** The model catalog the last `session/new`/`session/load` reply advertised. */
  availableModels: CodebuddyAdvertisedModel[] | null;
  /** The model the last reply reported as current (the fallback target). */
  advertisedCurrentModelId: string | null;
  /** The mode the ACP session last held (reported by the reply or set by a turn). */
  permissionMode: string | null;
  replay: ReplayState | null;
  lastReplay: CodebuddyReplayReading;
};

export type PendingLaunch = {
  providerSessionId: string | null;
  launch: CodebuddyAcpLaunch;
  cwd: string;
};

export function createDeferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

/** Creates the row `bind` records for one app session. */
export function createResidentSession(input: {
  appSessionId: string;
  hostId: string;
  sessionId: string | null;
  cwd: string;
}): ResidentSession {
  return {
    appSessionId: input.appSessionId,
    hostId: input.hostId,
    sessionId: input.sessionId,
    cwd: input.cwd,
    loaded: false,
    loading: false,
    identityResolve: null,
    turnSerial: 0,
    lastStopReason: null,
    lastOutcome: null,
    availableCommands: null,
    modelId: null,
    availableModels: null,
    advertisedCurrentModelId: null,
    permissionMode: null,
    replay: null,
    lastReplay: { totalItems: null, messages: [] },
  };
}

/**
 * The de-duplicated union of the commands every bound resident session
 * advertised.
 *
 * ACP sends `available_commands_update` once per conversation, right after the
 * `session/new` reply, so the same command is physically advertised by every
 * open session. The composer asks one question and wants one row per name; a
 * session that has not answered yet (`null`) contributes nothing and is never
 * an error. `sessionId` narrows the answer to one resident conversation, which
 * is how a per-session menu is served.
 */
export function readCodebuddyAvailableCommandsUnion(
  readings: ReadonlyArray<{ appSessionId: string; commands: ProviderCommand[] | null }>,
  sessionId?: string,
): ProviderCommand[] {
  const seen = new Map<string, ProviderCommand>();
  for (const reading of readings) {
    if (sessionId && reading.appSessionId !== sessionId) {
      continue;
    }
    for (const command of reading.commands ?? []) {
      if (!seen.has(command.name)) {
        seen.set(command.name, command);
      }
    }
  }
  return [...seen.values()];
}

/** Settles one turn exactly once (a cancel and a reply race here). */
export function settleTurn(active: ActiveTurn, outcome: TurnOutcome): void {
  if (active.settled) {
    return;
  }
  active.settled = true;
  active.settle(outcome);
}

/** Reads the session id off one `session/update` envelope. */
export function readUpdateSessionId(params: unknown): string | undefined {
  if (!isRecord(params)) return undefined;
  return typeof params.sessionId === 'string' && params.sessionId ? params.sessionId : undefined;
}

/** Reads the `session/update` body off one notification envelope. */
export function readUpdateBody(params: unknown): Record<string, unknown> | null {
  if (!isRecord(params) || !isRecord(params.update)) return null;
  return params.update as Record<string, unknown>;
}

/** Reads `_meta["codebuddy.ai/outcome"]` from a prompt result. */
export function readPromptOutcome(result: unknown): string | null {
  if (!isRecord(result) || !isRecord(result._meta)) return null;
  const outcome = result._meta['codebuddy.ai/outcome'];
  return typeof outcome === 'string' && outcome ? outcome : null;
}

/** Reads the provider-native id a `session/new` reply names. */
export function readSessionResultId(result: unknown): string | null {
  return isRecord(result) && typeof result.sessionId === 'string' && result.sessionId
    ? result.sessionId
    : null;
}

/**
 * Resolves the session one update belongs to.
 *
 * A `session/load` reply omits `sessionId`, so during a load the driver adopts
 * the first id the envelope names for the one session on that host; outside a
 * load, ids match the one recorded from `session/new`.
 */
export function resolveCodebuddyUpdateSession(
  sessions: Iterable<ResidentSession>,
  hostId: string,
  providerSessionId: string | undefined,
): ResidentSession | null {
  const onHost = [...sessions].filter((session) => session.hostId === hostId);
  if (providerSessionId) {
    const byId = onHost.find((session) => session.sessionId === providerSessionId);
    if (byId) {
      byId.identityResolve?.();
      return byId;
    }
  }
  const adoptable = onHost.filter(
    (session) => session.loading || session.sessionId === null,
  );
  if (adoptable.length === 1) {
    const session = adoptable[0];
    if (providerSessionId) {
      session.sessionId = providerSessionId;
    }
    session.identityResolve?.();
    return session;
  }
  return null;
}

/**
 * The app session that owns one ACP permission request.
 *
 * ACP names the session on every measured request; a request that omits it
 * still has exactly one owner on a `multiplexedHost=false` host.
 */
export function findCodebuddySessionForPermission(
  sessions: Iterable<ResidentSession>,
  providerSessionId: string | undefined,
  hostId: string,
): string | null {
  const onHost = [...sessions].filter((session) => session.hostId === hostId);
  const exact = providerSessionId
    ? onHost.find((session) => session.sessionId === providerSessionId)
    : undefined;
  const owner = exact ?? (onHost.length === 1 ? onHost[0] : undefined);
  return owner?.appSessionId ?? null;
}
