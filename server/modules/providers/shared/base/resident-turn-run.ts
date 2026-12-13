import type {
  HostResidentLaunch,
  HostTurnInput,
  ProcessHost,
  ProviderRuntimeContext,
  ProviderRuntimeWriter,
} from '@/shared/types.js';
import { AppError } from '@/shared/utils.js';

/**
 * The resident-turn entry every one-process-per-session ACP host driver runs.
 *
 * WHY THIS EXISTS. `AgyHostDriver.run` and `CodebuddyHostDriver.run` were the
 * same eight statements — find the live host, cold-start it once, fail closed
 * when it still is not there, dispatch, read the session — differing only in
 * the provider label and the `*_HOST_NOT_STARTED` code. archguard reported them
 * as one clone group. The driver supplies its own private verbs; this module
 * only sequences them.
 */
export type ResidentTurnRunOptions<Session> = {
  /** Host driver label for the fail-closed sentence (`Agy` / `Codebuddy`). */
  providerLabel: string;
  /** The stable code the driver reports when no host could be started. */
  notStartedErrorCode: string;
  appSessionId: string;
  turn: HostTurnInput;
  writer: ProviderRuntimeWriter;
  context: ProviderRuntimeContext;
  /** The driver's live-host lookup (null when the session has no resident host). */
  liveHostFor: (appSessionId: string) => ProcessHost | null;
  /** The driver's cold-start path; its own result is discarded. */
  startResidentSession: (
    appSessionId: string,
    launch: HostResidentLaunch,
  ) => Promise<unknown>;
  /** The driver's turn dispatch. */
  dispatchTurn: (
    host: ProcessHost,
    appSessionId: string,
    turn: HostTurnInput,
    writer: ProviderRuntimeWriter | null,
  ) => Promise<void>;
  /** The driver's session reading, returned to the runtime. */
  readSession: (appSessionId: string) => Session;
};

/**
 * Opens the session's own host when it is cold, dispatches one turn into it and
 * returns the resulting reading. A host that still cannot be found after the
 * start is a programming error (the manager accepted the open but reported no
 * host), reported rather than retried.
 */
export async function runResidentTurn<Session>(
  options: ResidentTurnRunOptions<Session>,
): Promise<Session> {
  let host = options.liveHostFor(options.appSessionId);
  if (!host) {
    await options.startResidentSession(options.appSessionId, {
      options: options.turn.options ?? {},
      context: options.context,
    });
    host = options.liveHostFor(options.appSessionId);
  }
  if (!host) {
    throw new AppError(
      `${options.providerLabel}HostDriver.run was called before a host was started.`,
      { code: options.notStartedErrorCode, statusCode: 409 },
    );
  }
  await options.dispatchTurn(host, options.appSessionId, options.turn, options.writer);
  return options.readSession(options.appSessionId);
}
