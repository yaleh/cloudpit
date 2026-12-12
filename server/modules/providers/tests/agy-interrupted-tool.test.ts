import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import type { IProviderHostDriverSink } from '@/shared/interfaces.js';
import type {
  HostLease,
  ProcessHost,
  ProviderRuntimeContext,
  ProviderRuntimeWriter,
  SessionBinding,
} from '@/shared/types.js';

import { createFakeAgySandbox } from './helpers/fake-agy-executable.js';

// The database/auth modules a provider construction can reach resolve their
// environment at module load, so the environment is set before the aliased
// imports below are evaluated — the same ordering the sibling provider criteria
// use.
process.env.JWT_SECRET ??= 'agy-interrupted-tool-test-secret';
delete process.env.VITE_IS_PLATFORM;

const { AgyHostDriver } = await import('@/modules/providers/list/agy/host/agy-host-driver.provider.js');
const { normalizeAgyAcpUpdate } = await import('@/modules/providers/list/agy/acp/agy-acp-normalize.js');
const { readAgySessionTranscript } = await import(
  '@/modules/providers/list/agy/sessions/agy-transcript-reader.js'
);
const { AgySessionsProvider } = await import(
  '@/modules/providers/list/agy/sessions/agy-sessions.provider.js'
);
const { sessionsService } = await import('@/modules/providers/services/sessions/sessions.service.js');
const { closeConnection, initializeDatabase, sessionsDb } = await import(
  '@/modules/database/index.js'
);
const { installProviderRegistryPort } = await import('@/shared/ports/provider-registry.port.js');
const { installChatRunRegistryPort } = await import('@/shared/ports/chat-run-registry.port.js');

type Frame = Record<string, unknown>;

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

/** Whether the POSIX process group led by `pid` still has any member. */
function groupAlive(pid: number): boolean {
  try {
    process.kill(-pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ESRCH';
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

/** A host record with this one session bound, as the manager would have built it. */
function createHost(appSessionId: string): ProcessHost {
  const binding: SessionBinding = {
    appSessionId,
    providerSessionId: null,
    state: 'idle',
    leases: [] as HostLease[],
    lastActivityAt: Date.now(),
    peerName: null,
    detachReason: null,
  };
  return {
    hostId: `agy-host-${appSessionId}`,
    provider: 'agy',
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

/** A writer that records every normalized frame the run forwarded. */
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

/** The runtime context dispatch hands a driver; only the lookup seam is read here. */
function createContext(): ProviderRuntimeContext {
  return {
    resolveProviderSessionId: () => null,
    resolveResumeModel: (_sessionId: string, requestedModel: string | null) => requestedModel ?? null,
    getProviderModels: async () => [],
    normalizeMessage: (raw: unknown) => raw,
    isProviderInstalled: async () => true,
  } as unknown as ProviderRuntimeContext;
}

const APP_SESSION = 'agy-interrupted-session';
const turn = (text: string) => ({ command: text, options: { cwd: '/workspace/agy-interrupted' } });

async function createFakeRig(): Promise<{
  driver: InstanceType<typeof AgyHostDriver>;
  host: ProcessHost;
  sandbox: Awaited<ReturnType<typeof createFakeAgySandbox>>;
  dispose: () => Promise<void>;
}> {
  const sandbox = await createFakeAgySandbox();
  const executable = path.join(sandbox.dir, 'bin', 'agy');
  const driver = new AgyHostDriver({
    launch: { command: executable, args: ['acp'], cwd: sandbox.dir, env: sandbox.env },
    interruptGraceMs: 500,
    closeRequestMs: 500,
  });
  const host = createHost(APP_SESSION);
  await driver.startHost(host, createSink());
  await driver.bind(host, [...host.bindings.values()][0]);
  return {
    driver,
    host,
    sandbox,
    dispose: async () => {
      await driver.closeHost(host, 'user');
      await sandbox.dispose();
    },
  };
}

const toolResultsFor = (frames: Frame[], toolId: unknown): Frame[] =>
  frames.filter((frame) => frame.kind === 'tool_result' && frame.toolId === toolId);

const toolUsesFor = (frames: Frame[], toolId: unknown): Frame[] =>
  frames.filter((frame) => frame.kind === 'tool_use' && frame.toolId === toolId);

// ---------------------------------------------------------------------------
// AC1 — a live abort settles the open call, once, and the process survives
// ---------------------------------------------------------------------------
test('AC1: an aborted turn settles the open tool call with one No result recorded result', async () => {
  const rig = await createFakeRig();
  try {
    const writer = createWriter();
    const run = rig.driver.run(APP_SESSION, turn('FAKE_AGY_ABORT_TOOL: run sleep 30'), writer, createContext());

    await waitFor(() => writer.frames.some((frame) => frame.kind === 'tool_use'), 'the tool_call to open');
    const toolUse = writer.frames.find((frame) => frame.kind === 'tool_use');
    assert.ok(toolUse);
    assert.ok(toolUse.toolId, 'the fake tool_call must carry an id');
    assert.equal(rig.driver.readSession(APP_SESSION).busy, true);

    const stopped = await rig.driver.interrupt(rig.host, APP_SESSION);
    assert.equal(stopped, true, 'interrupt must report a turn was stopped');
    await run;

    const results = toolResultsFor(writer.frames, toolUse.toolId);
    assert.equal(results.length, 1, 'the open call must be settled exactly once');
    assert.equal(results[0].isError, true);
    assert.match(String(results[0].content), /No result recorded/);
    assert.equal(
      writer.frames.filter((frame) => frame.kind === 'complete').length,
      1,
      'the turn must carry exactly one complete',
    );
    assert.equal(
      writer.frames.find((frame) => frame.kind === 'complete')?.aborted,
      true,
      'the turn must report the abort',
    );

    const pid = rig.driver.readSession(APP_SESSION).pid;
    assert.ok(pid && Number.isInteger(pid));
    assert.equal(groupAlive(pid), true, 'an aborted turn must not take the process group down');

    const next = createWriter();
    await rig.driver.run(APP_SESSION, turn('Say exactly: AGY_AFTER_ABORT'), next, createContext());
    const after = rig.driver.readSession(APP_SESSION);
    assert.equal(after.lastStopReason, 'end_turn', 'the turn after an abort must succeed');
    assert.equal(after.pid, pid, 'the next turn must run on the same process');
    assert.equal(toolResultsFor(next.frames, toolUse.toolId).length, 0, 'the next turn must not replay the old result');
  } finally {
    await rig.dispose();
  }
});

// ---------------------------------------------------------------------------
// AC2 — cancelled / error updates are terminal results, not lingering tool_use
// ---------------------------------------------------------------------------
test('AC2: cancelled and error tool_call_update frames settle the same id as error results', async () => {
  for (const update of [
    { status: 'cancelled', content: 'Cancelled by the user' },
    { status: 'error', content: 'Tool crashed' },
  ]) {
    const [normalized] = normalizeAgyAcpUpdate(
      { sessionUpdate: 'tool_call_update', toolCallId: 'unit-call', status: update.status },
      { sessionId: 'unit-session', blockKey: 'unit-block' },
    );
    assert.equal(normalized?.kind, 'tool_result', `${update.status} must normalize to tool_result`);
    assert.equal(normalized?.toolId, 'unit-call');
    assert.equal(normalized?.isError, true);
  }

  for (const [prompt, toolId, content] of [
    ['FAKE_AGY_CANCEL_TOOL: cancel it', 'call_fake_cancel_tool', 'Cancelled by the user'],
    ['FAKE_AGY_ERROR_TOOL: crash it', 'call_fake_error_tool', 'Tool crashed'],
  ] as const) {
    const rig = await createFakeRig();
    try {
      const writer = createWriter();
      await rig.driver.run(APP_SESSION, turn(prompt), writer, createContext());

      assert.equal(toolUsesFor(writer.frames, toolId).length, 1, 'a terminal update must not emit another tool_use');
      const results = toolResultsFor(writer.frames, toolId);
      assert.equal(results.length, 1, 'the terminal update must produce exactly one result');
      assert.equal(results[0].isError, true);
      assert.match(String(results[0].content), new RegExp(content));
      assert.equal(rig.driver.readSession(APP_SESSION).lastStopReason, 'end_turn');
    } finally {
      await rig.dispose();
    }
  }
});

// ---------------------------------------------------------------------------
// AC3 — normal completion and failure keep exactly one result (no sweep copy)
// ---------------------------------------------------------------------------
test('AC3: completed and failed calls keep exactly one result and the sweep adds none', async () => {
  for (const [prompt, toolId, isError, content] of [
    ['FAKE_AGY_COMPLETE_TOOL: finish it', 'call_fake_complete_tool', false, 'FAKE_AGY_COMPLETE_TOOL'],
    ['FAKE_AGY_FAILED_TOOL: fail it', 'call_fake_failed_tool', true, 'Command exited with code 1'],
  ] as const) {
    const rig = await createFakeRig();
    try {
      const writer = createWriter();
      await rig.driver.run(APP_SESSION, turn(prompt), writer, createContext());
      const results = toolResultsFor(writer.frames, toolId);
      assert.equal(results.length, 1, 'a settled call must not gain a second result from the sweep');
      assert.equal(results[0].isError, isError);
      assert.match(String(results[0].content), new RegExp(content));
      assert.doesNotMatch(String(results[0].content), /No result recorded/);
    } finally {
      await rig.dispose();
    }
  }

  // The measured single-frame shape: a `tool_call` that already carries
  // `status: 'completed'` and its output. It must produce one result too, not
  // be swept as an open call.
  const rig = await createFakeRig();
  try {
    const writer = createWriter();
    await rig.driver.run(
      APP_SESSION,
      turn('FAKE_AGY_TURN_SEGMENTS: say, act, say'),
      writer,
      createContext(),
    );
    const toolUse = writer.frames.find((frame) => frame.kind === 'tool_use');
    assert.ok(toolUse);
    assert.ok(toolUse.toolId);
    const results = toolResultsFor(writer.frames, toolUse.toolId);
    assert.equal(results.length, 1, 'a completed single-frame tool_call must produce one result');
    assert.equal(results[0].isError, false);
    assert.doesNotMatch(String(results[0].content), /No result recorded/);
  } finally {
    await rig.dispose();
  }
});

// ---------------------------------------------------------------------------
// AC4 — the transcript's open tail is a machine-readable interrupted reading
// ---------------------------------------------------------------------------
type DatabaseSandbox = { dir: string; dispose: () => Promise<void> };

async function withDatabase<T>(run: (sandbox: DatabaseSandbox) => Promise<T> | T): Promise<T> {
  const previousDatabasePath = process.env.DATABASE_PATH;
  const dir = await mkdtemp(path.join(os.tmpdir(), 'agy-interrupted-tool-db-'));
  closeConnection();
  process.env.DATABASE_PATH = path.join(dir, 'auth.db');
  await writeFile(process.env.DATABASE_PATH, '');
  await initializeDatabase();
  try {
    return await run({ dir, dispose: () => rm(dir, { recursive: true, force: true }) });
  } finally {
    closeConnection();
    if (previousDatabasePath === undefined) {
      delete process.env.DATABASE_PATH;
    } else {
      process.env.DATABASE_PATH = previousDatabasePath;
    }
    await rm(dir, { recursive: true, force: true });
  }
}

const interruptedRows = [
  {
    step_index: 0,
    type: 'USER_INPUT',
    status: 'DONE',
    created_at: '2026-12-10T00:00:00Z',
    content: '<USER_REQUEST>\nrun the long command\n</USER_REQUEST>',
  },
  {
    step_index: 1,
    type: 'PLANNER_RESPONSE',
    status: 'DONE',
    created_at: '2026-12-10T00:00:01Z',
    tool_calls: [{ name: 'run_command', args: { CommandLine: 'sleep 30' } }],
  },
];

async function writeInterruptedTranscript(dir: string): Promise<string> {
  const transcriptPath = path.join(dir, 'transcript_full.jsonl');
  await writeFile(transcriptPath, interruptedRows.map((row) => JSON.stringify(row)).join('\n') + '\n');
  return transcriptPath;
}

test('AC4: an idle transcript ending mid-tool-call reports turnInterrupted; a running one does not', async () => {
  await withDatabase(async (sandbox) => {
    const transcriptPath = await writeInterruptedTranscript(sandbox.dir);
    const workspace = path.join(sandbox.dir, 'workspace');
    await mkdir(workspace, { recursive: true });
    sessionsDb.createSession('conv-interrupted', 'agy', workspace, 'Interrupted', undefined, undefined, transcriptPath);

    const read = await readAgySessionTranscript('conv-interrupted');
    assert.equal(read.openToolCalls.length, 1, 'the reader must expose the unmatched call');
    assert.equal(read.openToolCalls[0].toolId, 'agy-tool-1-0');

    const provider = new AgySessionsProvider();
    const idle = await provider.fetchHistory('conv-interrupted', { running: false });
    assert.deepEqual(idle.turnInterrupted, {
      toolUseId: 'agy-tool-1-0',
      reason: 'transcript-ended-mid-tool-call',
    });
    const idleTool = idle.messages.find((message) => message.kind === 'tool_use');
    assert.equal(idleTool?.toolResult?.isError, true, 'the idle read must settle the row as an error result');
    assert.match(String(idleTool?.toolResult?.content), /No result recorded/);

    const live = await provider.fetchHistory('conv-interrupted', { running: true });
    assert.equal(live.turnInterrupted, null, 'a live turn is not interrupted');
    const liveTool = live.messages.find((message) => message.kind === 'tool_use');
    assert.equal(liveTool?.toolResult, undefined, 'a live call must stay open');
  });
});

test('AC4: the direct history path forwards the running reading', async () => {
  const seen: Array<boolean | undefined> = [];
  installProviderRegistryPort({
    listProviders: () => [],
    resolveProvider: () => ({
      id: 'agy',
      sessions: {
        transcriptFileBacked: true,
        fetchHistory: async (_sessionId: string, options: { running?: boolean }) => {
          seen.push(options?.running);
          return { messages: [], total: 0, hasMore: false, offset: 0, limit: null };
        },
      },
    }) as never,
  });
  installChatRunRegistryPort({
    getRun: () => undefined,
    isProcessing: () => true,
    listRunningRuns: () => [],
    getRunById: () => ({ status: 'unknown', reason: 'unknown' }),
    getRunBootId: () => null,
  });

  try {
    await withDatabase(async (sandbox) => {
      const missingTranscript = path.join(sandbox.dir, 'missing.jsonl');
      sessionsDb.createSession('conv-direct-running', 'agy', sandbox.dir, 'Direct', undefined, undefined, missingTranscript);
      sessionsDb.assignProviderSessionId('conv-direct-running', 'agy-native-direct');

      await sessionsService.fetchHistory('conv-direct-running');
      assert.deepEqual(seen, [true], 'the direct path must pass the running reading it computed');
    });
  } finally {
    // Restore a benign registry so a later test in this file never sees the stub.
    installChatRunRegistryPort({
      getRun: () => undefined,
      isProcessing: () => false,
      listRunningRuns: () => [],
      getRunById: () => ({ status: 'unknown', reason: 'unknown' }),
      getRunBootId: () => null,
    });
  }
});
