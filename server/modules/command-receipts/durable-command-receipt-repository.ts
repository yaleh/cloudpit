/**
 * The durable, database-backed command-receipt repository (GOAL-071 / AC-548).
 *
 * This is the composition seam the AC calls "production combination": the pure state machine in
 * `durable-command-receipt.ts` is driven over the REAL SQLite tables via the observation
 * subpackage barrel, never over an in-memory fake. `accepted` is written before control.send can
 * return, a duplicate terminal is idempotent, and the NEXT boot's adjudicator turns a
 * post-dispatch non-terminal row into `unknown` — carrying an explicit reason and an evidence
 * reference — instead of replaying it. `unknown` stays manual-review data: nothing here can
 * dispatch a command whose outcome the host does not know.
 *
 * A receipt is evidence POINTERS plus identity; no prompt, assistant, tool or transcript payload
 * is ever handed to the database layer.
 */
import {
  durableCommandReceiptDb,
  type CommandReceiptRow,
  type CommandReceiptTransitionRow,
} from '@/modules/database/index.js';

import {
  applyCommandTransition,
  acceptCommand,
  CommandReceiptContractError,
  type CommandEvidenceKind,
  type CommandReceipt,
  type CommandReceiptState,
  type CommandTransitionInput,
} from './durable-command-receipt.js';

/** Default bound: two weeks of receipts, matching the observation/audit retention horizon. */
const DEFAULT_RETENTION_MS = 14 * 24 * 60 * 60 * 1000;

/**
 * A non-terminal state a command reaches only AFTER the host dispatched it. Such a row cannot be
 * known on the next boot (the provider owned the outcome), so the adjudicator flips it to
 * `unknown`. A pre-dispatch `accepted` row is left alone: it was never sent, so nothing is
 * unknowable — but it is still never auto-dispatched by this module.
 */
const POST_DISPATCH_NON_TERMINAL_STATES: readonly CommandReceiptState[] = [
  'dispatching',
  'queued',
  'running',
];

export type DurableCommandReceiptRepositoryOptions = {
  /** The current boot's id; recorded on rows this boot accepts and named by adjudication reasons. */
  bootId: string;
  /** Injected clock (epoch ms). The default reads the wall clock once per call. */
  now?: () => number;
  /** How long a receipt is retained before `sweepExpired` may remove it. */
  retentionMs?: number;
};

export type AcceptDurableCommandInput = {
  commandId: string;
  clientCorrelationId?: string;
  /** Override the accept instant (ISO-8601); the caller's clock is the only clock. */
  at?: string;
  evidenceRef?: string;
};

export type AdjudicatePriorBootInput = {
  /** The boot whose rows are being adjudicated; defaults to each row's own `boot_id`. */
  priorBootId?: string;
  at?: string;
  /** Explicit reason persisted beside the `unknown` transition. */
  reason?: string;
  evidenceRef?: string;
};

export type PriorBootAdjudication = {
  /** Post-dispatch non-terminal commands that became `unknown`. */
  unknown: string[];
  /** Pre-dispatch (`accepted`) commands left untouched (still never auto-dispatched). */
  kept: string[];
};

export type DurableCommandReceiptRepository = {
  accept(input: AcceptDurableCommandInput): CommandReceipt;
  read(commandId: string): CommandReceipt | null;
  transition(commandId: string, input: CommandTransitionInput): CommandReceipt;
  adjudicatePriorBoot(input?: AdjudicatePriorBootInput): PriorBootAdjudication;
  listNonTerminal(): CommandReceipt[];
  sweepExpired(at?: number): number;
};

function toIso(ms: number): string {
  return new Date(ms).toISOString();
}

function toMs(iso: string): number {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) {
    throw new CommandReceiptContractError('invalid-input', `"${iso}" is not a valid ISO instant.`);
  }
  return ms;
}

/** Rebuild the pure contract receipt from its persisted row + ordered transitions. */
function receiptFromRows(
  row: CommandReceiptRow,
  transitions: CommandReceiptTransitionRow[],
): CommandReceipt {
  return {
    identifiers: {
      clientCorrelationId: row.client_correlation_id,
      commandId: row.command_id,
      deliveryId: row.delivery_id,
      runId: row.run_id,
      providerMessageId: row.provider_message_id,
    },
    state: row.state as CommandReceiptState,
    targetSessionId: row.target_session_id,
    history: transitions.map((transition) => ({
      from: transition.from_state === null ? null : (transition.from_state as CommandReceiptState),
      to: transition.to_state as CommandReceiptState,
      evidence: {
        kind: transition.evidence_kind as CommandEvidenceKind,
        ref: transition.evidence_ref,
        providerMessageId: transition.provider_message_id,
      },
      at: toIso(transition.at),
    })),
  };
}

export function createDurableCommandReceiptRepository(
  options: DurableCommandReceiptRepositoryOptions,
): DurableCommandReceiptRepository {
  const { bootId } = options;
  const now = options.now ?? (() => Date.now());
  const retentionMs = options.retentionMs ?? DEFAULT_RETENTION_MS;

  function read(commandId: string): CommandReceipt | null {
    const row = durableCommandReceiptDb.readReceiptRow(commandId);
    if (row === null) return null;
    return receiptFromRows(row, durableCommandReceiptDb.readTransitions(commandId));
  }

  function readOrThrow(commandId: string): CommandReceipt {
    const receipt = read(commandId);
    if (receipt === null) {
      throw new CommandReceiptContractError('invalid-input', `no command receipt exists for "${commandId}".`);
    }
    return receipt;
  }

  /** Persist the newest history entry; `adjudication` carries the restart reason on an `unknown`. */
  function persist(
    current: CommandReceipt,
    next: CommandReceipt,
    adjudication?: { reason: string; evidenceRef: string },
  ): void {
    const latest = next.history[next.history.length - 1];
    const at = toMs(latest.at);
    const inserted = durableCommandReceiptDb.appendTransition({
      commandId: next.identifiers.commandId,
      seq: next.history.length - 1,
      fromState: latest.from,
      toState: latest.to,
      evidenceKind: latest.evidence.kind,
      evidenceRef: latest.evidence.ref,
      providerMessageId: latest.evidence.providerMessageId,
      at,
      snapshot: {
        state: next.state,
        clientCorrelationId: next.identifiers.clientCorrelationId,
        deliveryId: next.identifiers.deliveryId,
        runId: next.identifiers.runId,
        providerMessageId: next.identifiers.providerMessageId,
        targetSessionId: next.targetSessionId,
        updatedAt: at,
        adjudicationReason: adjudication?.reason ?? null,
        adjudicationEvidenceRef: adjudication?.evidenceRef ?? null,
      },
    });
    if (!inserted) {
      throw new Error(
        `command "${current.identifiers.commandId}" already recorded a "${latest.to}" transition — refusing a second terminal fact`,
      );
    }
  }

  return {
    accept(input: AcceptDurableCommandInput): CommandReceipt {
      const at = input.at ?? toIso(now());
      const evidenceRef = input.evidenceRef ?? `command-receipts:accept:${input.commandId}`;
      const receipt = acceptCommand({
        commandId: input.commandId,
        clientCorrelationId: input.clientCorrelationId,
        at,
        evidenceRef,
      });
      const atMs = toMs(at);
      durableCommandReceiptDb.insertAccepted({
        commandId: receipt.identifiers.commandId,
        clientCorrelationId: receipt.identifiers.clientCorrelationId,
        state: receipt.state,
        bootId,
        createdAt: atMs,
        updatedAt: atMs,
        retainUntil: atMs + retentionMs,
        evidenceKind: 'cloudpit-local',
        evidenceRef,
        at: atMs,
      });
      return receipt;
    },

    read,

    transition(commandId: string, input: CommandTransitionInput): CommandReceipt {
      const current = readOrThrow(commandId);
      const next = applyCommandTransition(current, input);
      // The contract returns the SAME receipt for a duplicate terminal; persist nothing then.
      if (next === current) return current;
      persist(current, next);
      return next;
    },

    adjudicatePriorBoot(input: AdjudicatePriorBootInput = {}): PriorBootAdjudication {
      const at = input.at ?? toIso(now());
      const unknown: string[] = [];
      const kept: string[] = [];
      for (const row of durableCommandReceiptDb.listNonTerminalReceipts()) {
        const state = row.state as CommandReceiptState;
        if (!POST_DISPATCH_NON_TERMINAL_STATES.includes(state)) {
          kept.push(row.command_id);
          continue;
        }
        const priorBoot = input.priorBootId ?? row.boot_id;
        const reason = input.reason
          ?? `prior boot ${priorBoot} ended with command in "${state}"; its outcome is not knowable and it is never automatically replayed`;
        const evidenceRef = input.evidenceRef
          ?? `restart-adjudication:${bootId}:command_receipts/${row.command_id}`;
        const current = receiptFromRows(row, durableCommandReceiptDb.readTransitions(row.command_id));
        const next = applyCommandTransition(current, {
          to: 'unknown',
          at,
          evidenceKind: 'restart-adjudication',
          evidenceRef,
        });
        persist(current, next, { reason, evidenceRef });
        unknown.push(row.command_id);
      }
      return { unknown, kept };
    },

    listNonTerminal(): CommandReceipt[] {
      return durableCommandReceiptDb.listNonTerminalReceipts().map((row) =>
        receiptFromRows(row, durableCommandReceiptDb.readTransitions(row.command_id)),
      );
    },

    sweepExpired(at: number = now()): number {
      return durableCommandReceiptDb.sweepExpired(at);
    },
  };
}
