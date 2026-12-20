/**
 * Control-plane wiring for durable command receipts (GOAL-071 / AC-549).
 *
 * The ONE place a transport's accepted send becomes a durable fact. Every front end
 * (WebSocket `chat.send`, MCP `session_send`, scheduled sends, the liaison relay) reaches
 * the process's single `chatControl.send`; this module decorates THAT object once, so no
 * adapter writes its own ledger and no adapter can forget to. The receipt is `accepted`
 * before the decorated `send` returns, then bound to the delivery/turn identities the
 * control service actually answered with — the same delivery id the context-events ledger
 * records, never a second delivery identity.
 *
 * The reads are deliberately separate ports:
 *   · `run_get` reads the receipt for the id it was handed when the live registry has
 *     already forgotten it (a restarted/expired run), so a caller learns the command's
 *     durable state instead of only "not found";
 *   · the peer-delivery reader checks the SAME receipt the accepted send wrote, so a
 *     `peer_result` chain is proven against one store instead of a second ledger.
 *
 * Failure containment: a durable-write failure never refuses a send the control service
 * already dispatched. The decorated result then states `commandId: null` — the honest
 * "this layer could not name the durable command" — exactly as `deliveryId: null` names
 * an unnameable delivery.
 */
import { randomUUID } from 'node:crypto';

import { getConnection } from '@/modules/database/index.js';

import { classifyCommandOutcome, replayPolicy, type CommandReceipt } from './durable-command-receipt.js';
import {
  createDurableCommandReceiptRepository,
  type DurableCommandReceiptRepository,
} from './durable-command-receipt-repository.js';

/** The structural control seam the decorator wraps: only `send` is read/written. */
export type CommandReceiptControlSeam = {
  send(
    caller: unknown,
    input: { sessionId: string; clientCorrelationId?: string | null },
  ): Promise<{ ok: boolean; deliveryId?: string | null; runId?: string | null }>;
};

/** The accepted-send write the decorator performs through the durable repository. */
export type CommandReceiptSink = {
  /** Creates the receipt in `accepted`; returns the durable command id (or null on failure). */
  accept(input: { clientCorrelationId: string | null; sessionId: string }): string | null;
  /** Binds the delivery/turn the control service answered with onto the receipt. */
  bindDispatch(
    commandId: string,
    input: { deliveryId: string | null; runId: string | null; sessionId: string },
  ): void;
};

/** Builds the sink over the durable repository. Pure composition; no I/O at construction. */
export function createCommandReceiptSink(
  repository: DurableCommandReceiptRepository,
  options: { now?: () => number; mintCommandId?: () => string } = {},
): CommandReceiptSink {
  const now = options.now ?? Date.now;
  const mintCommandId = options.mintCommandId ?? randomUUID;
  const at = (): string => new Date(now()).toISOString();
  return {
    accept({ clientCorrelationId, sessionId }) {
      const commandId = mintCommandId();
      repository.accept({
        commandId,
        at: at(),
        evidenceRef: `control.send:${sessionId}:accepted`,
        ...(clientCorrelationId === null ? {} : { clientCorrelationId }),
      });
      return commandId;
    },
    bindDispatch(commandId, { deliveryId, runId, sessionId }) {
      // No identity to bind: the receipt honestly stays `accepted`. A send whose
      // delivery and turn are both unnameable is exactly the case that must not invent one.
      if (deliveryId === null && runId === null) return;
      repository.transition(commandId, {
        to: 'dispatching',
        at: at(),
        evidenceKind: 'cloudpit-local',
        evidenceRef: `control.send:${sessionId}:dispatch`,
        ...(deliveryId === null
          ? {}
          : { delivery: { deliveryId, targetSessionId: sessionId } }),
        ...(runId === null ? {} : { runId }),
      });
    },
  };
}

/** The durable answer a caller reads back for a live-memory miss / peer-delivery check. */
export type DurableCommandReceiptReading = {
  commandId: string;
  state: string;
  outcome: string;
  replayPolicy: string;
  deliveryId: string | null;
  runId: string | null;
};

/** Projects the contract receipt onto the narrow reading an external reader is handed. */
export function projectCommandReceipt(receipt: CommandReceipt): DurableCommandReceiptReading {
  return {
    commandId: receipt.identifiers.commandId,
    state: receipt.state,
    outcome: classifyCommandOutcome(receipt.state),
    replayPolicy: replayPolicy(receipt.state),
    deliveryId: receipt.identifiers.deliveryId,
    runId: receipt.identifiers.runId,
  };
}

/** The by-identity reads `run_get` and the peer-delivery arm answer from. */
export type CommandReceiptReadPort = {
  findByDeliveryId(deliveryId: string): CommandReceipt | null;
  findByRunId(runId: string): CommandReceipt | null;
};

/** The fixed column names the by-identity lookup may select — never caller text. */
const IDENTITY_COLUMN = { delivery: 'delivery_id', run: 'run_id' } as const;

/**
 * Builds the read port over the shipped receipt tables.
 *
 * The receipt is keyed by `commandId`; a run/delivery id is a BOUND identity, so the lookup
 * reads the newest receipt that bound it and then reads that receipt back through the one
 * repository (the same state machine, no second projection). A blank id and an unreadable
 * database answer null: an absent receipt is a reading, not an exception.
 */
export function createCommandReceiptReadPort(
  repository: DurableCommandReceiptRepository,
): CommandReceiptReadPort {
  function lookup(column: (typeof IDENTITY_COLUMN)[keyof typeof IDENTITY_COLUMN], value: string): CommandReceipt | null {
    if (typeof value !== 'string' || value.trim().length === 0) return null;
    try {
      const row = getConnection()
        .prepare(
          `SELECT command_id FROM command_receipts WHERE ${column} = ? ORDER BY updated_at DESC, command_id DESC LIMIT 1`,
        )
        .get(value) as { command_id?: unknown } | undefined;
      const commandId = row?.command_id;
      return typeof commandId === 'string' ? repository.read(commandId) : null;
    } catch {
      return null;
    }
  }
  return {
    findByDeliveryId: (deliveryId) => lookup(IDENTITY_COLUMN.delivery, deliveryId),
    findByRunId: (runId) => lookup(IDENTITY_COLUMN.run, runId),
  };
}

/** The identity a miss was read through: exactly one of the two (SPEC §8.2). */
export type CommandReceiptIdentityQuery = { runId?: string; deliveryId?: string };

/** The narrow by-identity seam a miss reader may be handed (structurally the read port). */
export type CommandReceiptLookup = Pick<CommandReceiptReadPort, 'findByDeliveryId' | 'findByRunId'>;

/**
 * Reads the durable receipt for a miss, or null when the mount carries no receipt port /
 * the named id bound nothing. Never throws: a miss is already an error, and the durable
 * reading is an enrichment of it, never a second failure.
 */
export function readDurableReceiptForMiss(
  query: CommandReceiptIdentityQuery,
  receipts: CommandReceiptLookup | undefined,
): DurableCommandReceiptReading | null {
  if (receipts === undefined) return null;
  try {
    const receipt =
      query.deliveryId !== undefined
        ? receipts.findByDeliveryId(query.deliveryId)
        : query.runId !== undefined
          ? receipts.findByRunId(query.runId)
          : null;
    return receipt === null ? null : projectCommandReceipt(receipt);
  } catch {
    return null;
  }
}

/**
 * Wraps a control service so every accepted send writes its durable receipt first.
 *
 * The decorator is intentionally signature-preserving: all other verbs pass through the
 * wrapped object untouched, and the returned `send` result carries an additive
 * `commandId`. The receipt is accepted AFTER the control service answered (so the write
 * happens before THIS `send` returns to its transport) and bound to the identities it
 * answered with.
 */
export function withDurableCommandReceipts<T extends object>(
  control: T,
  receipts: CommandReceiptSink,
): T {
  const inner = control as unknown as CommandReceiptControlSeam;
  const send = async (...args: Parameters<CommandReceiptControlSeam['send']>) => {
    const input = args[1];
    const result = await inner.send(...args);
    if (!result.ok) return result;
    let commandId: string | null = null;
    try {
      commandId = receipts.accept({
        clientCorrelationId: input.clientCorrelationId ?? null,
        sessionId: input.sessionId,
      });
      if (commandId !== null) {
        receipts.bindDispatch(commandId, {
          deliveryId: result.deliveryId ?? null,
          runId: result.runId ?? null,
          sessionId: input.sessionId,
        });
      }
    } catch (error) {
      commandId = null;
      console.error(
        `[CommandReceipts] durable receipt write failed for session "${input.sessionId}"`,
        { error: error instanceof Error ? error.message : String(error) },
      );
    }
    return { ...result, commandId };
  };
  return { ...control, send } as unknown as T;
}

/**
 * One-call composition for a process root: build the durable repository, the sink and the
 * decorator over the given control service. The returned control's sends write receipts;
 * the SAME tables are read back by `createCommandReceiptReadPort` wherever a reader mounts.
 */
export function createDurableCommandReceiptControl<T extends object>(
  control: T,
  options: { bootId: string; now?: () => number },
): T {
  const repository = createDurableCommandReceiptRepository({
    bootId: options.bootId,
    ...(options.now === undefined ? {} : { now: options.now }),
  });
  return withDurableCommandReceipts(control, createCommandReceiptSink(repository));
}
