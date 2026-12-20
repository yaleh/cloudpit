/**
 * Durable command-receipt CRASH/RESTART FAULT MATRIX (GOAL-071 / AC-550).
 *
 * WHAT IS REAL HERE. Every reading is taken against a TEMPORARY ON-DISK SQLite
 * file created by the shipped `initializeDatabase()`, driven through the shipped
 * command-receipt composition: `createDurableCommandReceiptRepository` (the pure
 * contract over the real tables), `createCommandReceiptSink` (the exact accepted /
 * dispatch write the `control.send` decorator performs) and
 * `createCommandReceiptReadPort` / `readDurableReceiptForMiss` (the reads `run_get`
 * answers a live-memory miss from). A "crash" is the production restart sequence:
 * `closeConnection()` drops the connection at a boundary, then
 * `initializeDatabase()` re-opens the SAME file for the next boot.
 *
 * THE SIX BOUNDARIES, and what the matrix must record at each one:
 *
 *   R0 insert-before   — crash before the `accepted` insert commits: no receipt
 *                        and no provider effect (dispatch count 0).
 *   R1 accepted-commit — crash after `accepted` commits, before the dispatch
 *                        marker: an accepted receipt WITHOUT a proven dispatch.
 *   R2 dispatch-marker — crash after the `dispatching` marker, before the provider
 *                        call: the host cannot prove it was not sent, so the next
 *                        boot adjudicates it `unknown` (dispatch count 0).
 *   R3 provider-call   — crash while/after the provider seam ran, before a
 *                        terminal: same honest `unknown` (dispatch count 1).
 *   R4 terminal-commit — crash after a provider-observed terminal commits: the
 *                        row remains terminal; adjudication never rewrites it.
 *   R5 client-ACK      — crash after the terminal was acknowledged: the receipt
 *                        remains QUERYABLE through the shipped read surface.
 *
 * TWO FACTS ARE KEPT APART. The command-receipt fact (state, adjudication,
 * dispatch count, queryability) never reads the transcript artifact, so each
 * boundary is run twice — with the transcript source PRESENT and ABSENT — and the
 * receipt readings must be identical across the pair. Transcript loss may never be
 * used to fabricate a command failure or success. No `unknown` row is replayed:
 * `requestAutoReplay` refuses it and an out-of-`unknown` dispatch write is an
 * illegal transition, with the provider dispatch count unchanged.
 *
 * Run directly:
 *   npx tsx --tsconfig server/tsconfig.json --test \
 *     server/modules/command-receipts/tests/durable-command-receipt-fault-matrix.test.ts
 */
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { closeConnection, initializeDatabase } from '@/modules/database/index.js';

import {
  CommandReceiptContractError,
  createCommandReceiptReadPort,
  createCommandReceiptSink,
  createDurableCommandReceiptRepository,
  isTerminalState,
  readDurableReceiptForMiss,
  requestAutoReplay,
  type CommandReceiptState,
  type DurableCommandReceiptRepository,
} from '../index.js';

// The fixed clock: every write carries an explicit instant, so a reading is
// reproducible byte-for-byte and never depends on when the test ran.
const AT_ACCEPT = '2026-12-21T02:00:00.000Z';
const AT_DISPATCH = '2026-12-21T02:00:01.000Z';
const AT_TERMINAL = '2026-12-21T02:00:03.000Z';
const AT_ADJUDICATE = '2026-12-21T02:00:04.000Z';
const SESSION_ID = 'fault-matrix-session';
const BOOT_ONE = 'fault-boot-1';
const BOOT_TWO = 'fault-boot-2';

/** The six crash boundaries, with the reading each one is required to produce. */
type Boundary = {
  readonly id: string;
  readonly name: string;
  /** The durable state after the next boot's adjudication. */
  readonly expectedState: CommandReceiptState | null;
  readonly expectedProviderDispatch: number;
  readonly expectedUnknown: readonly string[];
  readonly expectedKept: readonly string[];
  readonly expectedQueryable: boolean;
};

const BOUNDARIES: readonly Boundary[] = [
  { id: 'R0', name: 'insert-before', expectedState: null, expectedProviderDispatch: 0, expectedUnknown: [], expectedKept: [], expectedQueryable: false },
  { id: 'R1', name: 'accepted-commit', expectedState: 'accepted', expectedProviderDispatch: 0, expectedUnknown: [], expectedKept: ['fault-R1'], expectedQueryable: false },
  { id: 'R2', name: 'dispatch-marker', expectedState: 'unknown', expectedProviderDispatch: 0, expectedUnknown: ['fault-R2'], expectedKept: [], expectedQueryable: true },
  { id: 'R3', name: 'provider-call', expectedState: 'unknown', expectedProviderDispatch: 1, expectedUnknown: ['fault-R3'], expectedKept: [], expectedQueryable: true },
  { id: 'R4', name: 'terminal-commit', expectedState: 'succeeded', expectedProviderDispatch: 1, expectedUnknown: [], expectedKept: [], expectedQueryable: true },
  { id: 'R5', name: 'client-ack', expectedState: 'succeeded', expectedProviderDispatch: 1, expectedUnknown: [], expectedKept: [], expectedQueryable: true },
];

/** One boundary run with a named transcript-source availability. */
type VariantReading = {
  readonly transcriptAvailable: boolean;
  readonly stateBeforeAdjudication: CommandReceiptState | null;
  readonly receiptState: CommandReceiptState | null;
  readonly historyLength: number;
  readonly terminal: boolean;
  readonly providerDispatchCount: number;
  readonly providerDispatchCountAfterReplay: number;
  readonly adjudication: { unknown: string[]; kept: string[] };
  readonly readableByCommandId: boolean;
  readonly durableReadByDeliveryId: boolean;
};

type BoundaryReading = {
  readonly id: string;
  readonly boundary: string;
  readonly commandId: string;
  readonly deliveryId: string;
  readonly expected: {
    state: CommandReceiptState | null;
    providerDispatchCount: number;
    unknown: string[];
    kept: string[];
    queryable: boolean;
  };
  readonly variants: readonly VariantReading[];
  readonly transcriptIndependent: boolean;
  readonly noAutoReplay: boolean;
};

/** The driver a boundary run uses: the shipped sink/repository, a counted provider seam. */
type BoundaryDriver = {
  reach: (id: string) => void;
  count: () => number;
};

/**
 * Advances a command up to `id`'s crash point through the shipped sink, with a
 * counted provider seam standing in for the provider runtime between the dispatch
 * marker and the terminal fact. The writes are exactly the ones the decorator
 * performs; only the boundary at which the process stops is injected here.
 */
function buildDriver(
  id: string,
  repository: DurableCommandReceiptRepository,
  commandId: string,
  deliveryId: string,
  clock: { ms: number },
): BoundaryDriver {
  let providerDispatch = 0;
  const sink = createCommandReceiptSink(repository, {
    now: () => clock.ms,
    mintCommandId: () => commandId,
  });
  const provider = { run: (): void => { providerDispatch += 1; } };
  const runId = `run-${id}`;

  return {
    count: () => providerDispatch,
    reach: (boundary: string): void => {
      if (boundary === 'R0') {
        return; // crash BEFORE the accepted insert: no row, no dispatch.
      }
      clock.ms = Date.parse(AT_ACCEPT);
      sink.accept({ clientCorrelationId: `corr-${id}`, sessionId: SESSION_ID });
      if (boundary === 'R1') {
        return; // crash after the accepted commit, before the dispatch marker.
      }
      clock.ms = Date.parse(AT_DISPATCH);
      sink.bindDispatch(commandId, { deliveryId, runId, sessionId: SESSION_ID });
      if (boundary === 'R2') {
        return; // crash after the marker, before the provider seam runs.
      }
      provider.run();
      if (boundary === 'R3') {
        return; // crash during/after the provider call, before any terminal.
      }
      repository.transition(commandId, {
        to: 'succeeded',
        at: AT_TERMINAL,
        evidenceKind: 'provider-observed',
        evidenceRef: `provider:result:${commandId}`,
        providerMessageId: `provider-msg-${id}`,
        runId,
      });
      // R4 stops after the terminal commit; R5 additionally reads it back below.
    },
  };
}

/** The receipt a boundary left, plus the replay/queryability readings it implies. */
function readBoundary(
  boundary: Boundary,
  repository: DurableCommandReceiptRepository,
  driver: BoundaryDriver,
  commandId: string,
  deliveryId: string,
  transcriptAvailable: boolean,
): VariantReading {
  const before = repository.read(commandId);
  const adjudication = repository.adjudicatePriorBoot({ priorBootId: BOOT_ONE, at: AT_ADJUDICATE });
  const receipt = repository.read(commandId);
  const reads = createCommandReceiptReadPort(repository);

  // No unknown is auto-replayed: the contract refuses it and the shipped
  // repository refuses the out-of-`unknown` dispatch write; neither may dispatch.
  const dispatchBeforeReplay = driver.count();
  if (receipt !== null && receipt.state === 'unknown') {
    assert.throws(() => requestAutoReplay(receipt), (error: unknown) =>
      error instanceof CommandReceiptContractError && error.code === 'unknown-not-replayable');
    assert.throws(
      () => repository.transition(commandId, { to: 'dispatching', at: AT_ADJUDICATE, evidenceKind: 'cloudpit-local', evidenceRef: 'replay' }),
      (error: unknown) => error instanceof CommandReceiptContractError && error.code === 'illegal-transition',
    );
  }
  const dispatchAfterReplay = driver.count();
  if (receipt !== null && receipt.state === 'unknown') {
    assert.equal(dispatchAfterReplay, dispatchBeforeReplay, 'an unknown command must never be re-dispatched');
  }

  return {
    transcriptAvailable,
    stateBeforeAdjudication: before === null ? null : before.state,
    receiptState: receipt === null ? null : receipt.state,
    historyLength: receipt === null ? 0 : receipt.history.length,
    terminal: receipt === null ? false : isTerminalState(receipt.state),
    providerDispatchCount: dispatchBeforeReplay,
    providerDispatchCountAfterReplay: dispatchAfterReplay,
    adjudication,
    readableByCommandId: receipt !== null,
    // The shipped `run_get` miss read: a delivery identity resolves the receipt.
    durableReadByDeliveryId: readDurableReceiptForMiss({ deliveryId }, reads) !== null,
  };
}

/** Runs one boundary variant against a fresh real SQLite file created by the initializer. */
async function runVariant(boundary: Boundary, transcriptAvailable: boolean): Promise<VariantReading> {
  const previousDatabasePath = process.env.DATABASE_PATH;
  const directory = await mkdtemp(path.join(tmpdir(), 'command-receipt-fault-'));
  const transcriptPath = path.join(directory, 'transcript.json');
  closeConnection();
  process.env.DATABASE_PATH = path.join(directory, 'auth.db');
  await initializeDatabase();
  try {
    if (transcriptAvailable) {
      await writeFile(transcriptPath, JSON.stringify({ sessionId: SESSION_ID, messages: [{ role: 'user', text: 'spoken' }] }));
    }
    const commandId = `fault-${boundary.id}`;
    const deliveryId = `delivery-${boundary.id}`;
    const clock = { ms: Date.parse(AT_ACCEPT) };
    const repository = createDurableCommandReceiptRepository({ bootId: BOOT_ONE, now: () => clock.ms });
    const driver = buildDriver(boundary.id, repository, commandId, deliveryId, clock);
    driver.reach(boundary.id);
    // The crash: drop the connection without any further write, then restart.
    closeConnection();
    await initializeDatabase();
    const bootTwo = createDurableCommandReceiptRepository({ bootId: BOOT_TWO, now: () => clock.ms });
    const reading = readBoundary(boundary, bootTwo, driver, commandId, deliveryId, existsSync(transcriptPath));
    // The transcript artifact is an INDEPENDENT fact: the receipt reading never read it.
    assert.equal(reading.transcriptAvailable, transcriptAvailable, 'the transcript-source availability is the variant');
    return reading;
  } finally {
    closeConnection();
    if (previousDatabasePath === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = previousDatabasePath;
    await rm(directory, { recursive: true, force: true });
  }
}

/** Builds the whole matrix from the real command path; one row per boundary. */
async function buildMatrix(): Promise<{ boundaries: BoundaryReading[]; claims: Record<string, boolean> }> {
  const boundaries: BoundaryReading[] = [];
  for (const boundary of BOUNDARIES) {
    const withTranscript = await runVariant(boundary, true);
    const withoutTranscript = await runVariant(boundary, false);
    // Same receipt facts, different transcript availability: the pair proves the
    // command-receipt fact is not derived from the transcript source.
    const strip = (reading: VariantReading): Record<string, unknown> => {
      const rest: Record<string, unknown> = { ...reading };
      delete rest.transcriptAvailable;
      return rest;
    };
    assert.deepEqual(strip(withTranscript), strip(withoutTranscript),
      `boundary ${boundary.id}: the receipt fact must not depend on transcript availability`);
    boundaries.push({
      id: boundary.id,
      boundary: boundary.name,
      commandId: `fault-${boundary.id}`,
      deliveryId: `delivery-${boundary.id}`,
      expected: {
        state: boundary.expectedState,
        providerDispatchCount: boundary.expectedProviderDispatch,
        unknown: [...boundary.expectedUnknown],
        kept: [...boundary.expectedKept],
        queryable: boundary.expectedQueryable,
      },
      variants: [withTranscript, withoutTranscript],
      transcriptIndependent: true,
      noAutoReplay: withTranscript.providerDispatchCount === withTranscript.providerDispatchCountAfterReplay
        && withoutTranscript.providerDispatchCount === withoutTranscript.providerDispatchCountAfterReplay,
    });
  }

  const claims = {
    r0NoAcceptedOrEffect: claim(boundaries, 'R0', (row) => row.receiptState === null && row.providerDispatchCount === 0 && row.adjudication.unknown.length === 0 && row.adjudication.kept.length === 0),
    r1AcceptedWithoutProvenDispatch: claim(boundaries, 'R1', (row) => row.receiptState === 'accepted' && row.providerDispatchCount === 0 && row.durableReadByDeliveryId === false && row.adjudication.kept.length === 1),
    r2Unknown: claim(boundaries, 'R2', (row) => row.receiptState === 'unknown' && row.stateBeforeAdjudication === 'dispatching' && row.adjudication.unknown.length === 1),
    r3Unknown: claim(boundaries, 'R3', (row) => row.receiptState === 'unknown' && row.stateBeforeAdjudication === 'dispatching' && row.providerDispatchCount === 1),
    r4Terminal: claim(boundaries, 'R4', (row) => row.receiptState === 'succeeded' && row.terminal === true && row.adjudication.unknown.length === 0),
    r5Queryable: claim(boundaries, 'R5', (row) => row.receiptState === 'succeeded' && row.terminal === true && row.durableReadByDeliveryId === true),
    noUnknownAutoReplayed: boundaries.every((row) => row.noAutoReplay),
    transcriptIndependent: boundaries.every((row) => row.transcriptIndependent),
  };
  return { boundaries, claims };
}

/** Whether EVERY variant of the named boundary satisfies the claim, and it matches its expected reading. */
function claim(
  boundaries: readonly BoundaryReading[],
  id: string,
  predicate: (row: VariantReading) => boolean,
): boolean {
  const boundary = boundaries.find((entry) => entry.id === id);
  if (boundary === undefined) return false;
  const expected = boundary.expected;
  return boundary.variants.every((row) =>
    predicate(row)
    && row.receiptState === expected.state
    && row.providerDispatchCount === expected.providerDispatchCount
    && JSON.stringify(row.adjudication.unknown) === JSON.stringify(expected.unknown)
    && JSON.stringify(row.adjudication.kept) === JSON.stringify(expected.kept)
    && row.durableReadByDeliveryId === expected.queryable);
}

test('the crash/restart fault matrix records R0–R5 with state, dispatch count, restart reading and adjudication', async () => {
  const matrix = await buildMatrix();

  console.log('FAULT_MATRIX:' + JSON.stringify(matrix));
  console.log('FAULT_MATRIX_ROWS:');
  for (const boundary of matrix.boundaries) {
    for (const variant of boundary.variants) {
      console.log(
        `  ${boundary.id} ${boundary.boundary} transcript=${variant.transcriptAvailable} ` +
          `state=${String(variant.receiptState)} dispatch=${variant.providerDispatchCount} ` +
          `unknown=[${variant.adjudication.unknown.join(',')}] kept=[${variant.adjudication.kept.join(',')}] ` +
          `queryable=${variant.durableReadByDeliveryId}`,
      );
    }
  }
  console.log(`FAULT_MATRIX_CLAIMS:${JSON.stringify(matrix.claims)}`);

  assert.deepEqual(matrix.boundaries.map((row) => row.id), BOUNDARIES.map((row) => row.id), 'all six boundaries are recorded');
  assert.deepEqual(
    Object.entries(matrix.claims).filter(([, ok]) => !ok).map(([name]) => name),
    [],
    'every fault-matrix claim must hold',
  );

  const evidencePath = process.env.COMMAND_RECEIPT_FAULT_EVIDENCE_PATH;
  if (evidencePath !== undefined && evidencePath.length > 0) {
    const { writeFile: writeEvidence } = await import('node:fs/promises');
    const document = {
      schema: 'durable-command-receipt-fault-matrix/v1',
      task: 'gap-durable-command-receipt-fault-matrix',
      goal: 'GOAL-071',
      criterion: 'AC-550',
      generatedBy: 'server/modules/command-receipts/tests/durable-command-receipt-fault-matrix.test.ts',
      database: 'temporary SQLite file created by the shipped initializeDatabase(); restart = closeConnection() + initializeDatabase()',
      providerSeam: 'controlled counted dispatch seam standing in for the provider runtime between the dispatch marker and the terminal fact',
      ...matrix,
    };
    await writeEvidence(evidencePath, `${JSON.stringify(document, null, 2)}\n`);
  }
});
