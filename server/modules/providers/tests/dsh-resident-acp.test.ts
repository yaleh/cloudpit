/**
 * dsh provider M2 — resident multiplexed ACP host driver.
 *
 * Proves the shape the M0 contract measured, through the driver surface the
 * application uses (`IProviderHostDriver` plus the resident `run` entry):
 *
 *   1. one `dsh --profile acp` process serves two isolated sessions and two
 *      turns per session;
 *   2. same-cwd `session/resume` succeeds and a mismatched cwd fails closed
 *      without opening a replacement conversation;
 *   3. a second concurrent prompt receives the named busy result and is never
 *      written to the wire; `session/cancel` is an id-less notification and the
 *      process accepts the next turn;
 *   4. model/effort changes use `session/set_config_option`;
 *   5. launch facts pin the exact package, the ACP profile, the per-user
 *      DSH_HOME and `compression:none`, and an unsupported ACP method is
 *      refused before any frame is written;
 *   6. shutdown signals the process group and leaves no child pid behind.
 *
 * The fake `dsh` is the committed M0 fake; it records the inbound wire only
 * when `FAKE_DSH_FRAME_LOG` is set. Real external DSH prompt/permission
 * behaviour stays not-evaluated (M3's real-app task owns that arm).
 *
 * Run directly:
 *   npx tsx --tsconfig server/tsconfig.json --test \
 *     server/modules/providers/tests/dsh-resident-acp.test.ts
 */
import assert from 'node:assert/strict';
import { mkdir, readFile, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import type { IProviderHostDriverSink } from '@/shared/interfaces.js';
import type {
  AnyRecord,
  ProcessHost,
  ProviderRuntimeContext,
  ProviderRuntimeWriter,
  SessionBinding,
} from '@/shared/types.js';

import {
  DSH_ACP_METHOD_UNSUPPORTED_CODE,
  DSH_PACKAGE_SPECIFIER,
  DSH_PINNED_PACKAGE_VERSION,
  DSH_ACP_PROFILE,
  DSH_COMPRESSION_PATCH_TEXT,
  DSH_VERIFIED_ACP_METHODS,
  DshAcpHost,
  prepareDshAcpLaunch,
} from '@/modules/providers/list/dsh/acp/host.js';
import { AcpConnectionBase } from '@/modules/providers/shared/base/acp-connection.js';
import { DSH_ACP_CWD_MISMATCH_CODE } from '@/modules/providers/list/dsh/acp/driver.js';
import { DSH_ACP_BUSY_CODE } from '@/modules/providers/list/dsh/acp/session-state.js';
import { createDshSettingsSource } from '@/modules/providers/list/dsh/dsh-settings-service.js';
import { createSessionHostManager } from '@/modules/session-hosts/index.js';
import { DshProvider } from '@/modules/providers/list/dsh/provider.js';
import {
  MEASURED_DSH_VERSION,
  createFakeDshSandbox,
  type FakeDshSandbox,
} from './helpers/fake-dsh-executable.js';

const PROVIDER_RUNTIME_CONTEXT = {
  resolveSessionOwnerId: () => 1,
} as unknown as ProviderRuntimeContext;

type Frame = AnyRecord;

type CapturedWriter = {
  writer: ProviderRuntimeWriter;
  frames: Frame[];
};

const createWriter = (): CapturedWriter => {
  const frames: Frame[] = [];
  return {
    frames,
    writer: {
      send(data: unknown): void {
        frames.push(data as Frame);
      },
    },
  };
};

const createHostRecord = (hostId: string): ProcessHost => ({
  hostId,
  provider: 'dsh',
  mode: 'resident',
  state: 'starting',
  pid: null,
  startedAt: Date.now(),
  scopeKey: 'dsh-user:1',
  bindings: new Map<string, SessionBinding>(),
  closeReason: null,
});

const createBinding = (appSessionId: string, providerSessionId: string | null = null): SessionBinding => ({
  appSessionId,
  providerSessionId,
  state: 'idle',
  leases: [],
  lastActivityAt: Date.now(),
  peerName: null,
  detachReason: null,
});

const createSink = (): IProviderHostDriverSink => ({
  leaseAdded: () => {},
  leaseRemoved: () => {},
  activity: () => {},
  identity: () => {},
  exited: () => {},
});

const delay = (milliseconds: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, milliseconds);
  });

const waitFor = async (
  predicate: () => boolean | Promise<boolean>,
  message: string,
  timeoutMs = 8_000,
): Promise<void> => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await delay(20);
  }
  throw new Error(`timed out waiting for ${message}`);
};

const readFrames = async (filePath: string): Promise<Frame[]> => {
  let text: string;
  try {
    text = await readFile(filePath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '')
    .map((line) => JSON.parse(line) as Frame);
};

const methodsOf = (frames: Frame[]): string[] =>
  frames
    .map((frame) => (typeof frame.method === 'string' ? frame.method : null))
    .filter((method): method is string => method !== null);

const pidIsAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ESRCH';
  }
};

type SandboxWithLog = {
  sandbox: FakeDshSandbox;
  frameLog: string;
  descendantPidFile: string;
  settingsSource: ReturnType<typeof createDshSettingsSource>;
};

const createSandbox = async (options: { descendant?: boolean } = {}): Promise<SandboxWithLog> => {
  const frameLog = path.join(os.tmpdir(), `fake-dsh-frames-${process.pid}-${Date.now()}.jsonl`);
  const descendantPidFile = path.join(os.tmpdir(), `fake-dsh-descendant-${process.pid}-${Date.now()}.pid`);
  const env: NodeJS.ProcessEnv = { FAKE_DSH_FRAME_LOG: frameLog };
  if (options.descendant) env.FAKE_DSH_DESCENDANT_PID_FILE = descendantPidFile;
  const sandbox = await createFakeDshSandbox({ env });
  const settingsSource = createDshSettingsSource({
    settingsPath: path.join(sandbox.dir, 'cloudpit', 'dsh.settings.json'),
    secretsDir: path.join(sandbox.dir, 'cloudpit', 'dsh.secrets'),
    dshHome: sandbox.dshHome,
  });
  const defaults = settingsSource.read();
  await settingsSource.write({
    expectedRevision: defaults.revision,
    profile: defaults.profile,
    apiKey: 'sk-fake-dsh-test-credential',
  });
  return { sandbox, frameLog, descendantPidFile, settingsSource };
};

const disposeSandbox = async (created: SandboxWithLog): Promise<void> => {
  await created.sandbox.dispose();
  await rm(created.frameLog, { force: true });
  await rm(created.descendantPidFile, { force: true });
};

const createProvider = (created: SandboxWithLog): DshProvider => new DshProvider({
  dshHome: created.sandbox.dshHome,
  hostPort: null,
  permissionDecision: 'allow-once',
  settingsSource: created.settingsSource,
  launch: {
    command: created.sandbox.executable,
    env: created.sandbox.env,
  },
});

test('the shared ACP envelope owns the DSH host (negative control)', async () => {
  const created = await createSandbox();
  try {
    const facts = await prepareDshAcpLaunch({ dshHome: created.sandbox.dshHome });
    const host = new DshAcpHost({ launch: facts });

    // Spawn, process group, NDJSON framing, request correlation, server-request
    // dispatch and one idempotent close are the shared base's contract. A
    // hand-written host (the pre-migration shape) is none of these: the
    // prototype and the registration seams are exactly what it lacks, so this
    // assertion goes red the moment the envelope is copied back into DSH.
    assert.equal(host instanceof AcpConnectionBase, true);
    assert.equal(Object.getPrototypeOf(DshAcpHost.prototype), AcpConnectionBase.prototype);
    assert.equal(typeof host.onNotification, 'function');
    assert.equal(typeof host.onServerRequest, 'function');
    assert.equal(typeof host.close, 'function');
    assert.equal(host.pid, null);
    assert.equal(host.isAlive(), false);
  } finally {
    await disposeSandbox(created);
  }
});

test('launch facts pin the package, profile, per-user DSH_HOME and compression:none', async () => {
  const created = await createSandbox();
  try {
    const facts = await prepareDshAcpLaunch({ dshHome: created.sandbox.dshHome });

    assert.equal(MEASURED_DSH_VERSION, DSH_PINNED_PACKAGE_VERSION);
    assert.equal(DSH_PINNED_PACKAGE_VERSION, '0.2.2-rc.5');
    assert.equal(facts.packageSpecifier, '@deepseek-ai/dsh@0.2.2-rc.5');
    assert.equal(DSH_PACKAGE_SPECIFIER, facts.packageSpecifier);
    assert.equal(facts.command, 'npx');
    assert.deepEqual(facts.args.slice(0, 2), ['-y', facts.packageSpecifier]);
    assert.equal(facts.args[facts.args.indexOf('--profile') + 1], DSH_ACP_PROFILE);
    assert.equal(facts.args[facts.args.indexOf('--patch') + 1], facts.patchPath);
    assert.equal(facts.env.DSH_HOME, created.sandbox.dshHome);
    assert.equal(facts.profile, 'acp');
    assert.equal(facts.compression, 'none');

    const patchText = await readFile(facts.patchPath, 'utf8');
    assert.equal(patchText, DSH_COMPRESSION_PATCH_TEXT);
    assert.match(patchText, /compression: none/);
    // The overlay replaces the whole config object, so it must restate root.
    assert.match(patchText, /root: !!js dshHomePath\('sessions'\)/);
  } finally {
    await disposeSandbox(created);
  }
});

test('one process serves two isolated sessions and two turns per session, and refuses a concurrent prompt', async () => {
  const created = await createSandbox();
  const cwdA = path.join(created.sandbox.dir, 'workspace-a');
  const cwdB = path.join(created.sandbox.dir, 'workspace-b');
  await mkdir(cwdA, { recursive: true });
  await mkdir(cwdB, { recursive: true });

  const provider = createProvider(created);
  const driver = provider.residentHostDriver;
  const host = createHostRecord('dsh-host-multiplex');
  const sink = createSink();
  const writerA = createWriter();
  const writerB = createWriter();

  try {
    assert.equal(driver.multiplexedHost, true, 'the one process may serve several conversations');
    await driver.startHost(host, sink);
    await driver.bind(host, createBinding('app-a'));
    await driver.bind(host, createBinding('app-b'));

    await driver.run('app-a', { command: 'turn a1', options: { cwd: cwdA } }, writerA.writer, PROVIDER_RUNTIME_CONTEXT);
    await driver.run('app-a', { command: 'turn a2', options: { cwd: cwdA } }, writerA.writer, PROVIDER_RUNTIME_CONTEXT);
    await driver.run('app-b', { command: 'turn b1', options: { cwd: cwdB } }, writerB.writer, PROVIDER_RUNTIME_CONTEXT);
    await driver.run('app-b', { command: 'turn b2', options: { cwd: cwdB } }, writerB.writer, PROVIDER_RUNTIME_CONTEXT);

    const readingA = driver.readSession('app-a');
    const readingB = driver.readSession('app-b');
    assert.ok(readingA.providerSessionId);
    assert.ok(readingB.providerSessionId);
    assert.notEqual(readingA.providerSessionId, readingB.providerSessionId);
    assert.equal(readingA.cwd, cwdA);
    assert.equal(readingB.cwd, cwdB);
    assert.equal(readingA.active, false);
    assert.equal(readingB.active, false);

    let frames = await readFrames(created.frameLog);
    const methods = methodsOf(frames);
    assert.equal(methods.filter((method) => method === 'initialize').length, 1);
    assert.equal(methods.filter((method) => method === 'session/new').length, 2);
    assert.equal(methods.filter((method) => method === 'session/prompt').length, 4);
    assert.equal(host.pid !== null, true, 'the host record carries the one child pid');

    const newCalls = frames.filter((frame) => frame.method === 'session/new');
    const newCwds = newCalls.map((frame) => (frame.params as { cwd?: string }).cwd).sort();
    assert.deepEqual(newCwds, [cwdA, cwdB].sort());

    // Each session announces its ACP id once, then completes both turns.
    for (const captured of [writerA, writerB]) {
      assert.equal(captured.frames.filter((frame) => frame.kind === 'session_created').length, 1);
      assert.equal(captured.frames.filter((frame) => frame.kind === 'complete').length, 2);
    }

    // Measured live reconfigure: both settings are session/set_config_option.
    const outcome = await driver.reconfigure(host, 'app-b', { model: 'deepseek-v4-flash', effort: 'low' });
    assert.equal(outcome, 'live');
    frames = await readFrames(created.frameLog);
    const reconfigureCalls = frames.filter((frame) => frame.method === 'session/set_config_option');
    assert.equal(reconfigureCalls.length, 2);
    const modelCall = reconfigureCalls.find(
      (frame) => (frame.params as { configId?: string }).configId === 'model',
    );
    const effortCall = reconfigureCalls.find(
      (frame) => (frame.params as { configId?: string }).configId === 'reasoning_effort',
    );
    assert.ok(modelCall);
    assert.ok(effortCall);
    assert.equal((modelCall.params as { value?: string }).value, '["deepseek-official","deepseek-v4-flash"]');
    assert.equal((effortCall.params as { value?: string }).value, 'low');
    const reconfigured = driver.readSession('app-b');
    const effortOption = reconfigured.configOptions.find((option) => option.id === 'reasoning_effort');
    assert.equal(effortOption?.currentValue, 'low');

    // A second prompt while one is in flight gets the defined busy result and
    // is never forwarded.
    const waiting = driver.run(
      'app-a',
      { command: '[wait-for-cancel] hold this turn', options: { cwd: cwdA } },
      createWriter().writer,
      PROVIDER_RUNTIME_CONTEXT,
    );
    await waitFor(() => driver.readSession('app-a').active, 'the holding prompt to be in flight');
    await waitFor(async () => (
      methodsOf(await readFrames(created.frameLog)).filter((method) => method === 'session/prompt').length === 5
    ), 'the fifth prompt frame');

    await assert.rejects(
      driver.run('app-a', { command: 'second concurrent prompt', options: { cwd: cwdA } }, createWriter().writer, PROVIDER_RUNTIME_CONTEXT),
      (error: unknown) => (error as { code?: string }).code === DSH_ACP_BUSY_CODE,
    );
    assert.equal(
      methodsOf(await readFrames(created.frameLog)).filter((method) => method === 'session/prompt').length,
      5,
      'the busy prompt must not reach the wire',
    );

    const interrupted = await driver.interrupt(host, 'app-a');
    assert.equal(interrupted, true);
    await waiting;

    frames = await readFrames(created.frameLog);
    const cancel = frames.find((frame) => frame.method === 'session/cancel');
    assert.ok(cancel, 'cancel must be sent as a notification');
    assert.equal(Object.prototype.hasOwnProperty.call(cancel, 'id'), false, 'the measured cancel carries no id');
    assert.deepEqual(cancel.params, { sessionId: readingA.providerSessionId });
    assert.equal(methodsOf(frames).filter((method) => method === 'session/prompt').length, 5);

    // The same process accepts the next turn after the cancel.
    await driver.run('app-a', { command: 'turn after cancel', options: { cwd: cwdA } }, createWriter().writer, PROVIDER_RUNTIME_CONTEXT);
    assert.equal(
      methodsOf(await readFrames(created.frameLog)).filter((method) => method === 'session/prompt').length,
      6,
    );

    const pid = host.pid;
    assert.ok(pid !== null);
    await driver.closeHost(host, 'user');
    await waitFor(() => !pidIsAlive(pid), 'the ACP process group to exit');
    assert.deepEqual(await readdir(path.join(created.sandbox.dshHome, '.cloudpit', 'hosts')), []);
  } finally {
    await disposeSandbox(created);
  }
});

test('same-user sessions multiplex on one ACP host and different owners get separate homes and pids', async (t) => {
  const created = await createSandbox();
  t.after(() => disposeSandbox(created));
  const ownerIds = new Map([['owner-a1', 17], ['owner-a2', 17], ['owner-b1', 29]]);
  const sources = new Map<number, ReturnType<typeof createDshSettingsSource>>();
  for (const [userId, model] of [[17, 'tenant-model-a'], [29, 'tenant-model-b']] as const) {
    const source = createDshSettingsSource({ homeDir: created.sandbox.homeDir, userId });
    const reading = source.read();
    await source.write({
      expectedRevision: reading.revision,
      profile: { endpoint: { kind: 'litellm', baseURL: `https://proxy-${userId}.example/v1`, model } },
      apiKey: `sk-owner-${userId}`,
    });
    sources.set(userId, source);
  }
  let hostSerial = 0;
  const manager = createSessionHostManager({
    now: () => Date.now(),
    createHostId: () => `dsh-owner-host-${++hostSerial}`,
    scheduler: { schedule: () => () => undefined },
  });
  const provider = new DshProvider({
    dshHome: created.sandbox.dshHome,
    hostPort: manager,
    permissionDecision: 'allow-once',
    settingsSourceForUser: (userId) => sources.get(userId)!,
    launch: { command: created.sandbox.executable, env: created.sandbox.env },
  });
  const context = {
    ...PROVIDER_RUNTIME_CONTEXT,
    resolveProviderSessionId: () => null,
    resolveSessionOwnerId: (sessionId: string | null | undefined) => sessionId ? ownerIds.get(sessionId) ?? null : null,
  } as ProviderRuntimeContext;
  try {
    const first = await provider.residentHostDriver.startResidentSession('owner-a1', { options: {}, context });
    const second = await provider.residentHostDriver.startResidentSession('owner-a2', { options: {}, context });
    const other = await provider.residentHostDriver.startResidentSession('owner-b1', { options: {}, context });
    assert.equal(second.hostId, first.hostId);
    assert.notEqual(other.hostId, first.hostId);
    assert.notEqual(other.pid, first.pid);
    const hosts = manager.snapshot();
    assert.equal(hosts.find((host) => host.hostId === first.hostId)?.scopeKey, 'dsh-user:17');
    assert.equal(hosts.find((host) => host.hostId === other.hostId)?.scopeKey, 'dsh-user:29');
    assert.equal((await readFile(path.join(created.sandbox.homeDir, '.config', 'cloudpit', 'dsh', 'users', '17', 'profile.json'), 'utf8')).includes('sk-owner-17'), false);
  } finally {
    await manager.shutdown({ timeoutMs: 5_000 });
    await disposeSandbox(created);
  }
});

test('same-cwd resume succeeds, mismatched cwd fails closed without a replacement session', async () => {
  const created = await createSandbox();
  const cwdA = path.join(created.sandbox.dir, 'workspace-a');
  const cwdB = path.join(created.sandbox.dir, 'workspace-b');
  await mkdir(cwdA, { recursive: true });
  await mkdir(cwdB, { recursive: true });

  const provider = createProvider(created);
  const driver = provider.residentHostDriver;
  const host = createHostRecord('dsh-host-resume');
  const sink = createSink();

  try {
    await driver.startHost(host, sink);
    await driver.bind(host, createBinding('app-resume'));
    await driver.run('app-resume', { command: 'first turn', options: { cwd: cwdA } }, createWriter().writer, PROVIDER_RUNTIME_CONTEXT);
    const conversationId = driver.readSession('app-resume').providerSessionId;
    assert.ok(conversationId);

    // Close and re-bind the same ACP conversation: the driver must resume it.
    await driver.unbind(host, 'app-resume', 'user');
    await driver.bind(host, createBinding('app-resume', conversationId));
    await driver.run('app-resume', { command: 'resumed turn', options: { cwd: cwdA } }, createWriter().writer, PROVIDER_RUNTIME_CONTEXT);

    let frames = await readFrames(created.frameLog);
    const resumeCalls = frames.filter((frame) => frame.method === 'session/resume');
    assert.equal(resumeCalls.length, 1);
    assert.equal((resumeCalls[0].params as { cwd?: string }).cwd, cwdA);
    assert.equal(
      methodsOf(frames).filter((method) => method === 'session/new').length,
      1,
      'resume must not open a second conversation',
    );

    // A different cwd on the same conversation fails closed, and still opens
    // no replacement `session/new`.
    await driver.unbind(host, 'app-resume', 'user');
    await driver.bind(host, createBinding('app-resume', conversationId));
    await assert.rejects(
      driver.run('app-resume', { command: 'wrong cwd turn', options: { cwd: cwdB } }, createWriter().writer, PROVIDER_RUNTIME_CONTEXT),
      (error: unknown) => (error as { code?: string }).code === DSH_ACP_CWD_MISMATCH_CODE,
    );

    frames = await readFrames(created.frameLog);
    assert.equal(methodsOf(frames).filter((method) => method === 'session/new').length, 1);
    const failedResume = frames.filter((frame) => frame.method === 'session/resume');
    assert.equal(failedResume.length, 2);
    assert.equal((failedResume[1].params as { cwd?: string }).cwd, cwdB);
    assert.equal(driver.readSession('app-resume').providerSessionId, conversationId);

    await driver.closeHost(host, 'user');
  } finally {
    await disposeSandbox(created);
  }
});

test('unsupported ACP methods are refused before a frame is written; shutdown kills the whole group', async () => {
  const created = await createSandbox({ descendant: true });
  const provider = createProvider(created);
  const driver = provider.residentHostDriver;
  const host = createHostRecord('dsh-host-shutdown');

  try {
    await driver.startHost(host, createSink());
    await waitFor(async () => {
      try {
        const text = await readFile(created.descendantPidFile, 'utf8');
        return text.trim() !== '';
      } catch {
        return false;
      }
    }, 'the fake descendant pid file');
    const descendantPid = Number((await readFile(created.descendantPidFile, 'utf8')).trim());
    assert.ok(Number.isSafeInteger(descendantPid) && descendantPid > 0);
    assert.equal(pidIsAlive(descendantPid), true);

    // `session/load` is not in the measured set: the refusal happens client-side.
    await assert.rejects(
      async () => driver.requestAcp(host.hostId, 'session/load', { sessionId: 'not-a-session' }),
      (error: unknown) => (error as { code?: string }).code === DSH_ACP_METHOD_UNSUPPORTED_CODE,
    );
    assert.equal((DSH_VERIFIED_ACP_METHODS as readonly string[]).includes('session/load'), false);
    assert.equal(
      methodsOf(await readFrames(created.frameLog)).includes('session/load'),
      false,
      'an unsupported method must never be written to the wire',
    );

    const pid = host.pid;
    assert.ok(pid !== null);
    const startedAt = Date.now();
    await driver.closeHost(host, 'user');
    const elapsed = Date.now() - startedAt;
    assert.equal(elapsed < 5_000, true, `group shutdown must stay inside the configured bound (${elapsed}ms)`);

    await waitFor(() => !pidIsAlive(pid), 'the ACP leader to exit');
    await waitFor(() => !pidIsAlive(descendantPid), 'the same-group descendant to exit');
  } finally {
    await disposeSandbox(created);
  }
});
