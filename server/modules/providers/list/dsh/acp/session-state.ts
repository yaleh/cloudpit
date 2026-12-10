import type { AnyRecord, ProviderRuntimeWriter } from '@/shared/types.js';
import { AppError } from '@/shared/utils.js';

/**
 * Per-conversation state for the resident DSH ACP host (M2).
 *
 * The host process is multiplexed — one `dsh --profile acp` serves every
 * conversation — so the state that must NOT be shared lives here, keyed by the
 * application session id: the ACP conversation id, the cwd it was opened with,
 * the latest complete `configOptions` array, and the one prompt in flight.
 *
 * ACP runs one prompt at a time per conversation. That is a protocol fact, not
 * a policy this module invents, so a second concurrent prompt is refused with
 * the named {@link DSH_ACP_BUSY_CODE} result rather than written to the wire
 * (the M0 contract never measured a second concurrent prompt; see
 * `docs/proposals/dsh-provider-integration.md` §6). The refusal is a typed
 * answer, which is what makes it distinguishable from a transport error.
 */

/** The typed result a second prompt on a busy conversation receives. */
export const DSH_ACP_BUSY_CODE = 'DSH_ACP_SESSION_BUSY';

/** No resident session is bound for the requested application session. */
export const DSH_SESSION_NOT_BOUND_CODE = 'DSH_SESSION_NOT_BOUND';

/** One `configOptions` entry as `session/new`, `session/resume` and `session/set_config_option` return it. */
export type DshAcpConfigOption = AnyRecord;

/** One settled prompt: its measured `stopReason` or the failure that ended it. */
export type DshTurnOutcome = {
  stopReason: string | null;
  error: { message: string; code?: string } | null;
};

/**
 * The prompt currently in flight on one conversation.
 *
 * `settle` is idempotent: the prompt reply, the interrupt grace and a process
 * exit can all race to end the same turn, and the first settlement is the one
 * the dispatch path reports.
 */
export type DshActiveTurn = {
  writer: ProviderRuntimeWriter | null;
  /** The ACP session id; filled once `session/new` or `session/resume` answers. */
  providerSessionId: string | null;
  /** The live text block key this turn's chunks stream under. */
  blockKey: string;
  /** True once an id-less `session/cancel` was sent for this turn. */
  cancelled: boolean;
  prompt: Promise<DshTurnOutcome>;
  readonly settle: (outcome: DshTurnOutcome) => void;
};

export type DshResidentSession = {
  appSessionId: string;
  hostId: string;
  /** The ACP conversation id this app session maps to, once one exists. */
  providerSessionId: string | null;
  /** Whether this process has already created/resumed that conversation. */
  providerSessionLoaded: boolean;
  /** The cwd the conversation was opened with; ACP cwd is immutable per session. */
  cwd: string | null;
  /** The latest complete `configOptions` array the server returned. */
  configOptions: DshAcpConfigOption[];
  activeTurn: DshActiveTurn | null;
  turnSerial: number;
};

export type DshBindSessionInput = {
  appSessionId: string;
  hostId: string;
  providerSessionId?: string | null;
  providerSessionLoaded?: boolean;
  cwd?: string | null;
};

const busyError = (session: DshResidentSession): AppError => new AppError(
  `DSH ACP session "${session.appSessionId}" already has a prompt in flight; ACP runs one prompt at a time.`,
  {
    code: DSH_ACP_BUSY_CODE,
    statusCode: 409,
    details: {
      appSessionId: session.appSessionId,
      providerSessionId: session.providerSessionId,
    },
  },
);

const notBoundError = (appSessionId: string): AppError => new AppError(
  `No DSH resident session is bound for "${appSessionId}".`,
  { code: DSH_SESSION_NOT_BOUND_CODE, statusCode: 409, details: { appSessionId } },
);

/**
 * The conversation registry.
 *
 * Every map is an instance field (not module state): the registry is owned by
 * one driver instance, and the architecture ratchet reads module-level mutable
 * state as a widening reading that a new feature may not add.
 */
export class DshSessionState {
  private readonly sessions = new Map<string, DshResidentSession>();
  private readonly byProviderSessionId = new Map<string, string>();
  private readonly byHostId = new Map<string, Set<string>>();

  /** Binds an application session, idempotently. */
  bind(input: DshBindSessionInput): DshResidentSession {
    const existing = this.sessions.get(input.appSessionId);
    if (existing) {
      existing.hostId = input.hostId;
      if (input.providerSessionId) existing.providerSessionId = input.providerSessionId;
      if (input.providerSessionLoaded !== undefined) {
        existing.providerSessionLoaded = input.providerSessionLoaded;
      }
      if (input.cwd !== undefined && input.cwd !== null) existing.cwd = input.cwd;
      this.index(input.appSessionId, existing);
      return existing;
    }

    const session: DshResidentSession = {
      appSessionId: input.appSessionId,
      hostId: input.hostId,
      providerSessionId: input.providerSessionId ?? null,
      providerSessionLoaded: input.providerSessionLoaded ?? false,
      cwd: input.cwd ?? null,
      configOptions: [],
      activeTurn: null,
      turnSerial: 0,
    };
    this.sessions.set(session.appSessionId, session);
    this.index(session.appSessionId, session);
    return session;
  }

  get(appSessionId: string): DshResidentSession | undefined {
    return this.sessions.get(appSessionId);
  }

  require(appSessionId: string): DshResidentSession {
    const session = this.sessions.get(appSessionId);
    if (!session) throw notBoundError(appSessionId);
    return session;
  }

  forHost(hostId: string): DshResidentSession[] {
    const ids = this.byHostId.get(hostId);
    if (!ids) return [];
    return [...ids]
      .map((id) => this.sessions.get(id))
      .filter((session): session is DshResidentSession => session !== undefined);
  }

  forProviderSessionId(providerSessionId: string | undefined): DshResidentSession | null {
    if (!providerSessionId) return null;
    const appSessionId = this.byProviderSessionId.get(providerSessionId);
    return appSessionId ? this.sessions.get(appSessionId) ?? null : null;
  }

  /** Records the ACP id a conversation was created or resumed under. */
  attachProviderSession(session: DshResidentSession, providerSessionId: string): void {
    if (session.providerSessionId && session.providerSessionId !== providerSessionId) {
      this.byProviderSessionId.delete(session.providerSessionId);
    }
    session.providerSessionId = providerSessionId;
    this.byProviderSessionId.set(providerSessionId, session.appSessionId);
  }

  /** Starts the one prompt a conversation may run, or refuses with the busy code. */
  beginTurn(
    appSessionId: string,
    writer: ProviderRuntimeWriter | null,
    blockKey: string,
  ): DshActiveTurn {
    const session = this.require(appSessionId);
    if (session.activeTurn) throw busyError(session);

    let resolvePrompt: (outcome: DshTurnOutcome) => void = () => {};
    const prompt = new Promise<DshTurnOutcome>((resolve) => {
      resolvePrompt = resolve;
    });
    let settled = false;
    const turn: DshActiveTurn = {
      writer,
      providerSessionId: session.providerSessionId,
      blockKey,
      cancelled: false,
      prompt,
      settle(outcome: DshTurnOutcome) {
        if (settled) return;
        settled = true;
        resolvePrompt(outcome);
      },
    };
    session.activeTurn = turn;
    return turn;
  }

  /** Settles the turn in flight and frees the conversation for the next prompt. */
  settleTurn(appSessionId: string, outcome: DshTurnOutcome): void {
    const session = this.sessions.get(appSessionId);
    if (!session?.activeTurn) return;
    const turn = session.activeTurn;
    session.activeTurn = null;
    turn.settle(outcome);
  }

  /** Detaches the application session; the ACP process is untouched. */
  remove(appSessionId: string): void {
    const session = this.sessions.get(appSessionId);
    if (!session) return;
    if (session.providerSessionId) this.byProviderSessionId.delete(session.providerSessionId);
    this.byHostId.get(session.hostId)?.delete(appSessionId);
    this.sessions.delete(appSessionId);
  }

  private index(appSessionId: string, session: DshResidentSession): void {
    if (session.providerSessionId) {
      this.byProviderSessionId.set(session.providerSessionId, appSessionId);
    }
    let ids = this.byHostId.get(session.hostId);
    if (!ids) {
      ids = new Set<string>();
      this.byHostId.set(session.hostId, ids);
    }
    ids.add(appSessionId);
  }
}

/** A snapshot of one bound conversation, for callers that must not hold live state. */
export type DshResidentSessionReading = {
  appSessionId: string;
  hostId: string;
  providerSessionId: string | null;
  cwd: string | null;
  configOptions: DshAcpConfigOption[];
  active: boolean;
  turnSerial: number;
};
