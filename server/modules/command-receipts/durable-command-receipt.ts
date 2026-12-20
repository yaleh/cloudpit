/**
 * Durable command receipt — the identity and state-transition CONTRACT (GOAL-071 / AC-547).
 *
 * GOAL-045 owns the in-process delivery/turn semantics; this module freezes their CROSS-RESTART
 * successor contract: which facts Cloudpit can know about a command, the ids those facts are keyed
 * by, and the allowed transitions. No prompt, transcript or tool payload is stored — a receipt is
 * evidence POINTERS plus the command's identity.
 *
 * THE FIVE IDENTIFIERS, distinct roles, never interchangeable: `clientCorrelationId` (the caller's
 * opaque request/idempotency label), `commandId` (Cloudpit's durable command id, the receipt key),
 * `deliveryId` (the host-minted `commandUuid`, which IS the context-events
 * `SessionDeliveryCorrelation.deliveryId` — ONE identity), `runId` (the run-registry turn id), and
 * `providerMessageId` (the provider's own message id — external evidence, never Cloudpit-minted).
 * This is the RESOLVED fact, so it never stores the SPEC §8.3 backfill where `runId === deliveryId`.
 *
 * STATES: accepted (written before ack) · dispatching (marker before the provider call) · queued /
 * running (PROVIDER stated) · succeeded / failed (provider-stated terminals) · cancelled (Cloudpit
 * withdrew it) · unknown (not knowable, e.g. an old boot's non-terminal row). `unknown` is NOT
 * `failed` and is NEVER auto-replayed. A provider-attributed fact requires provider-observed
 * evidence; `unknown` requires restart-adjudication evidence; a duplicate terminal is idempotent,
 * a conflicting second terminal is refused.
 */

export const COMMAND_RECEIPT_STATES = [
  'accepted', 'dispatching', 'queued', 'running', 'succeeded', 'failed', 'cancelled', 'unknown',
] as const;
export type CommandReceiptState = (typeof COMMAND_RECEIPT_STATES)[number];

/** States after which no automatic transition may happen; a duplicate of the same one is a no-op. */
export const TERMINAL_COMMAND_STATES = ['succeeded', 'failed', 'cancelled', 'unknown'] as const;
/** States that assert something only the provider can have observed. */
export const PROVIDER_OBSERVED_STATES = ['queued', 'running', 'succeeded', 'failed'] as const;

export type CommandEvidenceKind = 'cloudpit-local' | 'provider-observed' | 'restart-adjudication';

/** The five identifier roles. `null` means "not bound yet", never "same as another id". */
export type CommandIdentifiers = {
  readonly clientCorrelationId: string | null;
  readonly commandId: string;
  readonly deliveryId: string | null;
  readonly runId: string | null;
  readonly providerMessageId: string | null;
};
/** An evidence POINTER, never a payload: a ref plus who stated the fact. */
export type CommandReceiptEvidence = {
  readonly kind: CommandEvidenceKind;
  readonly ref: string;
  readonly providerMessageId: string | null;
};
export type CommandReceiptTransition = {
  /** `null` only for the accepting write that creates the receipt. */
  readonly from: CommandReceiptState | null;
  readonly to: CommandReceiptState;
  readonly evidence: CommandReceiptEvidence;
  readonly at: string;
};
export type CommandReceipt = {
  readonly identifiers: CommandIdentifiers;
  readonly state: CommandReceiptState;
  /** The target the context-events delivery ledger recorded, or `null` before dispatch. */
  readonly targetSessionId: string | null;
  readonly history: readonly CommandReceiptTransition[];
};

export type CommandReceiptContractErrorCode = 'invalid-input' | 'identifier-collapsed' | 'identity-rebind'
  | 'illegal-transition' | 'missing-provider-evidence' | 'missing-adjudication-evidence'
  | 'provider-evidence-on-local-fact' | 'unknown-not-replayable' | 'auto-replay-forbidden';

export class CommandReceiptContractError extends Error {
  readonly code: CommandReceiptContractErrorCode;
  constructor(code: CommandReceiptContractErrorCode, message: string) {
    super(message); this.name = 'CommandReceiptContractError'; this.code = code;
  }
}

/** The explicit legal-transition table; `isLegalTransition` is derived from THIS table. Forward
 * stages may be SKIPPED; a terminal only accepts itself (idempotent), never another terminal. */
export const LEGAL_TRANSITIONS: Readonly<Record<CommandReceiptState, readonly CommandReceiptState[]>> = {
  accepted: ['dispatching', 'queued', 'running', 'succeeded', 'failed', 'cancelled', 'unknown'],
  dispatching: ['queued', 'running', 'succeeded', 'failed', 'cancelled', 'unknown'],
  queued: ['running', 'succeeded', 'failed', 'cancelled', 'unknown'],
  running: ['succeeded', 'failed', 'cancelled', 'unknown'],
  succeeded: ['succeeded'], failed: ['failed'], cancelled: ['cancelled'], unknown: ['unknown'],
};

export function isTerminalState(state: CommandReceiptState): boolean {
  return (TERMINAL_COMMAND_STATES as readonly string[]).includes(state);
}
export function isLegalTransition(from: CommandReceiptState, to: CommandReceiptState): boolean {
  return LEGAL_TRANSITIONS[from].includes(to);
}

/** `unknown` is deliberately its own outcome; it is NOT a failure. */
export type CommandOutcome = 'pending' | 'succeeded' | 'failed' | 'cancelled' | 'unknown';
export function classifyCommandOutcome(state: CommandReceiptState): CommandOutcome {
  if (state === 'succeeded' || state === 'failed' || state === 'cancelled' || state === 'unknown') return state;
  return 'pending';
}
export function isFailureState(state: CommandReceiptState): boolean {
  return state === 'failed';
}

/** What replay is allowed (human decisions only): `forbidden` for `unknown` (never infer an
 * outcome) and `succeeded`; `in-flight` for a non-terminal; `manual-retry` for failed/cancelled. */
export type CommandReplayPolicy = 'forbidden' | 'in-flight' | 'manual-retry';
export function replayPolicy(state: CommandReceiptState): CommandReplayPolicy {
  if (state === 'unknown' || state === 'succeeded') return 'forbidden';
  if (state === 'failed' || state === 'cancelled') return 'manual-retry';
  return 'in-flight';
}
/** No state authorizes automatic replay; `unknown` is the sharpest case and gets its own error. */
export function canAutoReplay(_state: CommandReceiptState): boolean {
  return false;
}
export function requestAutoReplay(receipt: CommandReceipt): never {
  if (receipt.state === 'unknown') {
    throw new CommandReceiptContractError('unknown-not-replayable',
      'A command whose outcome is unknown is never automatically replayed; it is manual-review data.');
  }
  throw new CommandReceiptContractError('auto-replay-forbidden',
    `A command in state "${receipt.state}" is not eligible for automatic replay.`);
}

function requireNonEmpty(value: string, field: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new CommandReceiptContractError('invalid-input', `${field} must be a non-empty string.`);
  }
  return value;
}

/** The five roles must name five different things; only `commandId` is mandatory. Collapsing the
 * client correlation into the execution id (or reusing another id) is refused. */
export function assertIdentifiersDistinct(identifiers: CommandIdentifiers): void {
  requireNonEmpty(identifiers.commandId, 'commandId');
  const seen = new Map<string, string>();
  const entries: Array<[string, string | null]> = [
    ['clientCorrelationId', identifiers.clientCorrelationId],
    ['commandId', identifiers.commandId],
    ['deliveryId', identifiers.deliveryId],
    ['runId', identifiers.runId],
    ['providerMessageId', identifiers.providerMessageId],
  ];
  for (const [role, value] of entries) {
    if (value === null) continue;
    requireNonEmpty(value, role);
    const previous = seen.get(value);
    if (previous !== undefined) {
      throw new CommandReceiptContractError('identifier-collapsed',
        `${role} and ${previous} hold the same value; the five command identifiers are distinct roles.`);
    }
    seen.set(value, role);
  }
}

export type AcceptCommandInput = {
  commandId: string;
  clientCorrelationId?: string;
  at: string;
  /** The accept write's evidence pointer (e.g. the row this creates). */
  evidenceRef: string;
};

/** Creates the receipt in `accepted`: the durable fact written before control.send returns. */
export function acceptCommand(input: AcceptCommandInput): CommandReceipt {
  const identifiers: CommandIdentifiers = {
    clientCorrelationId:
      input.clientCorrelationId === undefined ? null : requireNonEmpty(input.clientCorrelationId, 'clientCorrelationId'),
    commandId: requireNonEmpty(input.commandId, 'commandId'),
    deliveryId: null,
    runId: null,
    providerMessageId: null,
  };
  assertIdentifiersDistinct(identifiers);
  return {
    identifiers,
    state: 'accepted',
    targetSessionId: null,
    history: [{
      from: null, to: 'accepted',
      evidence: { kind: 'cloudpit-local', ref: requireNonEmpty(input.evidenceRef, 'evidenceRef'), providerMessageId: null },
      at: requireNonEmpty(input.at, 'at'),
    }],
  };
}

/** The context-events delivery identity a dispatch binds — the same value, not a second ledger. */
export type CommandDeliveryBinding = { deliveryId: string; targetSessionId: string };
export type CommandTransitionInput = {
  to: CommandReceiptState;
  at: string;
  evidenceKind: CommandEvidenceKind;
  evidenceRef: string;
  /** Only legal on provider-observed evidence. */
  providerMessageId?: string;
  /** Bind the delivery identity exactly when this transition is the dispatch. */
  delivery?: CommandDeliveryBinding;
  /** Bind the run id once the delivery's turn opens. */
  runId?: string;
};

function requiredEvidenceKind(to: CommandReceiptState): CommandEvidenceKind {
  if ((PROVIDER_OBSERVED_STATES as readonly string[]).includes(to)) return 'provider-observed';
  if (to === 'unknown') return 'restart-adjudication';
  return 'cloudpit-local';
}
function bindIdentity(current: string | null, next: string | undefined, role: string): string | null {
  if (next === undefined) return current;
  requireNonEmpty(next, role);
  if (current !== null && current !== next) {
    throw new CommandReceiptContractError('identity-rebind', `${role} is already bound and cannot change.`);
  }
  return next;
}

/** Applies one fact: a NEW receipt, or the SAME receipt for a duplicate terminal (idempotent). */
export function applyCommandTransition(receipt: CommandReceipt, input: CommandTransitionInput): CommandReceipt {
  if (!(COMMAND_RECEIPT_STATES as readonly string[]).includes(input.to)) {
    throw new CommandReceiptContractError('invalid-input', `unknown target state "${String(input.to)}".`);
  }
  if (input.providerMessageId !== undefined && input.evidenceKind !== 'provider-observed') {
    throw new CommandReceiptContractError('provider-evidence-on-local-fact',
      'A providerMessageId may only be bound by provider-observed evidence.');
  }
  const required = requiredEvidenceKind(input.to);
  if (input.evidenceKind !== required) {
    const code: CommandReceiptContractErrorCode = required === 'restart-adjudication'
      ? 'missing-adjudication-evidence' : 'missing-provider-evidence';
    throw new CommandReceiptContractError(code, `Transition to "${input.to}" requires ${required} evidence; got ${input.evidenceKind}.`);
  }
  if (!isLegalTransition(receipt.state, input.to)) {
    throw new CommandReceiptContractError('illegal-transition', `"${receipt.state}" -> "${input.to}" is not a legal command transition.`);
  }
  // A duplicate terminal fact is idempotent: validated above, but nothing changes.
  if (isTerminalState(receipt.state) && receipt.state === input.to) return receipt;

  const identifiers: CommandIdentifiers = {
    clientCorrelationId: receipt.identifiers.clientCorrelationId,
    commandId: receipt.identifiers.commandId,
    deliveryId: bindIdentity(receipt.identifiers.deliveryId, input.delivery?.deliveryId, 'deliveryId'),
    runId: bindIdentity(receipt.identifiers.runId, input.runId, 'runId'),
    providerMessageId: bindIdentity(receipt.identifiers.providerMessageId, input.providerMessageId, 'providerMessageId'),
  };
  assertIdentifiersDistinct(identifiers);
  const targetSessionId = input.delivery === undefined
    ? receipt.targetSessionId : bindIdentity(receipt.targetSessionId, input.delivery.targetSessionId, 'targetSessionId');
  return {
    identifiers,
    state: input.to,
    targetSessionId,
    history: [
      ...receipt.history,
      {
        from: receipt.state, to: input.to,
        evidence: { kind: input.evidenceKind, ref: requireNonEmpty(input.evidenceRef, 'evidenceRef'), providerMessageId: input.providerMessageId ?? null },
        at: requireNonEmpty(input.at, 'at'),
      },
    ],
  };
}
