import os from 'node:os';
import path from 'node:path';

import { AgyAcpConnection, type AgyAcpLaunch } from '@/modules/providers/list/agy/acp/agy-acp-connection.js';
import { AgyAcpClient } from '@/modules/providers/list/agy/acp/agy-acp-client.js';
import {
  agyResidentLaunchFacts,
  agyResidentProfileLaunch,
  type AgyResidentProfileResolution,
} from '@/modules/providers/list/agy/host/resident/agy-resident-launch.js';
import { AppError, readObjectRecord } from '@/shared/utils.js';

/**
 * EXPERIMENT-ONLY (AC-507): the native ACP `session/fork` experiment.
 *
 * The PRODUCT fork path is no longer this verb. agy's `session/fork` is a split
 * store (the child transcript keeps only the suffix; the retained prefix — and
 * any subagent/checkpoint records — stays in the parent/child private SQLite),
 * so loading the child cannot rebuild the context. The shipped branch is
 * `AgyForkProvider` over the app-owned private-store copy (AC-505/AC-506), and
 * the AC-507 real acceptance proved it never sends `session/fork`. This file is
 * kept as an experiment-only record of the measured native behavior; nothing in
 * the product imports it.
 *
 * @experiment-only
 *
 * The short-lived `session/fork` process behind an agy edit-and-resend.
 *
 * WHY A SEPARATE PROCESS. The app's resident driver owns a long-lived `agy acp`
 * child for the conversation being edited, and the edit gateway closes that host
 * before this runs (`chat-edit-preparation`). The fork itself is a one-shot ACP
 * verb, so it gets its own process, launched with the SAME session profile the
 * turn would have used — gateway auth, URL, wire protocol and secret in the
 * child environment only, cwd the session's project path — and the process is
 * closed once the new provider session id is known. Nothing is written to agy's
 * private logs or per-conversation SQLite.
 *
 * CAPABILITY GATE. `initialize` advertises `agentCapabilities.sessionCapabilities
 * .fork` on 1.5.29/1.5.30. When it does not, a non-first-prompt edit is not
 * supported and this service refuses BEFORE any binding change (`EDIT_NOT_SUPPORTED`)
 * — the caller must not start a replacement run. The reading is cached per
 * service instance because it is a property of the installed build, and the
 * probe is a process launch, not a cheap query.
 *
 * The returned transcript path is the measured
 * `brain/<newId>/.system_generated/logs/transcript_full.jsonl`. The file may not
 * exist until the replacement turn runs; the projection reader treats a missing
 * child transcript as "prefix only".
 */

/** What the fork needs from the session being edited. */
export type AgyEditForkRequest = {
  /** The current provider session (the one being branched). */
  providerSessionId: string;
  /** The session's project directory; also the ACP cwd. */
  projectPath: string;
  /** Provider step id the fork cuts at, e.g. `step-2` (inclusive of its turn). */
  forkMessageId: string;
  /**
   * The stored session model. Carried for the launch record only: agy's model
   * is applied per ACP session and the fork inherits the parent's selection
   * (measured 1.5.30), so it is never re-applied here.
   */
  model?: string | null;
  /**
   * The stored effort. Carried for the launch record only: 1.5.30 advertises no
   * effort config option, so there is nothing to apply (measured).
   */
  effort?: string | null;
  /** The persisted agy service profile the session runs under. */
  serviceProfileId?: string | null;
};

/** The branch that replaces the session's binding. */
export type AgyEditForkResult = {
  /** The NEW provider session id returned by `session/fork`. */
  providerSessionId: string;
  /** Where the child transcript lives (may not exist until the next turn). */
  transcriptPath: string;
};

export type AgyEditForkService = {
  /**
   * Whether this build advertises `sessionCapabilities.fork`.
   *
   * Rejects when the probe process cannot be launched/initialized; a caller
   * that treats editing as optional should answer "not supported" rather than
   * start a run it cannot complete.
   */
  advertisesFork(): Promise<boolean>;
  /** Forks the conversation, or rejects before any side effect. */
  fork(input: AgyEditForkRequest): Promise<AgyEditForkResult>;
};

export type AgyEditForkServiceDeps = {
  /** Starts one connection; defaults to a real `agy acp` process. */
  createConnection?: (launch: AgyAcpLaunch) => AgyAcpConnection;
  /** Resolves the launch profile; defaults to the settings document. */
  resolveProfileLaunch?: (options: Record<string, unknown>) => AgyResidentProfileResolution;
  /** Where a child provider session's transcript lives. */
  resolveTranscriptPath?: (providerSessionId: string) => string;
  /** Window for each request inside the short-lived child. */
  requestTimeoutMs?: number;
};

/** The measured default window for a one-shot fork (no turn runs in the child). */
const DEFAULT_FORK_REQUEST_TIMEOUT_MS = 30_000;

/**
 * Where a provider session's transcript lives.
 *
 * The measured layout is
 * `$HOME/.gemini/antigravity-cli/brain/<id>/.system_generated/logs/transcript_full.jsonl`.
 * The literal is RESTATED here rather than imported from
 * `sessions/agy-summaries-db.ts`: `sessions` already imports this host service
 * for its edit facet, and importing `sessions` back would close the
 * `host <-> sessions` directory SCC AC-394 pins as empty. Precedent:
 * `agy-profile-catalog.ts` restates the settings path for the same reason.
 */
function defaultAgyTranscriptPath(providerSessionId: string): string {
  return path.join(
    os.homedir(),
    '.gemini',
    'antigravity-cli',
    'brain',
    providerSessionId,
    '.system_generated',
    'logs',
    'transcript_full.jsonl',
  );
}

/**
 * Whether `initialize` advertised the fork capability.
 *
 * The advertised shape is `{agentCapabilities:{sessionCapabilities:{fork:{}}}}`
 * on 1.5.29/1.5.30; presence of the key is the contract (the value is an empty
 * object today). Read defensively — a missing/renamed shape is "not
 * advertised", never a crash.
 */
export function readAgyForkCapability(initializeResult: unknown): boolean {
  const root = readObjectRecord(initializeResult);
  const agentCapabilities = readObjectRecord(root?.agentCapabilities);
  const sessionCapabilities = readObjectRecord(agentCapabilities?.sessionCapabilities);
  return sessionCapabilities !== null
    && Object.prototype.hasOwnProperty.call(sessionCapabilities, 'fork');
}

/** Reads the new session id out of a `session/fork` reply, refusing a blank one. */
function readForkedSessionId(result: unknown): string {
  const record = readObjectRecord(result);
  const sessionId = typeof record?.sessionId === 'string' ? record.sessionId.trim() : '';
  if (!sessionId) {
    throw new AppError('agy session/fork returned no provider session id.', {
      code: 'AGY_EDIT_FORK_NO_SESSION',
      statusCode: 502,
    });
  }
  return sessionId;
}

export function createAgyEditForkService(
  deps: AgyEditForkServiceDeps = {},
): AgyEditForkService {
  const requestTimeoutMs = deps.requestTimeoutMs ?? DEFAULT_FORK_REQUEST_TIMEOUT_MS;
  const createConnection = deps.createConnection
    ?? ((launch: AgyAcpLaunch) => new AgyAcpConnection({ launch, requestTimeoutMs }));
  const resolveProfileLaunch = deps.resolveProfileLaunch ?? agyResidentProfileLaunch;
  const resolveTranscriptPath = deps.resolveTranscriptPath ?? defaultAgyTranscriptPath;

  /** The last successful capability reading; null until one is taken. */
  let advertised: boolean | null = null;

  /** Launch facts for one session's profile, with the secret only in child env. */
  function launchFor(input: Pick<AgyEditForkRequest, 'projectPath' | 'serviceProfileId'>): {
    launch: AgyAcpLaunch;
    authMethod: AgyResidentProfileResolution['authMethod'];
  } {
    const options: Record<string, unknown> = {
      cwd: input.projectPath,
      projectPath: input.projectPath,
      ...(input.serviceProfileId ? { serviceProfileId: input.serviceProfileId } : {}),
    };
    const profile = resolveProfileLaunch(options);
    const facts = profile.gateway
      ? agyResidentLaunchFacts(options, { endpointEnv: {}, profileEnv: profile.environment })
      : agyResidentLaunchFacts(options);
    return { launch: facts, authMethod: profile.authMethod };
  }

  /** Runs `body` against one short-lived connection, always ending the process. */
  async function withClient<T>(
    input: Pick<AgyEditForkRequest, 'projectPath' | 'serviceProfileId'>,
    body: (
      client: AgyAcpClient,
      connection: AgyAcpConnection,
      authMethod: AgyResidentProfileResolution['authMethod'],
    ) => Promise<T>,
  ): Promise<T> {
    const { launch, authMethod } = launchFor(input);
    const connection = createConnection(launch);
    const client = new AgyAcpClient(connection);
    try {
      return await body(client, connection, authMethod);
    } finally {
      try {
        await connection.close();
      } catch {
        // The process is about to be gone either way; a close failure must not
        // mask the fork's own outcome.
      }
    }
  }

  return {
    async advertisesFork(): Promise<boolean> {
      if (advertised !== null) {
        return advertised;
      }
      // The capability is a launch fact, not a per-session one: a bare child
      // with no session answers `initialize` the same way. The cwd is irrelevant
      // to it, so the platform's home directory is enough for the probe.
      const launch = launchFor({ projectPath: process.cwd() }).launch;
      const connection = createConnection(launch);
      const client = new AgyAcpClient(connection);
      try {
        const init = await client.initialize();
        advertised = readAgyForkCapability(init);
        return advertised;
      } finally {
        try {
          await connection.close();
        } catch {
          // Same as above.
        }
      }
    },

    async fork(input: AgyEditForkRequest): Promise<AgyEditForkResult> {
      return withClient(input, async (client, _connection, authMethod) => {
        const init = await client.initialize();
        const forkAdvertised = readAgyForkCapability(init);
        advertised = forkAdvertised;
        if (!forkAdvertised) {
          throw new AppError(
            'This agy build does not advertise sessionCapabilities.fork; editing a message other than the first is not supported.',
            { code: 'EDIT_NOT_SUPPORTED', statusCode: 409 },
          );
        }

        await client.authenticate(authMethod);

        const forkResult = await client.forkSession({
          sessionId: input.providerSessionId,
          cwd: input.projectPath,
          messageId: input.forkMessageId,
          timeoutMs: requestTimeoutMs,
        });
        const providerSessionId = readForkedSessionId(forkResult);

        // Release the one-shot child conversation before the process ends. The
        // conversation itself persists on disk; the resident driver re-opens it
        // with `session/load` on the replacement turn.
        try {
          await client.closeSession(providerSessionId);
        } catch {
          // Best effort: the process is being torn down anyway and the binding
          // still points at the branch that really exists.
        }

        return {
          providerSessionId,
          transcriptPath: resolveTranscriptPath(providerSessionId),
        };
      });
    },
  };
}

/** The process-wide service. Provider instances may inject their own for tests. */
export const agyEditForkService: AgyEditForkService = createAgyEditForkService();
