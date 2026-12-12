/**
 * agy ACP: the turn AFTER a timeout/cancel must not race the cancellation.
 *
 * Why this criterion exists. `session/prompt` is settled locally when its
 * watchdog fires, and the client sends `session/cancel`, but the agent does not
 * stop at the same instant. The measured failure (2026-12-10, session
 * `1f404370-…`) was the next `chat.send` reaching the agent inside that window:
 *
 *   [agy] ACP prompt failed code=AGY_ACP_REQUEST_TIMEOUT idleMs=120000
 *   [agy] ACP prompt failed code=AGY_ACP_RPC_ERROR
 *     Can't add this prompt to session … the running prompt is being cancelled;
 *     wait for it to finish, then send this prompt again
 *
 * The user sees "the previous turn timed out, then the next turn failed". This
 * file pins the serialization fact that removes that second failure:
 *
 *   (1) a prompt dispatched after a timed-out turn is NOT written while the
 *       agent is still cancelling; it is written once the agent's own
 *       `stopReason: "cancelled"` reply completes the cancellation;
 *   (2) if the agent still refuses it ("running prompt is being cancelled"),
 *       exactly one bounded retry follows, and the turn still produces one
 *       complete/one assistant segment (no duplicate user row or terminal);
 *   (3) a normal abort keeps working: cancel is a notification, the turn
 *       settles, the process survives, and the very next turn is accepted;
 *   (4) the process survives all of it and `closeHost` leaves no group member.
 *
 * Everything is driven through the shipped driver + real `AgyAcpConnection`
 * over the committed fake executable, so the timers under test are the
 * production ones. The idle window is the env knob (`AGY_ACP_PROMPT_IDLE_TIMEOUT_MS`)
 * — 150 ms here, never the real two minutes.
 *
 * Run directly:
 *   npx tsx --tsconfig server/tsconfig.json --test \
 *     server/modules/providers/tests/agy-cancel-timeout-serialization.test.ts
 */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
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

process.env.JWT_SECRET ??= 'agy-cancel-timeout-serialization-test-secret';
delete process.env.VITE_IS_PLATFORM;

// The watchdog is the DEFAULT; the ambient operator knobs would turn it into a
// fixed window. 150 ms keeps the criterion cheap and is the env knob this task
// promises to keep working (AC5).
delete process.env.AGY_ACP_PROMPT_TIMEOUT_MS;
process.env.AGY_ACP_PROMPT_IDLE_TIMEOUT_MS = '150';
process.env.AGY_ACP_PROMPT_CEILING_MS = '60000';
delete process.env.AGY_ACP_CANCEL_GRACE_MS;
delete process.env.AGY_ACP_CANCELLED_PROMPT_RETRY_DELAY_MS;

const { AgyHostDriver } = await import(
  '@/modules/providers/list/agy/host/agy-host-driver.provider.js'
);
const {
  DEFAULT_AGY_ACP_PROMPT_IDLE_TIMEOUT_MS,
  agyAcpPromptIdleTimeoutMs,
  isAgyRunningPromptCancelledError,
} = await import('@/modules/providers/list/agy/acp/agy-acp-client.js');

type Frame = Record<string, unknown>;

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

function createSink(): IProviderHostDriverSink & { leases: Array<{ appSessionId: string; lease: HostLease }> } {
  const leases: Array<{ appSessionId: string; lease: HostLease }> = [];
  return {
    leases,
    leaseAdded(appSessionId: string, lease: HostLease): void {
      leases.push({ appSessionId, lease });
    },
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

type Rig = {
  driver: InstanceType<typeof AgyHostDriver>;
  host: ProcessHost;
  logPath: string;
  logLines: () => Promise<Frame[]>;
  dispose: () => Promise<void>;
};

/**
 * One fake-backed driver.
 *
 * The fake's own ACP log is the wire reading: `session/prompt` requests,
 * `session/cancel`, and the delayed `cancel-complete` are all recorded there,
 * so "was the next prompt written before the cancellation finished?" is a
 * ORDER question over the log, not a wall-clock guess.
 */
async function createRig(appSessionId: string, cancelDelayMs: number): Promise<Rig> {
  const sandbox = await createFakeAgySandbox();
  const logPath = path.join(sandbox.dir, 'acp.log');
  const executable = path.join(sandbox.dir, 'bin', 'agy');
  const driver = new AgyHostDriver({
    launch: {
      command: executable,
      args: ['acp'],
      cwd: sandbox.dir,
      env: {
        ...sandbox.env,
        FAKE_AGY_ACP_LOG: logPath,
        FAKE_AGY_CANCEL_DELAY_MS: String(cancelDelayMs),
      },
    },
    interruptGraceMs: 500,
    closeRequestMs: 500,
    // Larger than the fake's 500 ms unwinding window: the agent's own reply is
    // the signal that releases the next prompt, not the fallback.
    cancelGraceMs: 2_000,
    cancelledPromptRetryDelayMs: 50,
  });
  const host = createHost(appSessionId);
  await driver.startHost(host, createSink());
  await driver.bind(host, [...host.bindings.values()][0]);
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
  return {
    driver,
    host,
    logPath,
    logLines,
    dispose: async () => {
      await driver.closeHost(host, 'user').catch(() => undefined);
      await sandbox.dispose();
    },
  };
}

const turn = (text: string) => ({ command: text, options: { cwd: '/workspace/agy-cancel' } });

/** The accepted `session/prompt` requests, in log order. */
const promptRequests = (lines: Frame[]): Array<{ index: number; at: unknown }> => lines
  .map((line, index) => ({ line, index }))
  .filter(({ line }) => line.event === 'request' && line.method === 'session/prompt')
  .map(({ line, index }) => ({ index, at: line.at }));

/** The measured refusal marker lines. */
const rejectedDuringCancelling = (lines: Frame[]): Frame[] => lines
  .filter((line) => line.event === 'prompt-rejected-cancelling');

test('AC5: the idle window stays the documented env knob and this file drives it short', () => {
  assert.equal(DEFAULT_AGY_ACP_PROMPT_IDLE_TIMEOUT_MS, 120_000);
  assert.equal(agyAcpPromptIdleTimeoutMs({}), 120_000);
  assert.equal(
    agyAcpPromptIdleTimeoutMs({ AGY_ACP_PROMPT_IDLE_TIMEOUT_MS: '150' }),
    150,
    'the env knob is what a short criterion window uses',
  );
  assert.equal(process.env.AGY_ACP_PROMPT_IDLE_TIMEOUT_MS, '150');
});

test('AC2: a prompt refused while cancelling is retried once and produces one terminal', async () => {
  const appSessionId = 'agy-cancel-retry';
  const rig = await createRig(appSessionId, 0);
  try {
    const context = createContext();
    await rig.driver.run(
      appSessionId,
      turn('Say exactly: AGY_CANCEL_FIRST'),
      createWriter(),
      context,
    );

    const writer = createWriter();
    await rig.driver.run(
      appSessionId,
      turn('FAKE_AGY_CANCEL_REJECT_ONCE: after the first turn'),
      writer,
      context,
    );

    assert.equal(
      rig.driver.readSession(appSessionId).lastStopReason,
      'end_turn',
      'the bounded retry must let the second turn finish normally',
    );

    const lines = await rig.logLines();
    const rejected = rejectedDuringCancelling(lines);
    assert.equal(rejected.length, 1, 'the driver must retry exactly once after the refusal');
    assert.equal(rejected[0]?.once, true, 'the refusal is the deterministic retry arm');

    // One accepted prompt for the first turn, one for the successful retry.
    assert.equal(
      promptRequests(lines).length,
      2,
      'the second turn must be written exactly twice: the refused attempt and its one retry',
    );

    // The retry must not duplicate the client-visible terminal rows.
    assert.equal(writer.frames.filter((frame) => frame.kind === 'complete').length, 1);
    assert.equal(writer.frames.filter((frame) => frame.kind === 'stream_end').length, 1);
    assert.equal(writer.frames.filter((frame) => frame.kind === 'stream_delta').length, 1);
    assert.equal(writer.frames.filter((frame) => frame.kind === 'error').length, 0);
  } finally {
    await rig.dispose();
  }
});

test('AC1: the next prompt waits for the agent to finish cancelling, then runs once', async () => {
  const appSessionId = 'agy-cancel-serialize';
  const rig = await createRig(appSessionId, 500);
  try {
    const context = createContext();
    const firstWriter = createWriter();
    await rig.driver.run(
      appSessionId,
      turn('FAKE_AGY_SLOW: stall until the idle window fires'),
      firstWriter,
      context,
    );

    // The timed-out turn is reported as a timeout, and the conversation is
    // marked as still unwinding.
    const errorFrame = firstWriter.frames.find((frame) => frame.kind === 'error');
    assert.ok(errorFrame, 'the first turn must report its timeout');
    assert.equal(errorFrame.code, 'AGY_ACP_REQUEST_TIMEOUT');
    assert.equal(
      rig.driver.readSession(appSessionId).cancelling,
      true,
      'a timed-out turn must leave the conversation in the cancelling state',
    );

    // Dispatch the next turn immediately: the agent is 500 ms away from
    // finishing the cancel. The gate — not luck — must hold this prompt back.
    const secondWriter = createWriter();
    await rig.driver.run(
      appSessionId,
      turn('Say exactly: AGY_CANCEL_AFTER_TIMEOUT'),
      secondWriter,
      context,
    );

    assert.equal(
      rig.driver.readSession(appSessionId).lastStopReason,
      'end_turn',
      'the turn after a cancellation must run normally',
    );
    assert.equal(
      rig.driver.readSession(appSessionId).cancelling,
      false,
      'the gate must be released once the agent finished cancelling',
    );

    const lines = await rig.logLines();
    const prompts = promptRequests(lines);
    assert.equal(prompts.length, 2, 'one accepted prompt for each turn');
    assert.equal(
      rejectedDuringCancelling(lines).length,
      0,
      'the serialized prompt must never meet the "being cancelled" refusal',
    );
    const cancelIndex = lines.findIndex((line) => line.event === 'cancel-complete');
    assert.ok(cancelIndex >= 0, 'the fake must record when its cancellation completed');
    assert.ok(
      prompts[1]!.index > cancelIndex,
      'the second session/prompt must be written AFTER the agent completed the cancel',
    );

    // One user row → one turn → one terminal frame; the serialization may not
    // create duplicates.
    assert.equal(secondWriter.frames.filter((frame) => frame.kind === 'complete').length, 1);
    assert.equal(secondWriter.frames.filter((frame) => frame.kind === 'stream_end').length, 1);
    assert.equal(secondWriter.frames.filter((frame) => frame.kind === 'stream_delta').length, 1);
    assert.equal(secondWriter.frames.filter((frame) => frame.kind === 'error').length, 0);

    // AC4: the process survived the timeout + cancellation + next turn.
    const pid = rig.driver.readSession(appSessionId).pid;
    assert.ok(pid && Number.isInteger(pid));
    process.kill(pid!, 0);
    await rig.driver.closeHost(rig.host, 'user');
    await waitForGroupGone(pid!);
    assert.equal(groupAlive(pid!), false, 'closeHost must leave no process-group member');
  } finally {
    await rig.dispose();
  }
});

test('AC3: a normal abort keeps the process and the next turn is accepted', async () => {
  const appSessionId = 'agy-cancel-abort';
  const rig = await createRig(appSessionId, 0);
  try {
    const context = createContext();
    const slowWriter = createWriter();
    const slowRun = rig.driver.run(
      appSessionId,
      turn('FAKE_AGY_SLOW: count for a while'),
      slowWriter,
      context,
    );
    await waitFor(
      () => slowWriter.frames.some((frame) => frame.content === 'FAKE_ACP_WORKING'),
      'the slow turn to stream its first chunk',
    );
    const pid = rig.driver.readSession(appSessionId).pid;
    assert.ok(pid && Number.isInteger(pid));

    assert.equal(await rig.driver.interrupt(rig.host, appSessionId), true);
    await slowRun;
    assert.equal(
      rig.driver.readSession(appSessionId).lastStopReason,
      'cancelled',
      'the aborted turn settles as cancelled',
    );
    assert.equal(rig.driver.readSession(appSessionId).pid, pid, 'the cancel must not replace the process');
    process.kill(pid!, 0);

    const afterWriter = createWriter();
    await rig.driver.run(
      appSessionId,
      turn('Say exactly: AGY_CANCEL_AFTER_ABORT'),
      afterWriter,
      context,
    );
    assert.equal(rig.driver.readSession(appSessionId).lastStopReason, 'end_turn');
    assert.equal(rig.driver.readSession(appSessionId).pid, pid, 'the next turn runs on the same process');
    assert.equal(
      rejectedDuringCancelling(await rig.logLines()).length,
      0,
      'a normal abort must not leave a refusal for the next prompt',
    );
  } finally {
    await rig.dispose();
  }
});

test('the refusal detector matches the measured agent sentence', () => {
  assert.equal(
    isAgyRunningPromptCancelledError(new Error(
      "agy ACP session/prompt failed: Can't add this prompt to session x: "
        + 'the running prompt is being cancelled; wait for it to finish, then send this prompt again',
    )),
    true,
  );
  assert.equal(isAgyRunningPromptCancelledError(new Error('some other failure')), false);
});
