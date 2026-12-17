/**
 * agy provider M2 — resident ACP host driver (AC-483).
 *
 * Two arms are demanded by the task and only ONE of them can live here:
 *
 *   · the fake executable arm below is hermetic — a throwaway HOME/PATH and the
 *     committed `fake-agy.mjs` — so it runs on a host with no agy installed;
 *   · the real `agy acp` arm was measured in this session against agy 1.5.25,
 *     re-checked on agy 1.5.26 for the native gateway route, and its readings
 *     (pid, ACP sessionId, stopReason) are recorded in the task's Evidence.
 *     The 1.5.26 gateway rows are a SEPARATE native route: the gateway method
 *     is absent from `initialize.authMethods` yet callable explicitly, and it
 *     yields a service-specific catalog (docs/proposals/agy-provider-integration.md
 *     §9). This file's resident-only declaration is unchanged by that route; an
 *     explicit gateway authentication is not a lifecycle mode. Spawning the
 *     real, authenticated CLI inside a suite would make every CI run depend on
 *     one user's Google login or a local gateway, which is not a criterion this
 *     file may impose.
 *
 * What the fake arm proves is the same shape the real arm produced:
 *   1. two `session/prompt` turns on one pid and one ACP session id;
 *   2. `session/cancel` is a notification with no reply, the in-flight prompt
 *      answers `stopReason: "cancelled"`, the pid survives, and the next turn
 *      is accepted;
 *   3. `session/close` plus the driver's group stop leaves no process behind;
 *   4. malformed frames do not corrupt the connection;
 *   5. the capability row declares `resident` only with the measured values,
 *      and every unmeasured feature stays `false`.
 *
 * Run directly:
 *   npx tsx --tsconfig server/tsconfig.json --test \
 *     server/modules/providers/tests/agy-resident-acp.test.ts
 */
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';

import express from 'express';

import type { IProviderHostDriver, IProviderHostDriverSink } from '@/shared/interfaces.js';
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
process.env.JWT_SECRET ??= 'agy-resident-acp-test-secret';
delete process.env.VITE_IS_PLATFORM;

const { AgyHostDriver } = await import('@/modules/providers/list/agy/host/agy-host-driver.provider.js');
const { agyDefaultBuiltinModel } = await import(
  '@/modules/providers/list/agy/host/resident/agy-resident-launch.js'
);
const { AGY_PREDEFINED_MODELS } = await import(
  '@/modules/providers/list/agy/host/catalog/agy-builtin-models.js'
);
const { AgyAcpConnection } = await import('@/modules/providers/list/agy/acp/agy-acp-connection.js');
const {
  AgyAcpClient,
  agyAcpPromptTimeoutMs,
  DEFAULT_AGY_ACP_PROMPT_TIMEOUT_MS,
} = await import('@/modules/providers/list/agy/acp/agy-acp-client.js');
const { AgyProvider } = await import('@/modules/providers/list/agy/agy.provider.js');
const { providerCapabilitiesService } = await import(
  '@/modules/providers/services/provider-capabilities.service.js'
);
const { createSessionHostManager, createSessionHostsRouter } = await import(
  '@/modules/session-hosts/index.js'
);

type Frame = Record<string, unknown>;

test('agy prompt timeout defaults to ten minutes, is configurable, and cancels a stalled turn', async () => {
  assert.equal(DEFAULT_AGY_ACP_PROMPT_TIMEOUT_MS, 600_000);
  assert.equal(agyAcpPromptTimeoutMs({}), 600_000);
  assert.equal(agyAcpPromptTimeoutMs({ AGY_ACP_PROMPT_TIMEOUT_MS: 'bad' }), 600_000);

  const requests: Array<{ method: string; params: unknown; timeoutMs?: number }> = [];
  const notifications: Array<{ method: string; params: unknown }> = [];
  const connection = {
    request: async (method: string, params: unknown, timeoutMs?: number) => {
      requests.push({ method, params, timeoutMs });
      throw Object.assign(new Error('prompt request timed out'), { code: 'AGY_ACP_REQUEST_TIMEOUT' });
    },
    notify: (method: string, params: unknown) => notifications.push({ method, params }),
  } as unknown as InstanceType<typeof AgyAcpConnection>;
  const client = new AgyAcpClient(connection);
  const previous = process.env.AGY_ACP_PROMPT_TIMEOUT_MS;
  process.env.AGY_ACP_PROMPT_TIMEOUT_MS = '420000';

  try {
    await assert.rejects(client.prompt({ sessionId: 'session-1', text: 'slow turn' }), /timed out/);
  } finally {
    if (previous === undefined) delete process.env.AGY_ACP_PROMPT_TIMEOUT_MS;
    else process.env.AGY_ACP_PROMPT_TIMEOUT_MS = previous;
  }

  assert.deepEqual(requests, [{
    method: 'session/prompt',
    params: { sessionId: 'session-1', prompt: [{ type: 'text', text: 'slow turn' }] },
    timeoutMs: 420000,
  }]);
  assert.deepEqual(notifications, [{
    method: 'session/cancel',
    params: { sessionId: 'session-1' },
  }]);
});

/** What the fake arm expects the matrix to say; the real arm supplied the measured `true`s. */
const EXPECTED_AGY_RESIDENT_FEATURES = {
  interruptKeepsProcess: true,
  liveReconfigure: ['model', 'permissionMode'],
  unattendedTurns: true,
  addressable: false,
  inputWhileBusy: false,
  cancelQueuedInput: false,
  backgroundTasks: false,
  authoritativeLeases: false,
  remoteControl: false,
} as const;

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Polls until `predicate` holds, or fails with `label` after the ceiling. */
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

async function waitForGroupGone(pid: number, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (groupAlive(pid)) {
    if (Date.now() >= deadline) {
      throw new Error(`process group ${pid} still has members after close`);
    }
    await wait(20);
  }
}

/** A recording sink; the driver's reports are the criterion's readings. */
function createSink(): IProviderHostDriverSink & {
  leases: Array<{ appSessionId: string; lease: HostLease }>;
  activityCount: number;
  exits: Array<{ hostId: string; detail: string }>;
} {
  const leases: Array<{ appSessionId: string; lease: HostLease }> = [];
  const exits: Array<{ hostId: string; detail: string }> = [];
  let activityCount = 0;
  return {
    leases,
    exits,
    get activityCount(): number {
      return activityCount;
    },
    leaseAdded(appSessionId: string, lease: HostLease): void {
      leases.push({ appSessionId, lease });
    },
    leaseRemoved(): void {},
    activity(): void {
      activityCount += 1;
    },
    identity(): void {},
    exited(event: { hostId: string; detail: string }): void {
      exits.push(event);
    },
  };
}

/** A host record with this one session bound, as the manager would have built it. */
function createHost(appSessionId: string, providerSessionId: string | null = null): ProcessHost {
  const binding: SessionBinding = {
    appSessionId,
    providerSessionId,
    state: 'idle',
    leases: [],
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

/**
 * One fake-backed driver with its host and sandbox.
 *
 * `launch.command` is the absolute fake executable, so the product's spawn path
 * (`agy-acp-process.ts`) is exercised exactly as in production — including the
 * detached process group the residue assertion reads.
 */
async function createFakeRig(options: { env?: NodeJS.ProcessEnv } = {}): Promise<{
  driver: InstanceType<typeof AgyHostDriver>;
  host: ProcessHost;
  sink: ReturnType<typeof createSink>;
  frames: Frame[];
  sandbox: Awaited<ReturnType<typeof createFakeAgySandbox>>;
  dispose: () => Promise<void>;
}> {
  const sandbox = await createFakeAgySandbox({ env: options.env });
  const executable = path.join(sandbox.dir, 'bin', 'agy');
  const driver = new AgyHostDriver({
    launch: { command: executable, args: ['acp'], cwd: sandbox.dir, env: sandbox.env },
    interruptGraceMs: 500,
    closeRequestMs: 500,
  });
  const host = createHost('agy-m2-session');
  const sink = createSink();
  await driver.startHost(host, sink);
  await driver.bind(host, [...host.bindings.values()][0]);
  const frames: Frame[] = [];
  return {
    driver,
    host,
    sink,
    frames,
    sandbox,
    dispose: async () => {
      await driver.closeHost(host, 'user');
      await sandbox.dispose();
    },
  };
}

/**
 * One turn on the resident fake.
 *
 * The mode is stated explicitly as `default`: this file's arms drive process,
 * session and normalization behaviour, and the permission outcome it reads in
 * arm (c) is the unattended refusal. Leaving the mode to the capability default
 * would put the session in `bypassPermissions`, whose broker answer is an
 * allow — a different arm, covered by `agy-permission-mode.test.ts`.
 */
const turn = (text: string) => ({
  command: text,
  options: { cwd: '/workspace/agy-m2', permissionMode: 'default' },
});

// ---------------------------
//--------------- (a) TWO TURNS, ONE PROCESS, ONE ACP SESSION ------------
test('(a) fake agy completes two turns on the same pid and sessionId', async () => {
  const rig = await createFakeRig();
  try {
    const context = createContext();
    const firstWriter = createWriter();
    await rig.driver.run('agy-m2-session', turn('Say exactly: AGY_M2_ONE'), firstWriter, context);
    const first = rig.driver.readSession('agy-m2-session');

    const secondWriter = createWriter();
    await rig.driver.run('agy-m2-session', turn('Say exactly: AGY_M2_TWO'), secondWriter, context);
    const second = rig.driver.readSession('agy-m2-session');

    assert.ok(first.sessionId, 'the first turn must have created an ACP session');
    assert.equal(second.sessionId, first.sessionId, 'two turns must share one ACP session id');
    assert.equal(second.pid, first.pid, 'two turns must share one process');
    assert.equal(rig.host.pid, first.pid, 'the host records the process the driver reports');
    assert.equal(first.lastStopReason, 'end_turn');
    assert.equal(second.lastStopReason, 'end_turn');

    for (const writer of [firstWriter, secondWriter]) {
      const chunks = writer.frames.filter((frame) => frame.kind === 'stream_delta');
      assert.equal(chunks.length, 1, 'one agent_message_chunk normalizes to one stream_delta');
      assert.equal(chunks[0].content, 'FAKE_ACP_OK');
      assert.ok(writer.frames.some((frame) => frame.kind === 'stream_end'));
      assert.ok(writer.frames.some((frame) => frame.kind === 'complete' && frame.success !== false));
    }
    assert.ok(
      firstWriter.frames.some(
        (frame) => frame.kind === 'session_created' && frame.newSessionId === first.sessionId,
      ),
      'the first run must announce the provider-native session id',
    );

    console.log(
      `[agy-resident] two turns pid=${String(first.pid)} sessionId=${String(first.sessionId)} `
        + `stop=${String(second.lastStopReason)}`,
    );
  } finally {
    await rig.dispose();
  }
});

// ---------------------------
//--------------- (b) CANCEL KEEPS THE PROCESS; CLOSE LEAVES NO GROUP ------------
test('(b) session/cancel keeps the pid and accepts the next turn; close leaves no group', async () => {
  const rig = await createFakeRig();
  try {
    const context = createContext();
    const first = createWriter();
    await rig.driver.run('agy-m2-session', turn('Say exactly: AGY_M2_BEFORE_CANCEL'), first, context);
    const pid = rig.driver.readSession('agy-m2-session').pid;
    const sessionId = rig.driver.readSession('agy-m2-session').sessionId;
    assert.ok(pid && Number.isInteger(pid), 'the host must have a real pid before the cancel leg');
    assert.equal(groupAlive(pid), true, 'the process group must be alive before the cancel leg');

    const slow = createWriter();
    const slowRun = rig.driver.run(
      'agy-m2-session',
      turn('FAKE_AGY_SLOW: count for a while'),
      slow,
      context,
    );
    await waitFor(
      () => slow.frames.some((frame) => frame.content === 'FAKE_ACP_WORKING'),
      'the slow turn to emit its first chunk',
    );
    assert.equal(rig.driver.readSession('agy-m2-session').busy, true);

    const stopped = await rig.driver.interrupt(rig.host, 'agy-m2-session');
    assert.equal(stopped, true, 'interrupt must report a turn was stopped');
    await slowRun;

    assert.equal(rig.driver.readSession('agy-m2-session').lastStopReason, 'cancelled');
    assert.equal(rig.driver.readSession('agy-m2-session').pid, pid, 'the cancel must not replace the process');
    assert.equal(groupAlive(pid), true, 'the process group must survive a cancelled turn');
    assert.ok(
      slow.frames.some((frame) => frame.kind === 'complete' && frame.aborted === true),
      'a cancelled turn must report an aborted complete',
    );

    const after = createWriter();
    await rig.driver.run('agy-m2-session', turn('Say exactly: AGY_M2_AFTER_CANCEL'), after, context);
    const reading = rig.driver.readSession('agy-m2-session');
    assert.equal(reading.lastStopReason, 'end_turn', 'the turn after a cancel must succeed');
    assert.equal(reading.pid, pid, 'the turn after a cancel must run on the same process');
    assert.equal(reading.sessionId, sessionId, 'the turn after a cancel must reuse the conversation');

    await rig.driver.closeHost(rig.host, 'user');
    await waitForGroupGone(pid);
    assert.equal(groupAlive(pid), false, 'session/close must leave no member of the process group');
    assert.throws(
      () => rig.driver.readSession('agy-m2-session'),
      /No agy resident session is bound/,
      'a closed host must forget its session',
    );

    console.log(
      `[agy-resident] cancel pid=${pid} sessionId=${String(sessionId)} stopped=true `
        + `nextTurn=end_turn groupAfterClose=empty closeRequests=${after.frames.length}`,
    );
  } finally {
    await rig.sandbox.dispose();
  }
});

// ---------------------------
//--------------- (c) NORMALIZATION COVERS THE MEASURED UPDATE KINDS ------------
test('(c) tool_call/tool_call_update normalize without a provider branch', async () => {
  const rig = await createFakeRig();
  try {
    const writer = createWriter();
    await rig.driver.run(
      'agy-m2-session',
      turn('FAKE_AGY_PERMISSION: run the probe'),
      writer,
      createContext(),
    );

    const toolUse = writer.frames.find((frame) => frame.kind === 'tool_use');
    assert.ok(toolUse, 'tool_call must normalize to tool_use');
    assert.equal(toolUse.toolName, 'run_command');
    assert.equal(typeof toolUse.toolId, 'string');

    const toolResult = writer.frames.find((frame) => frame.kind === 'tool_result');
    assert.ok(toolResult, 'tool_call_update must normalize to tool_result');
    assert.equal(toolResult.toolId, toolUse.toolId, 'the result must address the same tool call');
    // The live shape carries the output at the top level, which is what the
    // client folds onto the tool_use row (M3 corrected M2's nested `toolResult`).
    assert.equal(toolResult.isError, true, 'M2 denies permission');

    assert.ok(
      writer.frames.some((frame) => frame.kind === 'status' && frame.status === 'usage'),
      'usage_update must normalize to the existing status vocabulary',
    );
    // The same frame ALSO produces the composer-facing `token_budget` frame.
    // The fake emits the session's first-turn `used: 0` placeholder and then the
    // real `used: 42` reading, so exactly one budget frame may reach the wire —
    // the zero placeholder is dropped by the normalization layer, not a client
    // dedupe.
    const budgetFrames = writer.frames.filter(
      (frame) => frame.kind === 'status' && frame.text === 'token_budget',
    );
    assert.equal(
      budgetFrames.length,
      1,
      `the used:0 placeholder must not emit a token_budget frame; got ${budgetFrames.length}`,
    );
    const budget = budgetFrames[0]!.tokenBudget as Record<string, unknown>;
    assert.equal(budget.used, 42, 'the budget carries the measured occupancy');
    assert.equal(budget.total, 1048576, 'the budget carries the frame size, never a constant');
    const breakdown = budget.breakdown as { input: number; output: number };
    assert.equal(
      breakdown.input + breakdown.output,
      budget.used,
      'the budget breakdown must sum to used',
    );
    assert.ok(
      writer.frames.some((frame) => frame.kind === 'status' && frame.status === 'session_info'),
      'session_info_update must normalize to a status row',
    );
    assert.equal(rig.driver.readSession('agy-m2-session').lastStopReason, 'end_turn');
  } finally {
    await rig.dispose();
  }
});

// ---------------------------
//--------------- (d) MALFORMED FRAMES DO NOT CORRUPT THE CONNECTION ------------
test('(d) a malformed inbound line is reported and the next reply still resolves', async () => {
  const writes: string[] = [];
  const errors: string[] = [];
  let messageHandler: ((frame: string) => void) | null = null;
  let exitHandler: ((reason: string) => void) | null = null;
  let alive = true;

  const connection = new AgyAcpConnection({
    createTransport: () => ({
      pid: 424242,
      write(frame: string): void {
        writes.push(frame);
        const parsed = JSON.parse(frame) as { id?: number; method?: string };
        if (parsed.method === 'initialize') {
          queueMicrotask(() => {
            messageHandler?.('this is not json');
            messageHandler?.(JSON.stringify({ jsonrpc: '2.0', id: parsed.id, result: { ok: true } }));
          });
        }
      },
      onMessage(handler): void {
        messageHandler = handler;
      },
      onExit(handler): void {
        exitHandler = handler;
      },
      isAlive(): boolean {
        return alive;
      },
      async terminate(): Promise<void> {
        alive = false;
        exitHandler?.('terminated');
      },
    }),
    onProtocolError: (error) => errors.push(error),
  });

  try {
    const result = await connection.initialize();
    assert.deepEqual(result, { ok: true }, 'the valid reply after the malformed line must still resolve');
    assert.equal(errors.length, 1, 'the malformed line must be reported exactly once');
    assert.match(errors[0], /invalid JSON/);
    assert.equal(writes.length, 1, 'initialize is written once');
    assert.equal(connection.pid, 424242);
  } finally {
    await connection.close();
  }
});

// ---------------------------
//--------------- (f) REAL PROCESS: PLAIN AND FORCE CLOSE STOP, HISTORY RESTORES ------------
/**
 * The close/restore lifecycle against a REAL spawned (fake) `agy acp`.
 *
 * Both close modes stop the resident process, and neither touches the
 * application-session binding or its history: the provider session id the
 * first process announced is what the NEXT process is asked to `session/load`
 * — so "close" ends a process, not a conversation. The plain/force distinction
 * is the route's lease gate: a host holding a `cron` lease refuses a bodiless
 * close and closes only under a literal `force: true`.
 */
test('(f) real fake process: close and force-close stop the host; restore loads the same history', async () => {
  const appSessionId = 'agy-close-lifecycle';
  const sandbox = await createFakeAgySandbox();
  const logPath = path.join(sandbox.dir, 'acp.log');
  const executable = path.join(sandbox.dir, 'bin', 'agy');
  const manager = createSessionHostManager();
  const context = (providerSessionId: string | null) => ({
    ...createContext(),
    resolveProviderSessionId: () => providerSessionId,
  });
  let restoredProviderSessionId: string | null = null;
  const driver = new AgyHostDriver({
    host: manager,
    launch: {
      command: executable,
      args: ['acp'],
      cwd: sandbox.dir,
      env: { ...sandbox.env, FAKE_AGY_ACP_LOG: logPath },
    },
    interruptGraceMs: 500,
    closeRequestMs: 500,
  });
  const app = express();
  app.use(express.json());
  app.use('/api/session-hosts', createSessionHostsRouter({
    sessionHostManager: manager,
    readSession: (sessionId) => (sessionId === appSessionId
      ? { provider: 'agy', mode: 'resident' }
      : null),
    resolveHostDriver: () => driver,
    startResidentSession: (_provider, sessionId) => driver.startResidentSession(sessionId, {
      options: { cwd: sandbox.dir, model: 'gemini-4-hydrogen-low' },
      context: context(restoredProviderSessionId),
    }),
  }));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  const baseUrl = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;

  const post = async (suffix: string, body?: unknown): Promise<{ status: number; body: Frame }> => {
    const response = await fetch(`${baseUrl}/api/session-hosts/${appSessionId}${suffix}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body ?? {}),
    });
    return { status: response.status, body: (await response.json()) as Frame };
  };
  const logLines = async (): Promise<Frame[]> => {
    try {
      return (await readFile(logPath, 'utf8'))
        .split('\n')
        .filter((line) => line.trim() !== '')
        .map((line) => JSON.parse(line) as Frame);
    } catch {
      return [];
    }
  };
  const requestMethods = (lines: Frame[]): string[] => lines
    .filter((entry) => entry.event === 'request')
    .map((entry) => String(entry.method));

  try {
    const started = await post('/start');
    assert.equal(started.status, 200, 'the host route starts the resident process');
    const firstPid = Number((started.body.data as { pid?: number })?.pid);
    assert.ok(Number.isInteger(firstPid) && firstPid > 0);

    await driver.run(
      appSessionId,
      { command: 'Say exactly: AGY_CLOSE_HISTORY', options: { cwd: sandbox.dir, model: 'gemini-4-hydrogen-low' } },
      createWriter(),
      context(null),
    );
    const firstSessionId = driver.readSession(appSessionId).sessionId;
    assert.ok(firstSessionId, 'the first process announced a provider session id');
    const firstMethods = requestMethods(await logLines());
    assert.deepEqual(
      firstMethods.slice(0, 5),
      ['initialize', 'authenticate', 'session/new', 'session/set_model', 'session/prompt'],
      'a cold Google Official session authenticates OAuth before prompting',
    );

    // Plain close: no force, no blocking leases.
    const plain = await post('/close', {});
    assert.equal(plain.status, 200, 'a host holding no blocking lease closes without force');
    await waitForGroupGone(firstPid);
    assert.equal(groupAlive(firstPid), false, 'plain close stops the resident process');
    assert.equal(manager.liveHostForSession(appSessionId), null, 'no live host remains');

    // Restore: the same app session id, the SAME provider conversation.
    const beforeRestore = (await logLines()).length;
    restoredProviderSessionId = firstSessionId;
    const restarted = await post('/start');
    assert.equal(restarted.status, 200, 'the session can be reopened after close');
    const secondPid = Number((restarted.body.data as { pid?: number })?.pid);
    assert.notEqual(secondPid, firstPid, 'the close really ended the old process');
    await driver.run(
      appSessionId,
      { command: 'Say exactly: AGY_CLOSE_RESTORED', options: { cwd: sandbox.dir, model: 'gemini-4-hydrogen-low' } },
      createWriter(),
      context(firstSessionId),
    );
    const restoredMethods = requestMethods((await logLines()).slice(beforeRestore));
    assert.equal(restoredMethods.includes('session/new'), false, 'restore must not start a new conversation');
    assert.ok(restoredMethods.includes('authenticate'), 'the restarted Google Official host authenticates before restore');
    assert.ok(restoredMethods.indexOf('authenticate') < restoredMethods.indexOf('session/load'));
    assert.ok(restoredMethods.includes('session/load'), 'restore loads the provider conversation');
    const load = (await logLines()).slice(beforeRestore)
      .find((entry) => entry.method === 'session/load');
    assert.equal(load?.sessionId, firstSessionId, 'the original provider session id is loaded');
    assert.equal(driver.readSession(appSessionId).sessionId, firstSessionId);

    // Force close: a live `cron` lease blocks a bodiless close; only a literal
    // `force: true` closes it — and that still only ends the process.
    assert.equal(
      manager.addLease(appSessionId, {
        kind: 'cron',
        id: 'agy-close-lifecycle-cron',
        recurring: true,
        expiresAt: Date.now() + 60_000,
      }),
      true,
      'the harness can put a real blocking lease on the live binding',
    );
    const refused = await post('/close', {});
    assert.equal(refused.status, 409, 'a blocking lease refuses an unforced close');
    assert.equal(
      (refused.body.error as { code?: string } | undefined)?.code,
      'SESSION_HAS_ACTIVE_LEASES',
    );
    assert.equal(groupAlive(secondPid), true, 'the refused close leaves the process running');

    const forced = await post('/close', { force: true });
    assert.equal(forced.status, 200, 'force:true bypasses the lease gate');
    await waitForGroupGone(secondPid);
    assert.equal(groupAlive(secondPid), false, 'force close stops the resident process');
    assert.equal(manager.liveHostForSession(appSessionId), null, 'no live host remains after force close');

    // The application-session binding and history survived BOTH closes: a
    // third process still loads the first conversation.
    const beforeThird = (await logLines()).length;
    restoredProviderSessionId = firstSessionId;
    const thirdStart = await post('/start');
    assert.equal(thirdStart.status, 200, 'the session can be reopened after a force close');
    const thirdPid = Number((thirdStart.body.data as { pid?: number })?.pid);
    await driver.run(
      appSessionId,
      { command: 'Say exactly: AGY_CLOSE_AFTER_FORCE', options: { cwd: sandbox.dir, model: 'gemini-4-hydrogen-low' } },
      createWriter(),
      context(firstSessionId),
    );
    assert.equal(driver.readSession(appSessionId).sessionId, firstSessionId);
    const thirdMethods = requestMethods((await logLines()).slice(beforeThird));
    assert.ok(thirdMethods.includes('session/load'), 'the third process still loads the original conversation');
    assert.equal(thirdMethods.includes('session/new'), false, 'no close mode converts history into a new conversation');

    const thirdClose = await post('/close', {});
    assert.equal(thirdClose.status, 200);
    await waitForGroupGone(thirdPid);

    console.log(
      `[agy-close] firstPid=${firstPid} sessionId=${String(firstSessionId)} `
        + `restoredPid=${secondPid} forceClosed=${thirdPid} `
        + `thirdMethods=${thirdMethods.join(',')}`,
    );
  } finally {
    await manager.shutdown({ timeoutMs: 2_000 }).catch(() => undefined);
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await sandbox.dispose();
  }
});

// ---------------------------
//--------------- (e) THE CAPABILITY IS DECLARED ONLY WITH MEASURED VALUES ------------
test('(e) agy declares resident only with measured features and mounts the driver', () => {
  const row = providerCapabilitiesService.getProviderCapabilities('agy');
  const modes = [...row.lifecycleModes];
  assert.deepEqual(modes, ['resident'], 'the A decision removed per-run: resident is the only mode');
  assert.equal(
    row.defaultLifecycleMode,
    'resident',
    'a new agy session starts resident, which is now the only mode',
  );
  assert.equal(row.multiplexedHost, false, 'one ACP process carries one conversation');
  assert.deepEqual(
    row.residentFeatures,
    EXPECTED_AGY_RESIDENT_FEATURES,
    'every feature states its measurement; nothing is inferred',
  );

  const provider = new AgyProvider();
  const driver = provider.hostDriver as (IProviderHostDriver & { run?: unknown }) | undefined;
  assert.ok(driver, 'the provider must mount the driver its declaration claims');
  assert.equal(driver.multiplexedHost, false);
  assert.equal(typeof driver.startResidentSession, 'function');
  assert.equal(typeof driver.run, 'function', 'the resident turn entry must be reachable');

  console.log(
    `[agy-resident] lifecycleModes=${modes.join(',')} default=${row.defaultLifecycleMode} `
      + `features=${JSON.stringify(row.residentFeatures)}`,
  );
});

// ---------------------------
//--------------- (g) THE ADVERTISED COMMANDS SURVIVE THE NO-TURN EARLY RETURN ------------
test('(g) an available_commands_update sent with no turn in flight is stored on the resident session', async () => {
  // The deterministic single-chunk arm: `session/new`'s reply and the commands
  // frame leave the fake in ONE stdout write, so readline dispatches the frame
  // before the reply continuation adopts the ACP session id on every run — the
  // pre-adopt race is a criterion, not a ~1-in-10 load accident.
  const rig = await createFakeRig({ env: { FAKE_AGY_COALESCE_SESSION_NEW_COMMANDS: '1' } });
  try {
    // The fake emits the frame right after its `session/new` reply and before it
    // accepts any prompt — the same ordering the real 1.5.25 server produced.
    // At that instant the driver has no active turn (and so no writer), which is
    // exactly the branch that used to `return` before reading the frame.
    const writer = createWriter();
    await rig.driver.run('agy-m2-session', turn('Say exactly: AGY_M2_ONE'), writer, createContext());

    await waitFor(
      () => rig.driver.readSession('agy-m2-session').availableCommands !== null,
      'the driver to store the advertised commands',
    );
    const reading = rig.driver.readSession('agy-m2-session');
    assert.ok(reading.sessionId, 'the commands frame must belong to the real ACP session');
    assert.deepEqual(
      reading.availableCommands,
      [
        { name: 'goal', description: 'Run until the specified goal is completely finished.' },
        { name: 'swarm', description: 'Run a swarm of agents working in parallel.' },
        { name: 'quay:execute', description: 'Drive a quay task toward done.' },
      ],
      'the same advertised entries must be readable back from the resident session',
    );
    // The control frame is not a transcript row: it must not have leaked into
    // the turn's streamed frames.
    assert.equal(
      writer.frames.filter((frame) => frame.kind === 'stream_delta').length,
      1,
      'the advertised-commands frame must not become a transcript row',
    );

    console.log(
      `[agy-resident] availableCommands=${reading.availableCommands
        .map((command) => command.name)
        .join(',')}`,
    );
  } finally {
    await rig.dispose();
  }
});

// ---------------------------
//--------------- (j) A PRE-ADOPT FRAME NEVER CROSSES A HOST BOUNDARY ------------
test('(j) a pre-adopt control frame is matched only on its own host and only when unambiguous', async () => {
  const { AgyHostUpdateRouter } = await import('@/modules/providers/list/agy/host/turn/agy-host-update-router.js');
  const { createAgyResidentSession } = await import('@/modules/providers/list/agy/host/resident/agy-resident-state.js');

  // Only the notification seam is exercised: no process is spawned here.
  const notifications: Array<(method: string, params: unknown) => void> = [];
  const connection = {
    pid: null,
    isAlive: () => false,
    onNotification(handler: (method: string, params: unknown) => void): () => void {
      notifications.push(handler);
      return () => {};
    },
    onServerRequest(): () => void {
      return () => {};
    },
    onExit(): void {},
  };
  const sessions = new Map<string, ReturnType<typeof createAgyResidentSession>>();
  // Every session starts unadopted (`sessionId === null`) — the shape at the
  // instant a coalesced `session/new` chunk is dispatched.
  sessions.set('app-b', createAgyResidentSession({
    appSessionId: 'app-b', hostId: 'host-b', cwd: '/workspace/agy-m2',
  }));

  const noop = (): void => {};
  const router = new AgyHostUpdateRouter({
    sessions,
    clients: new Map(),
    connections: new Map(),
    activeTurns: new Map(),
    createConnection: () => connection as never,
    hostLaunchFor: () => ({}) as never,
    requireOpenHost: noop,
    requireBoundSession: () => { throw new Error('not needed in this arm'); },
    handleExit: noop,
    permissions: { handlePermissionRequest: noop } as never,
    clientOptions: {},
    interruptGraceMs: 1,
    gatewayAuthFor: () => false,
    activity: noop,
    holdTurnLease: noop,
    releaseTurnLease: noop,
    ensureProviderSession: async () => { throw new Error('not needed in this arm'); },
    resolveBuiltinModel: () => null,
    recordResolvedModel: null,
    invalidateProfileCatalog: null,
  });
  const commands = {
    sessionUpdate: 'available_commands_update',
    availableCommands: [{ name: 'goal', description: 'Run until done.' }],
  };

  // host-a's client receives a frame naming an id no session holds. host-b owns
  // the only unadopted session; it must NOT be attributed across the boundary.
  router.clientFor('host-a');
  notifications[0]?.('session/update', { sessionId: 'acp-a', update: commands });
  assert.equal(
    sessions.get('app-b')?.availableCommands,
    null,
    "a frame on one host must never reach another host's unadopted session",
  );

  // Two unadopted sessions on ONE host make attribution a guess: drop the frame.
  sessions.set('app-a1', createAgyResidentSession({
    appSessionId: 'app-a1', hostId: 'host-a', cwd: '/workspace/agy-m2',
  }));
  sessions.set('app-a2', createAgyResidentSession({
    appSessionId: 'app-a2', hostId: 'host-a', cwd: '/workspace/agy-m2',
  }));
  notifications[0]?.('session/update', { sessionId: 'acp-a', update: commands });
  assert.equal(sessions.get('app-a1')?.availableCommands, null, 'an ambiguous attribution must drop the frame');
  assert.equal(sessions.get('app-a2')?.availableCommands, null);

  // An already adopted session keeps the exact-id fast path.
  sessions.delete('app-a1');
  const adopted = sessions.get('app-a2');
  assert.ok(adopted);
  adopted.sessionId = 'acp-a';
  notifications[0]?.('session/update', { sessionId: 'acp-a', update: commands });
  assert.deepEqual(adopted.availableCommands, commands.availableCommands);

  // A single unadopted binding on the receiving host owns a pre-adopt frame —
  // even though the id lookup walks the session map first (`sessions.values()`
  // is a single-use iterator).
  sessions.set('app-a3', createAgyResidentSession({
    appSessionId: 'app-a3', hostId: 'host-a', cwd: '/workspace/agy-m2',
  }));
  notifications[0]?.('session/update', { sessionId: 'acp-a3', update: commands });
  assert.deepEqual(sessions.get('app-a3')?.availableCommands, commands.availableCommands);
});

// ---------------------------
//--------------- (h) A DEAD PROCESS MUST RE-LOAD, NOT PROMPT A STRANGER ------------
test('(h) a process that died re-loads its provider conversation instead of prompting one it never loaded', async () => {
  const appSessionId = 'agy-exit-reload';
  const sandbox = await createFakeAgySandbox();
  const logPath = path.join(sandbox.dir, 'acp.log');
  const executable = path.join(sandbox.dir, 'bin', 'agy');
  const manager = createSessionHostManager();
  const context = (providerSessionId: string | null) => ({
    ...createContext(),
    resolveProviderSessionId: () => providerSessionId,
  });
  const driver = new AgyHostDriver({
    host: manager,
    launch: {
      command: executable,
      args: ['acp'],
      cwd: sandbox.dir,
      env: { ...sandbox.env, FAKE_AGY_ACP_LOG: logPath },
    },
    interruptGraceMs: 500,
    closeRequestMs: 500,
  });
  const logLines = async (): Promise<Frame[]> => {
    try {
      return (await readFile(logPath, 'utf8'))
        .split('\n')
        .filter((line) => line.trim() !== '')
        .map((line) => JSON.parse(line) as Frame);
    } catch {
      return [];
    }
  };
  const requestMethods = (lines: Frame[]): string[] => lines
    .filter((entry) => entry.event === 'request')
    .map((entry) => String(entry.method));

  try {
    // The cold process: `session/new` is what issues the provider conversation id.
    const first = await driver.startResidentSession(appSessionId, {
      options: { cwd: sandbox.dir, model: 'gemini-4-hydrogen-low' },
      context: context(null),
    });
    await driver.run(
      appSessionId,
      { command: 'Say exactly: AGY_EXIT_ONE', options: { cwd: sandbox.dir, model: 'gemini-4-hydrogen-low' } },
      createWriter(),
      context(null),
    );
    const providerSessionId = driver.readSession(appSessionId).sessionId;
    assert.ok(providerSessionId, 'the first process announced a provider session id');
    const firstPid = Number(first.pid);
    assert.ok(Number.isInteger(firstPid) && firstPid > 0);

    // The process dies on its own. No `closeHost` is asked for, so the ONLY path
    // that runs is the transport's exit report — the same path the incident took
    // when the resident `agy acp` process was SIGTERM'd under a live session.
    const beforeExit = (await logLines()).length;
    process.kill(-firstPid, 'SIGKILL');
    await waitFor(
      () => manager.liveHostForSession(appSessionId) === null,
      'the driver to report the exited host',
    );

    // A replacement process for the SAME app session, handed the SAME provider
    // conversation the row names.
    const second = await driver.startResidentSession(appSessionId, {
      options: { cwd: sandbox.dir, model: 'gemini-4-hydrogen-low' },
      context: context(providerSessionId),
    });
    assert.notEqual(Number(second.pid), firstPid, 'the replacement is a new process');
    await driver.run(
      appSessionId,
      { command: 'Say exactly: AGY_EXIT_TWO', options: { cwd: sandbox.dir, model: 'gemini-4-hydrogen-low' } },
      createWriter(),
      context(providerSessionId),
    );

    const secondMethods = requestMethods((await logLines()).slice(beforeExit));
    // The defect this arm pins: a session row that survived the exit still says
    // `providerSessionLoaded === true`, so the replacement process skips the load
    // and prompts a conversation it has never spoken to — which the real ACP
    // server rejects with `Session not found`.
    assert.ok(
      secondMethods.includes('session/load'),
      `the replacement process must load the provider conversation; got ${secondMethods.join(',')}`,
    );
    assert.equal(
      secondMethods.includes('session/new'),
      false,
      'a dead process must not be replaced by a fresh conversation',
    );
    assert.ok(
      secondMethods.indexOf('session/load') < secondMethods.indexOf('session/prompt'),
      `the load must precede the prompt; got ${secondMethods.join(',')}`,
    );
    const load = (await logLines()).slice(beforeExit)
      .find((entry) => entry.method === 'session/load');
    assert.equal(load?.sessionId, providerSessionId, 'the row\'s provider session id is the one loaded');
    assert.equal(driver.readSession(appSessionId).sessionId, providerSessionId);

    console.log(
      `[agy-exit-reload] providerSessionId=${providerSessionId} firstPid=${firstPid} `
        + `secondPid=${second.pid} secondMethods=${secondMethods.join(',')}`,
    );

    await driver.closeHost(manager.liveHostForSession(appSessionId) ?? ({} as ProcessHost), 'user')
      .catch(() => undefined);
  } finally {
    await manager.shutdown({ timeoutMs: 2_000 }).catch(() => undefined);
    await sandbox.dispose();
  }
});

// ---------------------------
//--------------- (i) A REFUSED LOAD SURFACES AND NEVER FORKS A CONVERSATION ------------
test('(i) a refused session/load surfaces the error, keeps the id, and issues no session/new', async () => {
  const appSessionId = 'agy-load-refused';
  const sandbox = await createFakeAgySandbox();
  const logPath = path.join(sandbox.dir, 'acp.log');
  const executable = path.join(sandbox.dir, 'bin', 'agy');
  const providerSessionId = 'provider-conversation-that-cannot-be-loaded';
  const driver = new AgyHostDriver({
    launch: {
      command: executable,
      args: ['acp'],
      cwd: sandbox.dir,
      // The fixture's negative arm: this child answers `session/load` with
      // `-32000 Session not found`, the measured shape of a conversation the
      // server does not have.
      env: { ...sandbox.env, FAKE_AGY_ACP_LOG: logPath, FAKE_AGY_FAIL_LOAD: '1' },
    },
    interruptGraceMs: 500,
    closeRequestMs: 500,
  });
  const host = createHost(appSessionId, providerSessionId);
  const sink = createSink();
  const logLines = async (): Promise<Frame[]> => {
    try {
      return (await readFile(logPath, 'utf8'))
        .split('\n')
        .filter((line) => line.trim() !== '')
        .map((line) => JSON.parse(line) as Frame);
    } catch {
      return [];
    }
  };
  const requestMethods = (lines: Frame[]): string[] => lines
    .filter((entry) => entry.event === 'request')
    .map((entry) => String(entry.method));

  try {
    await driver.startHost(host, sink);
    await driver.bind(host, [...host.bindings.values()][0]);

    const writer = createWriter();
    await assert.rejects(
      driver.run(
        appSessionId,
        { command: 'Say exactly: AGY_LOAD_REFUSED', options: { cwd: sandbox.dir, model: 'gemini-4-hydrogen-low' } },
        writer,
        createContext(),
      ),
      /Session not found/,
      'a load the ACP server refuses must surface to the caller',
    );

    const methods = requestMethods(await logLines());
    assert.ok(methods.includes('session/load'), `the load was attempted; got ${methods.join(',')}`);
    assert.equal(
      methods.includes('session/new'),
      false,
      'a failed load must never be converted into a fresh conversation',
    );
    assert.equal(
      methods.includes('session/prompt'),
      false,
      'no prompt may be written into a conversation this process never loaded',
    );
    // The row still names the user's conversation, so a later repair can load it.
    assert.equal(
      driver.readSession(appSessionId).sessionId,
      providerSessionId,
      'the provider session id is preserved for a later repair',
    );

    console.log(
      `[agy-load-refused] methods=${methods.join(',')} preservedId=${providerSessionId}`,
    );
  } finally {
    await driver.closeHost(host, 'user').catch(() => undefined);
    await sandbox.dispose();
  }
});

// ---------------------------
//--- (g) THE STATIC FALLBACK ID IS ONE THE LIVE ACP SESSION ACCEPTS ------------
test('(g) a custom id resolves to the static built-in and session/set_model accepts it', async () => {
  // `agyDefaultBuiltinModel` is the resolver the driver uses when no adapter
  // catalog is injected; it must hand `session/set_model` an id the live
  // session advertises. The fake only advertises the captured catalog, so this
  // is not a constant-literal assertion: the old four tier ids are rejected on
  // the same connection.
  const sandbox = await createFakeAgySandbox();
  const connection = new AgyAcpConnection({
    launch: {
      command: path.join(sandbox.dir, 'bin', 'agy'),
      args: ['acp'],
      cwd: sandbox.dir,
      // A gateway-profile child: the fake answers with the captured 21-row
      // catalog, whose only Gemini builtins are the static table's.
      env: { ...sandbox.env, AGY_ACP_ENABLE_GATEWAY_AUTH: '1' },
    },
    requestTimeoutMs: 10_000,
  });
  try {
    await connection.initialize();
    await connection.request('authenticate', { methodId: 'gateway' });
    const session = (await connection.request('session/new', {
      cwd: sandbox.dir,
      mcpServers: [],
    })) as {
      sessionId: string;
      models: { availableModels: Array<{ modelId: string }>; currentModelId: string };
    };
    const advertised = session.models.availableModels.map((model) => model.modelId);

    // A custom/legacy id resolves onto the static built-in default on the
    // GATEWAY route (the static table's provenance); the official route answers
    // null, so an unverified id never reaches `session/set_model`.
    const fallback = agyDefaultBuiltinModel('v41', 'gateway');
    assert.equal(fallback, AGY_PREDEFINED_MODELS.DEFAULT, 'a custom id resolves to the static default');
    // ...which the live session advertises and accepts.
    assert.ok(advertised.includes(fallback), `the fallback id ${fallback} is on the live catalog`);
    assert.deepEqual(
      await connection.request('session/set_model', {
        sessionId: session.sessionId,
        modelId: fallback,
      }),
      {},
      'session/set_model accepts the fallback id instead of answering -32602',
    );

    // The ids the stale table carried are not advertised and are rejected, so
    // the assertion above cannot pass for the wrong table.
    for (const stale of [
      'gemini-4-hydrogen-high',
      'gemini-4-hydrogen-xhigh',
      'gemini-4-hydrogen-medium',
      'gemini-4-hydrogen-low',
    ]) {
      assert.equal(advertised.includes(stale), false, `${stale} is not advertised`);
      await assert.rejects(
        () => connection.request('session/set_model', { sessionId: session.sessionId, modelId: stale }),
        (error: unknown) => /Unknown model ID/.test(String((error as Error)?.message ?? '')),
        `${stale} is rejected by the live session`,
      );
    }
  } finally {
    await connection.close();
    await sandbox.dispose();
  }
});
