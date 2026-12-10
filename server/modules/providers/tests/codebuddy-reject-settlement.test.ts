/**
 * codebuddy — a reject, an interrupt or a dead process must settle the tool row.
 *
 * Field reading this file pins: the operator rejected a Bash call, CodeBuddy
 * ended the turn `cancelled` with `_meta.outcome:"CANCELLED"` (NOT
 * `PERMISSION_DENIED`), and the sidebar went idle while the Bash row stayed
 * Running for 469.6s. Three independent mechanisms are therefore required:
 *
 *   (a) the permission bridge writes the denied result row AT THE DECISION, so
 *       the row does not depend on which spelling the turn ends with;
 *   (b) a terminal `tool_call_update` (`cancelled` / `error`) normalizes to a
 *       failed result and closes the call;
 *   (c) whatever is still open when the turn ends is swept with one failed
 *       "No result recorded" row before `complete` — the abort/crash/exit path.
 *
 * The history read is the second face: a transcript whose tail opens a call with
 * no result and whose session is not running reports `turnInterrupted`, while a
 * running session withholds it (a live call is not an interrupted one).
 *
 * The fake ACP child is the committed executable the shipped spawn path runs;
 * the real-app arm lives in `codebuddy-real-app-acceptance.test.ts`.
 *
 * Run directly:
 *   npx tsx --tsconfig server/tsconfig.json --test \
 *     server/modules/providers/tests/codebuddy-reject-settlement.test.ts
 */
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import type { IProviderHostDriverSink } from '@/shared/interfaces.js';
import type {
  NormalizedMessage,
  ProcessHost,
  ProviderRuntimeContext,
  ProviderRuntimeWriter,
  SessionBinding,
} from '@/shared/types.js';

import { createFakeCodebuddySandbox } from './helpers/fake-codebuddy-executable.js';

process.env.JWT_SECRET ??= 'codebuddy-reject-settlement-test-secret';
delete process.env.VITE_IS_PLATFORM;

const { CodebuddyHostDriver } = await import(
  '@/modules/providers/list/codebuddy/host/codebuddy-host-driver.js'
);
const {
  CodebuddyAcpConnection,
  spawnCodebuddyAcpTransport,
} = await import('@/modules/providers/list/codebuddy/acp/codebuddy-acp-transport.js');
const { normalizeCodebuddyAcpUpdate } = await import(
  '@/modules/providers/list/codebuddy/acp/codebuddy-acp-normalize.js'
);
const {
  createActiveTurn,
  drainOpenToolCalls,
  trackToolFrames,
} = await import('@/modules/providers/list/codebuddy/host/codebuddy-host-session-state.js');
const { createApprovalRequestsService } = await import(
  '@/modules/providers/shared/base/approval-requests.service.js'
);
const { CodebuddySessionsProvider } = await import(
  '@/modules/providers/list/codebuddy/sessions/codebuddy-sessions.js'
);
const { CodebuddySessionSynchronizer } = await import(
  '@/modules/providers/list/codebuddy/sessions/codebuddy-sessions.js'
);
const { closeConnection, initializeDatabase, sessionsDb } = await import(
  '@/modules/database/index.js'
);

type Frame = Record<string, unknown>;
type WrittenFrame = Frame & { id?: number | string; method?: string; params?: Frame; result?: Frame };

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(predicate: () => boolean, label: string, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() >= deadline) {
      throw new Error(`timed out waiting for ${label}`);
    }
    await wait(20);
  }
}

function createSink(): IProviderHostDriverSink {
  return {
    leaseAdded(): void {},
    leaseRemoved(): void {},
    activity(): void {},
    identity(): void {},
    exited(): void {},
  };
}

function createHost(appSessionId: string): ProcessHost {
  const binding: SessionBinding = {
    appSessionId,
    providerSessionId: null,
    state: 'idle',
    leases: [],
    lastActivityAt: Date.now(),
    peerName: null,
    detachReason: null,
  };
  return {
    hostId: `codebuddy-host-${appSessionId}`,
    provider: 'codebuddy',
    mode: 'resident',
    state: 'idle',
    pid: null,
    startedAt: Date.now(),
    bindings: new Map([[appSessionId, binding]]),
    closeReason: null,
    closeDetail: null,
    quietDeadlineAt: null,
    quietWindowStartAt: null,
  };
}

function createWriter(): ProviderRuntimeWriter & { frames: Frame[] } {
  const frames: Frame[] = [];
  return {
    frames,
    send(data: unknown): void {
      frames.push(data as Frame);
    },
    setSessionId(): void {},
  };
}

function createContext(): ProviderRuntimeContext {
  return {
    resolveProviderSessionId: () => null,
    resolveResumeModel: (_sessionId: string, requestedModel: string | null) => requestedModel ?? null,
    getProviderModels: async () => [],
    normalizeMessage: (raw: unknown) => raw,
    isProviderInstalled: async () => true,
  } as unknown as ProviderRuntimeContext;
}

const appSessionId = 'codebuddy-reject-settlement-session';

type Rig = {
  driver: InstanceType<typeof CodebuddyHostDriver>;
  host: ProcessHost;
  services: ReturnType<typeof createApprovalRequestsService>;
  sandbox: Awaited<ReturnType<typeof createFakeCodebuddySandbox>>;
  state: { connected: number };
  written: string[];
  inbound: string[];
  writer: ProviderRuntimeWriter & { frames: Frame[] };
  dispose: () => Promise<void>;
};

async function createRig(): Promise<Rig> {
  const sandbox = await createFakeCodebuddySandbox({ authenticated: true });
  const services = createApprovalRequestsService();
  const state = { connected: 1 };
  const written: string[] = [];
  const inbound: string[] = [];
  const driver = new CodebuddyHostDriver({
    launch: { command: sandbox.executable, args: ['--acp'], cwd: sandbox.dir, env: sandbox.env },
    interruptGraceMs: 500,
    createConnection: (launch) => new CodebuddyAcpConnection({
      launch,
      createTransport: (transportLaunch) => {
        const transport = spawnCodebuddyAcpTransport(transportLaunch);
        transport.onMessage((line: string) => inbound.push(line));
        return {
          ...transport,
          write(frame: string): void {
            written.push(frame);
            transport.write(frame);
          },
        };
      },
    }),
    permission: {
      connectedClientCount: () => state.connected,
      approvalRequests: services,
    },
  });
  const host = createHost(appSessionId);
  await driver.startHost(host, createSink());
  await driver.bind(host, [...host.bindings.values()][0]);
  return {
    driver,
    host,
    services,
    sandbox,
    state,
    written,
    inbound,
    writer: createWriter(),
    dispose: async () => {
      await driver.closeHost(host, 'user').catch(() => undefined);
      await sandbox.dispose();
    },
  };
}

const framesOfKind = (writer: { frames: Frame[] }, kind: string): Frame[] =>
  writer.frames.filter((frame) => frame.kind === kind);

const permissionFrame = (writer: { frames: Frame[] }): Frame | null =>
  writer.frames.find((frame) => frame.kind === 'permission_request') ?? null;

const turn = (text: string, cwd: string, permissionMode = 'default') => ({
  command: text,
  options: { cwd, permissionMode },
});

const writtenFrames = (written: string[]): WrittenFrame[] =>
  written.map((line) => JSON.parse(line) as WrittenFrame);

/** The `toolCallId` the agent asked permission for (the row the request names). */
const requestedToolCallId = (inbound: string[]): string => {
  const request = writtenFrames(inbound).find((frame) => frame.method === 'session/request_permission');
  assert.ok(request, 'the fake must have sent session/request_permission');
  const toolCall = (request.params as Frame).toolCall as Frame;
  return String(toolCall.toolCallId);
};

// ---------------------------
//--------------- (a) FIELD REJECT FACE: CANCELLED, NOT PERMISSION_DENIED ------------
test('(a) a reject settled as CANCELLED still writes exactly one denied tool row, at the decision', async () => {
  const rig = await createRig();
  try {
    const run = rig.driver.run(
      appSessionId,
      turn(
        'Run exactly this bash command: echo FAKE_CODEBUDDY_TOOL_MARKER FAKE_CODEBUDDY_REJECT_CANCELLED',
        rig.sandbox.dir,
      ),
      rig.writer,
      createContext(),
    );
    await waitFor(() => permissionFrame(rig.writer) !== null, 'the permission card');
    const frame = permissionFrame(rig.writer)!;
    rig.services.resolveToolApproval(frame.requestId as string, { allow: false });
    await run;

    // The field reading this arm reproduces: the reject arrives as a plain
    // CANCELLED turn, not the symbolic PERMISSION_DENIED.
    assert.equal(rig.driver.readSession(appSessionId).lastStopReason, 'cancelled');
    assert.equal(rig.driver.readSession(appSessionId).lastOutcome, 'CANCELLED');

    const rejectedId = requestedToolCallId(rig.inbound);
    const results = framesOfKind(rig.writer, 'tool_result');
    assert.equal(results.length, 1, 'the turn end must not add a second result row');
    assert.equal(results[0].toolId, rejectedId, 'the row is keyed by the call the request named');
    assert.equal(results[0].isError, true);
    assert.match(String(results[0].content), /Permission denied/);
    assert.equal(rig.driver.permissions.allPending().length, 0, 'the request is not left pending');
    assert.equal(rig.services.getPendingApprovalsForSession(appSessionId).length, 0);
  } finally {
    await rig.dispose();
  }
});

// ---------------------------
//--------------- (b) TERMINAL UPDATE: cancelled / error CLOSE THE CALL ------------
test('(b) a cancelled/error tool_call_update normalizes to a failed result and leaves no call open', async () => {
  // Normalization, independent of any process: the status is a terminal one,
  // not another `tool_use` the UI would keep painting as Running.
  for (const status of ['cancelled', 'canceled', 'error', 'failed']) {
    const [message] = normalizeCodebuddyAcpUpdate(
      { sessionUpdate: 'tool_call_update', toolCallId: `call_${status}`, status },
      { sessionId: 's', blockKey: 'b' },
    );
    assert.equal(message.kind, 'tool_result', `${status} must be a result, not a tool_use`);
    assert.equal(message.isError, true, `${status} is a failure`);
  }

  // The opening frame's `status` is a progress snapshot CodeBuddy never updates;
  // projecting it would pin the row Running after its result arrived (the field
  // bug), so the tool_use frame must not carry one.
  const [opening] = normalizeCodebuddyAcpUpdate(
    { sessionUpdate: 'tool_call', toolCallId: 'call_open', status: 'in_progress' },
    { sessionId: 's', blockKey: 'b' },
  );
  assert.equal(opening.kind, 'tool_use');
  assert.equal(opening.status, undefined, 'a progress status must not become the row lifecycle');

  // The open-call set closes on the same frame, so the turn-end sweep has
  // nothing left to add — the second half of "not another Running row".
  const active = createActiveTurn({
    writer: null,
    turnKey: 'turn',
    blockKey: 'turn-1',
    providerSessionId: null,
    outcome: Promise.resolve({ stopReason: null, outcome: null, error: null, cancelledByUser: false }),
    settle: () => {},
  });
  const openCall = {
    provider: 'codebuddy',
    sessionId: 's',
    timestamp: new Date().toISOString(),
    kind: 'tool_use',
    toolId: 'call_open',
    toolName: 'Bash',
  } as unknown as NormalizedMessage;
  const closedCall = {
    provider: 'codebuddy',
    sessionId: 's',
    timestamp: new Date().toISOString(),
    kind: 'tool_result',
    toolId: 'call_open',
    isError: true,
  } as unknown as NormalizedMessage;
  trackToolFrames(active, [openCall]);
  assert.equal(active.openToolCalls.has('call_open'), true);
  trackToolFrames(active, [closedCall]);
  assert.deepEqual(drainOpenToolCalls(active), [], 'the terminal result removed the call from the open set');

  // End to end through the shipped driver + fake.
  const rig = await createRig();
  try {
    await rig.driver.run(
      appSessionId,
      turn('Run exactly this bash command: echo X FAKE_CODEBUDDY_TOOL_CANCELLED', rig.sandbox.dir),
      rig.writer,
      createContext(),
    );
    const results = framesOfKind(rig.writer, 'tool_result');
    assert.equal(results.length, 2, 'one failed result per terminal update, no sweep duplicate');
    assert.ok(results.every((row) => row.isError === true));
    assert.ok(
      results.every((row) => !String(row.content).includes('No result recorded')),
      'a call the agent itself cancelled is not swept as a missing result',
    );
  } finally {
    await rig.dispose();
  }
});

// ---------------------------
//--------------- (c) TURN-END SWEEP: AN OPEN CALL GETS ONE FAILED ROW ------------
test('(c) a tool call the turn ended without answering is swept with one failed row before complete', async () => {
  const rig = await createRig();
  try {
    await rig.driver.run(
      appSessionId,
      turn('Run exactly this bash command: echo X FAKE_CODEBUDDY_TOOL_NO_RESULT', rig.sandbox.dir),
      rig.writer,
      createContext(),
    );

    const results = framesOfKind(rig.writer, 'tool_result');
    assert.equal(results.length, 1, 'exactly one row for the one open call');
    assert.equal(results[0].isError, true);
    assert.match(String(results[0].content), /No result recorded/);
    const completeIndex = rig.writer.frames.findIndex((frame) => frame.kind === 'complete');
    const resultIndex = rig.writer.frames.indexOf(results[0]);
    assert.ok(completeIndex > 0 && resultIndex < completeIndex, 'the sweep settles the row BEFORE the turn completes');
  } finally {
    await rig.dispose();
  }
});

// ---------------------------
//--------------- (d) TURN OWNERSHIP: TURN 2 NEVER INHERITS TURN 1'S DENIAL ------------
test('(d) a later turn produces no denied row and never reuses the rejected id', async () => {
  const rig = await createRig();
  try {
    const rejectedWriter = rig.writer;
    const run = rig.driver.run(
      appSessionId,
      turn('Run exactly this bash command: echo FAKE_CODEBUDDY_TOOL_MARKER', rig.sandbox.dir),
      rejectedWriter,
      createContext(),
    );
    await waitFor(() => permissionFrame(rejectedWriter) !== null, 'the permission card');
    rig.services.resolveToolApproval(permissionFrame(rejectedWriter)!.requestId as string, { allow: false });
    await run;

    const denied = framesOfKind(rejectedWriter, 'tool_result').filter((row) => row.isError === true);
    assert.equal(denied.length, 1, 'turn 1 emitted its denial');
    const rejectedId = String(denied[0].toolId);
    assert.ok(rejectedId, 'the denial names its tool call');

    // Turn 2 runs the tool without asking (bypass), so the session-level
    // "last reject" from turn 1 is still there while no decision occurs.
    const nextWriter = createWriter();
    await rig.driver.run(
      appSessionId,
      turn('Run exactly this bash command: echo SECOND', rig.sandbox.dir, 'bypassPermissions'),
      nextWriter,
      createContext(),
    );

    const nextResults = framesOfKind(nextWriter, 'tool_result');
    assert.equal(
      nextResults.filter((row) => row.isError === true).length,
      0,
      'a turn with no rejection owes no denial row, even though the session rejected earlier',
    );
    assert.ok(
      nextResults.some((row) => row.isError === false),
      'the second turn really ran a tool (the arm is not vacuous)',
    );
    assert.ok(
      !nextWriter.frames.some((row) => row.toolId === rejectedId),
      'turn 1 tool-call id must not appear in turn 2',
    );
  } finally {
    await rig.dispose();
  }
});

// ---------------------------
//--------------- (e) HISTORY FACE: A TRANSCRIPT TAIL CUT MID-CALL ------------
type Sandbox = { dir: string; dispose: () => Promise<void> };

const createSandbox = async (): Promise<Sandbox> => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'codebuddy-reject-settlement-'));
  return { dir, dispose: () => rm(dir, { recursive: true, force: true }) };
};

type Json = Record<string, unknown>;

const withDatabase = async <T>(run: (sandbox: Sandbox) => Promise<T> | T): Promise<T> => {
  const previousDatabasePath = process.env.DATABASE_PATH;
  const sandbox = await createSandbox();
  closeConnection();
  process.env.DATABASE_PATH = path.join(sandbox.dir, 'auth.db');
  await writeFile(process.env.DATABASE_PATH, '');
  await initializeDatabase();
  try {
    return await run(sandbox);
  } finally {
    closeConnection();
    if (previousDatabasePath === undefined) {
      delete process.env.DATABASE_PATH;
    } else {
      process.env.DATABASE_PATH = previousDatabasePath;
    }
    await sandbox.dispose();
  }
};

test('(e) an unpaired trailing function_call reads back as turnInterrupted only when the session is not running', async () => {
  await withDatabase(async (sandbox) => {
    const projectsRoot = path.join(sandbox.dir, 'projects');
    const slugDirectory = path.join(projectsRoot, 'tmp-cb-reject-settle');
    await mkdir(slugDirectory, { recursive: true });
    const sessionId = 'cb-reject-settle';
    const transcriptPath = path.join(slugDirectory, `${sessionId}.jsonl`);
    const rows: Json[] = [
      { type: 'message', role: 'user', cwd: '/tmp/cb-reject-settle', content: [{ type: 'input_text', text: 'run' }] },
      { type: 'function_call', callId: 'call_pending', name: 'Bash', arguments: '{"command":"sleep 1000"}' },
    ];
    await writeFile(transcriptPath, rows.map((row) => JSON.stringify(row)).join('\n') + '\n', 'utf8');

    const synchronizer = new CodebuddySessionSynchronizer({ projectsRoot });
    assert.equal(await synchronizer.synchronize(), 1);
    assert.ok(sessionsDb.getSessionById(sessionId), 'the transcript is indexed under its file id');

    const provider = new CodebuddySessionsProvider();
    const idle = await provider.fetchHistory(sessionId, { running: false });
    assert.deepEqual(idle.turnInterrupted, {
      toolUseId: 'call_pending',
      reason: 'transcript-ended-mid-tool-call',
    });

    // A live turn has the same shape on disk; it must NOT be reported as an
    // interrupted one — that would replace one wrong spinner with another.
    const live = await provider.fetchHistory(sessionId, { running: true });
    assert.equal(live.turnInterrupted, null);

    // A reject leaves the same unpaired call, but later turns keep writing, so
    // the abandoned call is usually NOT the tail. The refresh face must still
    // find it — that is what keeps the denied row from reverting to Running
    // after a page reload.
    const midId = 'cb-reject-settle-mid';
    const midRows: Json[] = [
      { type: 'message', role: 'user', cwd: '/tmp/cb-reject-settle', content: [{ type: 'input_text', text: 'run' }] },
      { type: 'function_call', callId: 'call_denied', name: 'Bash', arguments: '{"command":"touch nope"}' },
      { type: 'message', role: 'assistant', content: [{ type: 'text', text: 'the turn after it' }] },
    ];
    await writeFile(
      path.join(slugDirectory, `${midId}.jsonl`),
      midRows.map((row) => JSON.stringify(row)).join('\n') + '\n',
      'utf8',
    );
    assert.equal(await synchronizer.synchronize(), 2, 'both transcripts are indexed');
    const midIdle = await provider.fetchHistory(midId, { running: false });
    assert.deepEqual(midIdle.turnInterrupted, {
      toolUseId: 'call_denied',
      reason: 'transcript-ended-mid-tool-call',
    });
    const midLive = await provider.fetchHistory(midId, { running: true });
    assert.equal(midLive.turnInterrupted, null);
  });
});
