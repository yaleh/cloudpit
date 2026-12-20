/**
 * The durable command-receipt CONTRACT criteria (GOAL-071 / AC-547).
 *
 * WHAT IS REAL HERE. The pure production contract (`durable-command-receipt.ts`) is driven
 * directly — no fake state machine — and the delivery identity is bridged from the REAL
 * context-events ledger (`createSessionControlLedger` + `deliveryIdentityOf`), so the test proves
 * the receipt references the one delivery id the ledger recorded rather than a second id.
 *
 * THE READINGS, in the order the AC names them:
 *
 *   · the five identifier roles are distinct, and collapsing the client correlation into the
 *     command (execution) id — or the delivery/run ids into each other — is refused;
 *   · the legal-transition table is explicit and matches the pinned expectation member-for-member;
 *   · a duplicate terminal transition is idempotent (same receipt, history does not grow);
 *   · `unknown` is not `failed`, is not auto-replayable, and is not a replay needle for the
 *     automatic path.
 *
 * Run directly:
 *   npx tsx --tsconfig server/tsconfig.json --test \
 *     server/modules/command-receipts/tests/durable-command-receipt-contract.test.ts
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  COMMAND_RECEIPT_STATES,
  CommandReceiptContractError,
  LEGAL_TRANSITIONS,
  acceptCommand,
  applyCommandTransition,
  canAutoReplay,
  classifyCommandOutcome,
  isFailureState,
  isLegalTransition,
  isTerminalState,
  replayPolicy,
  requestAutoReplay,
  type CommandReceipt,
  type CommandReceiptState,
} from '@/modules/command-receipts/index.js';
import { createSessionControlLedger, deliveryIdentityOf } from '@/modules/context-events/index.js';

const NOW = '2026-12-21T00:00:00.000Z';
const LATER = '2026-12-21T00:00:01.000Z';

function acceptedReceipt(commandId = 'cmd-1', clientCorrelationId = 'client-corr-1'): CommandReceipt {
  return acceptCommand({ commandId, clientCorrelationId, at: NOW, evidenceRef: 'receipt-row:cmd-1' });
}

function expectContractError(fn: () => unknown, code: string): void {
  try {
    fn();
  } catch (error) {
    assert.ok(error instanceof CommandReceiptContractError, `expected a contract error, got ${String(error)}`);
    assert.equal(error.code, code);
    return;
  }
  assert.fail(`expected a CommandReceiptContractError with code ${code}`);
}

test('the five identifier roles are distinct and collapsing one into another fails closed', () => {
  const receipt = acceptedReceipt();
  assert.deepEqual(Object.keys(receipt.identifiers).sort(), [
    'clientCorrelationId',
    'commandId',
    'deliveryId',
    'providerMessageId',
    'runId',
  ]);
  assert.equal(receipt.identifiers.commandId, 'cmd-1');
  assert.equal(receipt.identifiers.clientCorrelationId, 'client-corr-1');
  assert.equal(receipt.identifiers.deliveryId, null);
  assert.equal(receipt.identifiers.runId, null);
  assert.equal(receipt.identifiers.providerMessageId, null);

  // Collapsing the client correlation into the execution (command) id is refused at accept time.
  expectContractError(() => acceptedReceipt('same-id', 'same-id'), 'identifier-collapsed');

  // Reusing the delivery id as the command id, or the run id as the delivery id, is refused too.
  expectContractError(
    () =>
      applyCommandTransition(receipt, {
        to: 'dispatching',
        at: LATER,
        evidenceKind: 'cloudpit-local',
        evidenceRef: 'dispatch-marker',
        delivery: { deliveryId: 'cmd-1', targetSessionId: 'session-b' },
      }),
    'identifier-collapsed',
  );
  const dispatched = applyCommandTransition(receipt, {
    to: 'dispatching',
    at: LATER,
    evidenceKind: 'cloudpit-local',
    evidenceRef: 'dispatch-marker',
    delivery: { deliveryId: 'delivery-1', targetSessionId: 'session-b' },
  });
  expectContractError(
    () =>
      applyCommandTransition(dispatched, {
        to: 'running',
        at: LATER,
        evidenceKind: 'provider-observed',
        evidenceRef: 'provider:started',
        runId: 'delivery-1',
      }),
    'identifier-collapsed',
  );
});

test('the legal-transition table is explicit and matches the intended semantics member-for-member', () => {
  const expected: Record<CommandReceiptState, CommandReceiptState[]> = {
    accepted: ['dispatching', 'queued', 'running', 'succeeded', 'failed', 'cancelled', 'unknown'],
    dispatching: ['queued', 'running', 'succeeded', 'failed', 'cancelled', 'unknown'],
    queued: ['running', 'succeeded', 'failed', 'cancelled', 'unknown'],
    running: ['succeeded', 'failed', 'cancelled', 'unknown'],
    succeeded: ['succeeded'],
    failed: ['failed'],
    cancelled: ['cancelled'],
    unknown: ['unknown'],
  };
  assert.deepEqual(LEGAL_TRANSITIONS, expected);

  // The derivation is the table itself, for every ordered pair of states.
  for (const from of COMMAND_RECEIPT_STATES) {
    for (const to of COMMAND_RECEIPT_STATES) {
      assert.equal(isLegalTransition(from, to), expected[from].includes(to), `${from} -> ${to}`);
    }
  }

  // Terminal states only accept themselves; a conflicting terminal is an illegal transition.
  assert.equal(isLegalTransition('succeeded', 'failed'), false);
  assert.equal(isLegalTransition('unknown', 'dispatching'), false);
  assert.equal(isTerminalState('unknown'), true);
  assert.equal(isTerminalState('running'), false);
});

test('forward transitions accept the proper evidence and refuse invented provider facts', () => {
  const accepted = acceptedReceipt();
  const dispatched = applyCommandTransition(accepted, {
    to: 'dispatching',
    at: LATER,
    evidenceKind: 'cloudpit-local',
    evidenceRef: 'dispatch-marker',
    delivery: { deliveryId: 'delivery-1', targetSessionId: 'session-b' },
  });
  assert.equal(dispatched.state, 'dispatching');
  assert.equal(dispatched.identifiers.deliveryId, 'delivery-1');
  assert.equal(dispatched.targetSessionId, 'session-b');

  // Inventing provider queue evidence from a local write fails closed.
  expectContractError(
    () =>
      applyCommandTransition(dispatched, {
        to: 'queued',
        at: LATER,
        evidenceKind: 'cloudpit-local',
        evidenceRef: 'nothing-but-a-local-write',
      }),
    'missing-provider-evidence',
  );
  // A provider message id may not ride on a local fact either.
  expectContractError(
    () =>
      applyCommandTransition(dispatched, {
        to: 'queued',
        at: LATER,
        evidenceKind: 'cloudpit-local',
        evidenceRef: 'local',
        providerMessageId: 'provider-msg-1',
      }),
    'provider-evidence-on-local-fact',
  );

  const queued = applyCommandTransition(dispatched, {
    to: 'queued',
    at: LATER,
    evidenceKind: 'provider-observed',
    evidenceRef: 'provider:queue-ack',
  });
  const running = applyCommandTransition(queued, {
    to: 'running',
    at: LATER,
    evidenceKind: 'provider-observed',
    evidenceRef: 'provider:started',
  });
  const succeeded = applyCommandTransition(running, {
    to: 'succeeded',
    at: LATER,
    evidenceKind: 'provider-observed',
    evidenceRef: 'provider:result-ok',
    providerMessageId: 'provider-msg-1',
    runId: 'run-1',
  });
  assert.equal(succeeded.state, 'succeeded');
  assert.equal(succeeded.identifiers.providerMessageId, 'provider-msg-1');
  assert.equal(succeeded.identifiers.runId, 'run-1');
  assert.equal(succeeded.history.length, 5);

  // A bound identity cannot silently change.
  expectContractError(
    () =>
      applyCommandTransition(dispatched, {
        to: 'running',
        at: LATER,
        evidenceKind: 'provider-observed',
        evidenceRef: 'provider:started',
        delivery: { deliveryId: 'delivery-2', targetSessionId: 'session-b' },
      }),
    'identity-rebind',
  );
});

test('a duplicate terminal transition is idempotent', () => {
  const succeeded = applyCommandTransition(acceptedReceipt(), {
    to: 'succeeded',
    at: LATER,
    evidenceKind: 'provider-observed',
    evidenceRef: 'provider:result-ok',
  });
  assert.equal(succeeded.state, 'succeeded');
  const duplicate = applyCommandTransition(succeeded, {
    to: 'succeeded',
    at: '2026-12-21T00:00:02.000Z',
    evidenceKind: 'provider-observed',
    evidenceRef: 'provider:result-ok-again',
  });
  // Idempotent means the SAME receipt, not a second terminal row.
  assert.equal(duplicate, succeeded);
  assert.equal(duplicate.history.length, succeeded.history.length);

  // A CONFLICTING second terminal is refused, not absorbed.
  expectContractError(
    () =>
      applyCommandTransition(succeeded, {
        to: 'failed',
        at: LATER,
        evidenceKind: 'provider-observed',
        evidenceRef: 'provider:result-late-fail',
      }),
    'illegal-transition',
  );
});

test('unknown is not failed and is never automatically replayed', () => {
  const unknown = applyCommandTransition(acceptedReceipt(), {
    to: 'unknown',
    at: LATER,
    evidenceKind: 'restart-adjudication',
    evidenceRef: 'boot-2:sweep-row-7',
  });
  assert.equal(unknown.state, 'unknown');
  assert.equal(classifyCommandOutcome('unknown'), 'unknown');
  assert.equal(isFailureState('unknown'), false);
  assert.equal(isFailureState('failed'), true);
  assert.equal(replayPolicy('unknown'), 'forbidden');
  assert.equal(canAutoReplay('unknown'), false);

  // No automatic transition out of unknown, and no automatic replay call succeeds.
  expectContractError(
    () =>
      applyCommandTransition(unknown, {
        to: 'dispatching',
        at: LATER,
        evidenceKind: 'cloudpit-local',
        evidenceRef: 'retry',
      }),
    'illegal-transition',
  );
  expectContractError(() => requestAutoReplay(unknown), 'unknown-not-replayable');

  // unknown also requires adjudication evidence, not a local write.
  expectContractError(
    () =>
      applyCommandTransition(acceptedReceipt(), {
        to: 'unknown',
        at: LATER,
        evidenceKind: 'cloudpit-local',
        evidenceRef: 'local',
      }),
    'missing-adjudication-evidence',
  );
});

test('the receipt binds the SAME delivery identity the context-events ledger recorded', () => {
  const ledger = createSessionControlLedger({ bootId: 'boot-1', now: () => 1_800_000_000_000 });
  const record = ledger.recordDeliveryCorrelation({
    deliveryId: 'command-uuid-9',
    correlationId: 'client-corr-1',
    sourceSessionId: 'session-a',
    targetSessionId: 'session-b',
  });
  const identity = deliveryIdentityOf(record);
  assert.equal(identity.deliveryId, record.deliveryId);

  const receipt = applyCommandTransition(acceptedReceipt(), {
    to: 'dispatching',
    at: LATER,
    evidenceKind: 'cloudpit-local',
    evidenceRef: 'dispatch-marker',
    delivery: { deliveryId: identity.deliveryId, targetSessionId: identity.targetSessionId },
  });

  // One delivery identity: the receipt's delivery id is the ledger's, and the target comes with it.
  assert.equal(receipt.identifiers.deliveryId, identity.deliveryId);
  assert.equal(receipt.identifiers.deliveryId, ledger.readDeliveryCorrelation('command-uuid-9')?.deliveryId);
  assert.equal(receipt.targetSessionId, identity.targetSessionId);
  // The receipt does not carry a second correlation ledger or a second delivery record.
  assert.equal(Object.prototype.hasOwnProperty.call(receipt.identifiers, 'correlationId'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(receipt, 'correlation'), false);
});
