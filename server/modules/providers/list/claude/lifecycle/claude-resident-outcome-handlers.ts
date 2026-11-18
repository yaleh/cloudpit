/**
 * The shipped reading handlers for `ClaudeResidentHostDriver` — the handler
 * TABLE and the reading API types, and nothing that runs a registry.
 *
 * Every handler body in this file was moved here verbatim from
 * `claude-host-driver.provider.ts` (the reading methods that used to be inlined
 * in the class). The move is a pure displacement: the expressions, the field
 * reads, the copies and the `null` answers are the originals, and the driver's
 * public methods are now one-line delegations to them. The criterion
 * `tests/claude-resident-outcome-registry.test.ts` spot-checks the simple
 * readings against the old answers and compares each handler's `source` with the
 * driver's own path.
 *
 * ## This file is the leaf half of the extension point
 *
 * The reading API types ({@link ClaudeResidentOutcomeName}, {@link
 * ClaudeResidentOutcomeContext}, {@link ClaudeResidentOutcomeHandler}, {@link
 * ClaudeResidentOutcomeDispatch}) and the shipped set ({@link
 * CLAUDE_RESIDENT_OUTCOME_HANDLERS}) live HERE; the registry class and the
 * factory that assembles it live in `claude-resident-outcome-registry.ts`. The
 * dependency runs one way — registry → this file — so this data module never
 * imports the behaviour module. That direction is pinned by the package-local
 * file-graph case in `server/shared/tests/server-import-cycle-budget.test.ts`
 * (case (k)), which also keeps the two files out of the package's residual SCC.
 *
 * Consumers: `claude-resident-outcome-registry.ts` (its factory registers this
 * table over a fresh registry) and the criterion above (which drives both the
 * shipped handlers and a probe registered from the test file).
 */
import { fileURLToPath } from 'node:url';

import {
  ledgerAnomalies,
  ledgerClosedTurns,
  ledgerDeliveries,
  ledgerForeign,
  ledgerPendingStart,
  ledgerTurn,
} from '@/modules/resident-ledger/index.js';
import type { AnyRecord, HostPendingQueuedInputs } from '@/shared/types.js';

import type {
  ResidentHostState
} from './resident-host.types.js';
import type {
  ClaudeResidentLedgerReading
} from './resident-ledger-runtime.js';
import type {
  ClaudeBusyInputReading,
  ClaudePermissionReading
} from './resident-process.types.js';
import type {
  ClaudeRemoteControlRefusal
} from './resident-settings.js';
import type {
  ClaudeResidentLifecycleReading,
  ClaudeUnattendedReading
} from './resident-turn.types.js';

/**
 * The reading kinds the driver dispatches.
 *
 * One name per public reading method, plus the two private state lookups
 * (`liveState`, `ledgerState`) that every other reading is built on. The union is
 * closed on purpose: a new reading is a new name here and a new handler beside
 * it, which is the visible diff this extension point exists to produce.
 */
export type ClaudeResidentOutcomeName =
  | 'unattendedReading'
  | 'busyInputReading'
  | 'ledgerReading'
  | 'queuedInputUuid'
  | 'pendingQueuedInputs'
  | 'startedQueuedCommands'
  | 'runInFlight'
  | 'lifecycleReading'
  | 'permissionReading'
  | 'remoteControlRefusal'
  | 'liveState'
  | 'ledgerState';

/**
 * The host state a reading is allowed to see.
 *
 * Deliberately two maps and nothing else: a handler reads host state through
 * this view, so moving a body out of the driver cannot quietly reach a driver
 * private it used to close over. `hosts` is the per-host state map keyed by host
 * id (iterated, exactly as the old `liveStateFor`/`ledgerStateFor` did), and
 * `refusals` is the Remote Control refusal log — the one reading whose subject
 * is a session with no host at all.
 */
export type ClaudeResidentOutcomeContext = {
  readonly hosts: ReadonlyMap<string, ResidentHostState>;
  readonly refusals: ReadonlyMap<string, ClaudeRemoteControlRefusal>;
};

/**
 * One registered reading.
 *
 * `label` is the registration's own name (distinct from the kind it answers, so
 * a probe can replace the shipped handler and still say who it is), and `source`
 * is the file the handler was defined in — the value the criterion compares
 * against the driver's own path to prove the handler came from outside it.
 */
export type ClaudeResidentOutcomeHandler<TResult = unknown> = {
  readonly name: ClaudeResidentOutcomeName;
  readonly label: string;
  readonly source: string;
  readonly handle: (context: ClaudeResidentOutcomeContext, appSessionId: string) => TResult;
};

/** What one dispatch answered, and which handler answered it. */
export type ClaudeResidentOutcomeDispatch<TResult> = {
  readonly handler: ClaudeResidentOutcomeHandler<TResult>;
  readonly value: TResult;
};

/**
 * The file this handler set was defined in.
 *
 * Read off the module's own URL rather than spelled as a literal, so the
 * criterion can compare it with the driver's own source path without either
 * side hard-coding a checkout location (and the comparison keeps working under
 * the compiled layout, where both end in `.js`).
 */
const HANDLERS_SOURCE = fileURLToPath(import.meta.url);

/**
 * The UTF-8 bytes of one queued frame's user text — moved here with
 * {@link pendingQueuedInputs}, its only caller.
 *
 * The frame is an SDK user message: `{ type:'user', message:{ role:'user',
 * content } }` where `content` is either the prompt string or the block array an
 * attachment-carrying turn expands to. Both shapes are read so the byte reading
 * describes the text the CLI is really holding, not the JSON envelope around it
 * — an envelope length would make the relay's budget and its own count disagree
 * by an order of magnitude. A frame with neither shape counts as zero: there are
 * no words to charge.
 */
function claudeQueuedFrameTextBytes(frame: AnyRecord): number {
  const content = (frame?.message as AnyRecord | undefined)?.content;
  if (typeof content === 'string') {
    return Buffer.byteLength(content, 'utf8');
  }
  if (Array.isArray(content)) {
    let bytes = 0;
    for (const block of content) {
      const text = (block as AnyRecord | undefined)?.text;
      if (typeof text === 'string') {
        bytes += Buffer.byteLength(text, 'utf8');
      }
    }
    return bytes;
  }
  return 0;
}

/** The live resident state for a session, or null when it has no process. */
function liveStateFor(context: ClaudeResidentOutcomeContext, appSessionId: string): ResidentHostState | null {
  for (const state of context.hosts.values()) {
    if (state.appSessionId === appSessionId && !state.closed) {
      return state;
    }
  }
  return null;
}

/**
 * The host state for a session whose ledger is still worth reading.
 *
 * The same lookup as {@link liveStateFor} with one difference, and it is the
 * difference between "what is this host doing" and "what did this host have
 * open when it stopped": a host that has ended — its stream finished under it,
 * or the manager closed it — keeps its ledger readable. Everything else the
 * driver reports is about a process it is still holding, which is why the live
 * readings refuse a closed host; the ledger is frozen at that point instead,
 * and it is the answer to "did anything stay open when it died?".
 */
function ledgerStateFor(context: ClaudeResidentOutcomeContext, appSessionId: string): ResidentHostState | null {
  for (const state of context.hosts.values()) {
    if (state.appSessionId === appSessionId) {
      return state;
    }
  }
  return null;
}

/** See {@link ClaudeUnattendedReading} on the driver — body moved verbatim. */
function unattendedReading(
  context: ClaudeResidentOutcomeContext,
  appSessionId: string,
): ClaudeUnattendedReading | null {
  const state = liveStateFor(context, appSessionId);
  if (!state) {
    return null;
  }

  const pushedUuids = [...state.pushedUuids];
  return {
    pushedUuids,
    lastPushedUuid: pushedUuids.at(-1) ?? null,
    unattendedCommandUuid: state.unattended?.commandUuid ?? state.lastUnattendedCommandUuid,
    initTools: [...state.initTools],
    backgroundTaskType: state.backgroundTaskType,
  };
}

/** See {@link ClaudeBusyInputReading} on the driver — body moved verbatim. */
function busyInputReading(
  context: ClaudeResidentOutcomeContext,
  appSessionId: string,
): ClaudeBusyInputReading | null {
  const state = liveStateFor(context, appSessionId);
  if (!state) {
    return null;
  }

  return {
    queuedInputs: state.queuedInputs.map((input) => ({ ...input, frame: { ...input.frame } })),
    lifecycle: [...state.lifecycle],
    controlFrames: state.controlFrames.map((entry) => ({ ...entry, frame: { ...entry.frame } })),
    controlResponses: [...state.controlResponses],
    resultTimes: [...state.resultTimes],
    sessionStateChanged: state.sessionStateChanged,
    roundsOpen: state.rounds.length,
    hostPid: state.process.pid,
  };
}

/** See {@link ClaudeResidentLedgerReading} on the driver — body moved verbatim. */
function ledgerReading(
  context: ClaudeResidentOutcomeContext,
  appSessionId: string,
): ClaudeResidentLedgerReading | null {
  const state = ledgerStateFor(context, appSessionId);
  if (!state) {
    return null;
  }

  const turn = ledgerTurn(state.turnLedger);
  return {
    deliveries: ledgerDeliveries(state.turnLedger).map((delivery) => ({
      deliveryId: delivery.commandUuid,
      state: delivery.state,
      reason: delivery.reason,
      turnId: delivery.turnId,
      runOpen: delivery.runOpen,
      owed: delivery.owed,
      enqueuedAt: delivery.enqueuedAt,
      startedAt: delivery.startedAt,
      endedAt: delivery.endedAt,
      priority: delivery.priority,
    })),
    foreign: [...ledgerForeign(state.turnLedger)],
    turn: turn
      ? {
          id: turn.id,
          kind: turn.kind,
          open: turn.open,
          ownerDeliveryId: turn.ownerDeliveryId,
          interruptRequested: turn.interruptRequested,
        }
      : null,
    closedTurns: ledgerClosedTurns(state.turnLedger).map((closed) => ({ ...closed })),
    pendingStart: ledgerPendingStart(state.turnLedger).map((delivery) => delivery.commandUuid),
    anomalies: ledgerAnomalies(state.turnLedger).map((anomaly) => ({ ...anomaly })),
    openRuns: ledgerDeliveries(state.turnLedger).filter((delivery) => delivery.runOpen).length,
  };
}

/** See `queuedInputUuid` on the driver — body moved verbatim. */
function queuedInputUuid(context: ClaudeResidentOutcomeContext, appSessionId: string): string | null {
  const state = liveStateFor(context, appSessionId);
  if (!state || state.closed) {
    return null;
  }

  for (let index = state.queuedInputs.length - 1; index >= 0; index -= 1) {
    const input = state.queuedInputs[index];
    if (input.startedAt === null) {
      return input.uuid;
    }
  }
  return null;
}

/** See `pendingQueuedInputs` on the driver — body moved verbatim. */
function pendingQueuedInputs(
  context: ClaudeResidentOutcomeContext,
  appSessionId: string,
): HostPendingQueuedInputs | null {
  const state = liveStateFor(context, appSessionId);
  if (!state) {
    return null;
  }

  // The CLI's own account of what has left the queue, by uuid: any of these
  // states means the message is no longer waiting, whatever `startedAt` says.
  const departed = new Set<string>();
  for (const event of state.lifecycle) {
    if (event.state !== 'queued') {
      departed.add(event.commandUuid);
    }
  }

  let items = 0;
  let bytes = 0;
  for (const input of state.queuedInputs) {
    if (input.startedAt !== null || departed.has(input.uuid)) {
      continue;
    }
    items += 1;
    bytes += claudeQueuedFrameTextBytes(input.frame);
  }
  return { items, bytes };
}

/** See `startedQueuedCommands` on the driver — body moved verbatim. */
function startedQueuedCommands(
  context: ClaudeResidentOutcomeContext,
  appSessionId: string,
): readonly string[] | null {
  const state = liveStateFor(context, appSessionId);
  if (!state) {
    return null;
  }

  const started: string[] = [];
  const seen = new Set<string>();
  for (const event of state.lifecycle) {
    if (event.state !== 'started' || seen.has(event.commandUuid)) {
      continue;
    }
    seen.add(event.commandUuid);
    started.push(event.commandUuid);
  }
  return started;
}

/** See `runInFlight` on the driver — body moved verbatim. */
function runInFlight(context: ClaudeResidentOutcomeContext, appSessionId: string): boolean | null {
  const state = liveStateFor(context, appSessionId);
  if (!state) {
    return null;
  }
  return state.rounds.length > 0;
}

/** See {@link ClaudeResidentLifecycleReading} on the driver — body moved verbatim. */
function lifecycleReading(
  context: ClaudeResidentOutcomeContext,
  appSessionId: string,
): ClaudeResidentLifecycleReading | null {
  const state = liveStateFor(context, appSessionId);
  if (!state) {
    return null;
  }

  return {
    hostId: state.hostId,
    crons: state.heldCrons.map((lease) => ({ ...lease })),
    backgroundTasks: state.heldBackgroundTasks.map((lease) => ({ ...lease })),
    unhandledSystemSubtypes: [...state.unhandledSystemSubtypes],
    cronsAuthoritative: state.cronsAuthoritative,
    tasksAuthoritative: state.tasksAuthoritative,
  };
}

/** See {@link ClaudePermissionReading} on the driver — body moved verbatim. */
function permissionReading(
  context: ClaudeResidentOutcomeContext,
  appSessionId: string,
): ClaudePermissionReading | null {
  const state = liveStateFor(context, appSessionId);
  if (!state) {
    return null;
  }

  return {
    permissionMode: state.permissions.mode,
    decisions: state.permissions.decisions.map((decision) => ({ ...decision })),
    lastConnectedCount: state.permissions.lastConnectedCount,
  };
}

/** See `remoteControlRefusal` on the driver — body moved verbatim. */
function remoteControlRefusal(
  context: ClaudeResidentOutcomeContext,
  appSessionId: string,
): ClaudeRemoteControlRefusal | null {
  return context.refusals.get(appSessionId) ?? null;
}

/** The two private lookups, registered like every other reading so the driver delegates them too. */
const liveState: ClaudeResidentOutcomeHandler<ResidentHostState | null> = {
  name: 'liveState',
  label: 'claude-resident.live-state',
  source: HANDLERS_SOURCE,
  handle: liveStateFor,
};

const ledgerState: ClaudeResidentOutcomeHandler<ResidentHostState | null> = {
  name: 'ledgerState',
  label: 'claude-resident.ledger-state',
  source: HANDLERS_SOURCE,
  handle: ledgerStateFor,
};

/**
 * Every shipped reading handler, keyed by the kind it answers.
 *
 * Exported as data so the criterion can enumerate the shipped set and assert
 * each handler's `source` is this file — the registration is a list a reader can
 * see, not a side effect hidden in an import. The factory that registers this
 * table over a fresh registry lives in `claude-resident-outcome-registry.ts`,
 * the behaviour half of the extension point.
 */
export const CLAUDE_RESIDENT_OUTCOME_HANDLERS: readonly ClaudeResidentOutcomeHandler[] = [
  liveState,
  ledgerState,
  {
    name: 'unattendedReading',
    label: 'claude-resident.unattended-reading',
    source: HANDLERS_SOURCE,
    handle: unattendedReading,
  },
  {
    name: 'busyInputReading',
    label: 'claude-resident.busy-input-reading',
    source: HANDLERS_SOURCE,
    handle: busyInputReading,
  },
  {
    name: 'ledgerReading',
    label: 'claude-resident.ledger-reading',
    source: HANDLERS_SOURCE,
    handle: ledgerReading,
  },
  {
    name: 'queuedInputUuid',
    label: 'claude-resident.queued-input-uuid',
    source: HANDLERS_SOURCE,
    handle: queuedInputUuid,
  },
  {
    name: 'pendingQueuedInputs',
    label: 'claude-resident.pending-queued-inputs',
    source: HANDLERS_SOURCE,
    handle: pendingQueuedInputs,
  },
  {
    name: 'startedQueuedCommands',
    label: 'claude-resident.started-queued-commands',
    source: HANDLERS_SOURCE,
    handle: startedQueuedCommands,
  },
  {
    name: 'runInFlight',
    label: 'claude-resident.run-in-flight',
    source: HANDLERS_SOURCE,
    handle: runInFlight,
  },
  {
    name: 'lifecycleReading',
    label: 'claude-resident.lifecycle-reading',
    source: HANDLERS_SOURCE,
    handle: lifecycleReading,
  },
  {
    name: 'permissionReading',
    label: 'claude-resident.permission-reading',
    source: HANDLERS_SOURCE,
    handle: permissionReading,
  },
  {
    name: 'remoteControlRefusal',
    label: 'claude-resident.remote-control-refusal',
    source: HANDLERS_SOURCE,
    handle: remoteControlRefusal,
  },
];
