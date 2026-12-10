import type { CodebuddyAcpLaunch } from '@/modules/providers/list/codebuddy/acp/codebuddy-acp-transport.js';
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

/** One `session/request_permission` body, narrowed to what the decision reads. */
export type CodebuddyAcpPermissionRequest = {
  sessionId?: string;
  options?: Array<{ kind?: string; name?: string; optionId?: string }>;
  toolCall?: unknown;
  [key: string]: unknown;
};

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
    replay: null,
    lastReplay: { totalItems: null, messages: [] },
  };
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
 * M2's default permission decision: the first option that lets this turn run.
 * M3 replaces this with the shared approval bridge and its unattended policy.
 */
export function defaultPermissionDecision(
  request: CodebuddyAcpPermissionRequest,
): string | 'cancelled' {
  const options = Array.isArray(request.options) ? request.options : [];
  const allow = options.find((option) => option.optionId === 'allow')
    ?? options.find((option) => option.optionId === 'allow_always')
    ?? options.find((option) => typeof option.kind === 'string' && option.kind.startsWith('allow'));
  return allow?.optionId ?? 'cancelled';
}
