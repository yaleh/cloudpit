/**
 * codebuddy resident-feature measurement — E1..E7, arm by arm.
 *
 * WHY THIS FILE EXISTS. `PROVIDER_CAPABILITIES.codebuddy.residentFeatures` used
 * to carry six `false` entries whose only justification was "unmeasured". This
 * criterion replaces that with readings taken against the real
 * `codebuddy --acp` 2.190.0 (isolated HOME, a copy of the signed-in credential,
 * the operator's profile never touched) and pins the matrix to those readings.
 *
 * THE LEDGER. {@link RESIDENT_FEATURE_MEASUREMENTS} is the single source of
 * truth: every entry names the experiment that produced it and the reading
 * itself. The shipped row must equal this ledger exactly (arm a), so a flag
 * flipped to `true` without a reading — or a reading that contradicts the row —
 * reds. Arm (e) proves that by importing a copy of the shipping service with one
 * `false` flipped and requiring the SAME assertion to go red.
 *
 * THE VERBS (all measured 2026-12-12 on real codebuddy 2.190.0):
 *
 *   E1 unattendedTurns   - after a completed turn the process emitted ZERO
 *                          frames for a 6 s idle window, and the protocol
 *                          advertises no cron/wakeup trigger. No self-initiated
 *                          turn was observed ⇒ not evaluated ⇒ false.
 *   E2 addressable       - process A creates session S and runs a turn carrying
 *                          a nonce; process B, same HOME, `session/load {S}`
 *                          replays 10 history frames including that nonce, and
 *                          `session/resume` keeps the same conversation. TRUE.
 *   E3 inputWhileBusy    - a second `session/prompt` while one is in flight is
 *                          answered `end_turn` with NO userMessageId and no
 *                          assistant turn; its content only starts running
 *                          after the first turn is idle. The app's driver
 *                          refuses the second send with CODEBUDDY_ACP_BUSY.
 *                          (`session/steer` exists and injects into a running
 *                          turn, but it is a different verb and the app does
 *                          not carry it.) FALSE.
 *   E4 cancelQueuedInput - `session/get_message_queue`, `session/enqueue_message`
 *                          and `session/remove_queue_item` all answer -32601 on
 *                          the `--acp` endpoint: there is no queue to withdraw
 *                          from. FALSE.
 *   E5 backgroundTasks   - no promote-to-background verb: `session/background_task`
 *                          and `session/tasks/background` answer -32601.
 *                          `session/set_multitask` only toggles the multitask
 *                          config (`{ok:true,on:true}`), it promotes no running
 *                          tool. FALSE.
 *   E6 stopTask          - `session/stop_task` and `session/task/cancel` answer
 *                          -32601: no resident task ledger. FALSE.
 *   E7 remoteControl     - `session/remote_control` and `session/attach` answer
 *                          -32601; ACP is a stdio loopback with no remote
 *                          bridge. FALSE.
 *
 * DEFAULT RUN IS HERMETIC. The fake arm drives the product's spawn path and the
 * committed `fake-codebuddy.mjs`; it asserts the same frame shapes. The REAL arm
 * is opt-in and labelled: it is gated on `CODEBUDDY_RESIDENT_FEATURES_REAL=1`
 * and on the external prerequisite (a real `codebuddy` on PATH whose version is
 * the measured one, plus an unexpired credential). Without both it is reported
 * SKIPPED with the exact reason — a fake-only run is not this criterion's
 * evidence.
 *
 * Run the hermetic arms directly:
 *   npx tsx --tsconfig server/tsconfig.json --test \
 *     server/modules/providers/tests/codebuddy-resident-features.test.ts
 *
 * Run the real readings too:
 *   CODEBUDDY_RESIDENT_FEATURES_REAL=1 npx tsx --tsconfig server/tsconfig.json --test \
 *     server/modules/providers/tests/codebuddy-resident-features.test.ts
 */
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import type { IProviderHostDriverSink } from '@/shared/interfaces.js';
import type {
  HostMode,
  ProcessHost,
  ProviderRuntimeContext,
  ProviderRuntimeWriter,
  ResidentFeatures,
  SessionBinding,
} from '@/shared/types.js';

import { createFakeCodebuddySandbox } from './helpers/fake-codebuddy-executable.js';

process.env.JWT_SECRET ??= 'codebuddy-resident-features-test-secret';
delete process.env.VITE_IS_PLATFORM;

const { providerCapabilitiesService } = await import(
  '@/modules/providers/services/provider-capabilities.service.js'
);
const { CodebuddyHostDriver } = await import(
  '@/modules/providers/list/codebuddy/host/codebuddy-host-driver.js'
);
const {
  CodebuddyAcpConnection,
  spawnCodebuddyAcpTransport,
} = await import('@/modules/providers/list/codebuddy/acp/codebuddy-acp-transport.js');
const { CodebuddyProvider } = await import(
  '@/modules/providers/list/codebuddy/codebuddy.provider.js'
);
const {
  CODEBUDDY_AGENT_TEAMS_ENV,
  CLOUDPIT_CODEBUDDY_AGENT_TEAMS_ENV,
  resolveCodebuddyAgentTeamsEnv,
} = await import('@/modules/providers/list/codebuddy/codebuddy-agent-teams.js');

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../../../..');
const SHIPPING_SERVICE_MODULE = path.resolve(HERE, '../services/provider-capabilities.service.ts');
const SERVICE_DIRECTORY = path.dirname(SHIPPING_SERVICE_MODULE);

/** The CLI version every measurement in this file was taken against. */
const MEASURED_CODEBUDDY_VERSION = '2.190.0';

type Frame = Record<string, unknown>;
type WireFrame = Frame & {
  id?: number | string;
  method?: string;
  params?: Frame;
  result?: Frame;
  error?: { code?: number; message?: string };
};
type MatrixRow = {
  lifecycleModes: HostMode[];
  residentFeatures?: ResidentFeatures & { stopTask?: boolean };
};

/**
 * The measurement ledger the shipped row must equal.
 *
 * `reading` is what makes an entry a READING rather than a claim: it names the
 * experiment and the frame/pid that produced the value. The assertion in arm
 * (a) compares only `value`, but a future writer who changes a value without
 * changing this entry — or the service comment that carries the same experiment
 * number — cannot make the two agree by accident.
 */
export const RESIDENT_FEATURE_MEASUREMENTS = {
  interruptKeepsProcess: {
    value: true,
    experiment: 'M2 §2.8',
    reading: 'session/cancel is a notification; stopReason:cancelled, same pid, next turn accepted',
  },
  liveReconfigure: {
    value: ['model', 'permissionMode'] as Array<'model' | 'effort' | 'permissionMode'>,
    experiment: 'M2/M3',
    reading: 'session/set_model and session/set_mode read back live on the same ACP session',
  },
  unattendedTurns: {
    value: false,
    experiment: 'CB-E1',
    reading: 'a 6 s idle window after `end_turn` emitted 0 frames; no cron/wakeup trigger is advertised — not observed ⇒ not evaluated ⇒ false',
  },
  addressable: {
    value: true,
    experiment: 'CB-E2',
    reading: 'a second pid session/load of the same ACP session id replayed the conversation (9–10 session/update frames across runs) carrying the turn-1 nonce; session/resume keeps the same conversation',
  },
  inputWhileBusy: {
    value: false,
    experiment: 'CB-E3',
    reading: 'a second session/prompt in flight answers end_turn with no userMessageId and no assistant turn; the driver refuses the send with CODEBUDDY_ACP_BUSY',
  },
  cancelQueuedInput: {
    value: false,
    experiment: 'CB-E4',
    reading: 'session/get_message_queue, session/enqueue_message and session/remove_queue_item answer -32601 on --acp: no queue exists to withdraw from',
  },
  backgroundTasks: {
    value: false,
    experiment: 'CB-E5',
    reading: 'session/background_task and session/tasks/background answer -32601; session/set_multitask toggles only a config and promotes no running tool',
  },
  authoritativeLeases: {
    value: false,
    experiment: 'not-evaluated',
    reading: 'no CLI liveness/lease event was measured; the value stays the conservative false',
  },
  stopTask: {
    value: false,
    experiment: 'CB-E6',
    reading: 'session/stop_task and session/task/cancel answer -32601: no resident task ledger',
  },
  remoteControl: {
    value: false,
    experiment: 'CB-E7',
    reading: 'session/remote_control and session/attach answer -32601; ACP is a stdio loopback with no remote bridge',
  },
  teamObservation: {
    value: true,
    experiment: 'Agent Teams Phase 1',
    reading: 'teamUpdate roster/memberEvent/member permission meta are consumed; measured from the shipped 2.190.0 AcpTeamBridge and reproduced by the committed fake',
  },
  teamUnattendedWake: {
    value: true,
    experiment: 'Agent Teams Phase 2 (CB-E8, 2.191.3)',
    reading: 'after the lead turn resolved end_turn, a teammate delivery produced a process-started turn: codebuddy.ai/agentPhase left idle (model_requesting/model_streaming/model_done) 6–56 ms after the resolve with no codebuddy.ai/turn fence on the wire; 3/3 runs (2 inherited HOME, 1 isolated HOME) reproduced it and the route opened exactly one unattended run',
  },
} as const;

// ---------------------------
//--------------- THE ONE MATRIX READING ------------
/**
 * Compares the shipped resident matrix with the measurement ledger.
 *
 * Both arms — the shipping row and the falsified copy — call this SAME function,
 * so "the mutant is red" means the reading rejected it rather than a different
 * rig having measured it.
 */
export function assertResidentFeatureMatrix(row: MatrixRow): void {
  const features = row.residentFeatures;
  assert.ok(features, 'a provider declaring resident must say what its resident process can do');

  const expectedKeys = Object.keys(RESIDENT_FEATURE_MEASUREMENTS).sort();
  const actualKeys = Object.keys(features).sort();
  assert.deepEqual(actualKeys, expectedKeys, 'the resident matrix must state exactly the measured fields');

  for (const [field, entry] of Object.entries(RESIDENT_FEATURE_MEASUREMENTS)) {
    assert.deepEqual(
      (features as Record<string, unknown>)[field],
      entry.value,
      `residentFeatures.${field} must equal the ${entry.experiment} reading: ${entry.reading}`,
    );
  }
}

// ---------------------------
//--------------- (a) THE MATRIX ------------
test('(a) codebuddy residentFeatures equals the CB-E1..E7 measurement ledger', () => {
  const row = providerCapabilitiesService.getProviderCapabilities('codebuddy') as MatrixRow;
  console.log(`provider=codebuddy lifecycleModes=${[...row.lifecycleModes].sort().join(',')}`);
  for (const [field, entry] of Object.entries(RESIDENT_FEATURE_MEASUREMENTS)) {
    console.log(`[codebuddy-resident] ${field}=${JSON.stringify(entry.value)} (${entry.experiment}) — ${entry.reading}`);
  }
  assertResidentFeatureMatrix(row);
  assert.equal(RESIDENT_FEATURE_MEASUREMENTS.addressable.value, true, 'CB-E2 is the one measured-positive verb');
});

// ---------------------------
//--------------- (b) ADDRESSABLE IS CARRIED BY THE DRIVER ------------
/** A host record with this one session bound, as the manager would have built it. */
function createHost(appSessionId: string, providerSessionId: string | null): ProcessHost {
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
    hostId: `codebuddy-features-host-${appSessionId}`,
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

function createSink(): IProviderHostDriverSink {
  return {
    leaseAdded(): void {},
    leaseRemoved(): void {},
    activity(): void {},
    identity(): void {},
    exited(): void {},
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

/** One fake-backed driver whose outgoing stdin frames are captured. */
async function createFakeRig(options: {
  appSessionId?: string;
  providerSessionId?: string | null;
} = {}): Promise<{
  driver: InstanceType<typeof CodebuddyHostDriver>;
  host: ProcessHost;
  appSessionId: string;
  sandbox: Awaited<ReturnType<typeof createFakeCodebuddySandbox>>;
  written: string[];
  spawnCount: () => number;
  dispose: () => Promise<void>;
}> {
  const appSessionId = options.appSessionId ?? 'codebuddy-features-session';
  const sandbox = await createFakeCodebuddySandbox({ authenticated: true });
  const written: string[] = [];
  let transports = 0;
  const driver = new CodebuddyHostDriver({
    launch: { command: sandbox.executable, args: ['--acp'], cwd: sandbox.dir, env: sandbox.env },
    interruptGraceMs: 500,
    createConnection: (launch) => new CodebuddyAcpConnection({
      launch,
      createTransport: (transportLaunch) => {
        transports += 1;
        const transport = spawnCodebuddyAcpTransport(transportLaunch);
        return {
          ...transport,
          write(frame: string): void {
            written.push(frame);
            transport.write(frame);
          },
        };
      },
    }),
  });
  const host = createHost(appSessionId, options.providerSessionId ?? null);
  await driver.startHost(host, createSink());
  await driver.bind(host, [...host.bindings.values()][0]);
  return {
    driver,
    host,
    appSessionId,
    sandbox,
    written,
    spawnCount: () => transports,
    dispose: async () => {
      await driver.closeHost(host, 'user').catch(() => undefined);
      await sandbox.dispose();
    },
  };
}

const writtenFrames = (written: string[]): WireFrame[] =>
  written.map((line) => JSON.parse(line) as WireFrame);

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

test('(b) addressable: the driver really sends session/load for the restored id and reads the replay', async () => {
  const restoredId = 'restored-codebuddy-conversation';
  const rig = await createFakeRig({ appSessionId: 'codebuddy-features-load', providerSessionId: restoredId });
  try {
    const writer = createWriter();
    await rig.driver.run(
      rig.appSessionId,
      { command: 'Reply with only the word LIVEREPLY', options: { cwd: rig.sandbox.dir } },
      writer,
      createContext(),
    );

    const frames = writtenFrames(rig.written);
    const loadFrame = frames.find((frame) => frame.method === 'session/load');
    assert.ok(loadFrame, 'the driver must send session/load for a restored conversation');
    assert.equal(
      (loadFrame.params as Frame)?.sessionId,
      restoredId,
      'session/load must name the restored ACP session id (the measured addressable verb)',
    );

    const replay = rig.driver.readReplay(rig.appSessionId);
    assert.ok((replay.totalItems ?? 0) > 0, 'the load must produce an observable replay bracket');
    assert.ok(
      replay.messages.some((message) => message.kind === 'text' && message.role === 'user'),
      'the replayed conversation must reach the history channel',
    );
    assert.equal(rig.spawnCount(), 1, 'one pid served the restore and the turn');

    assert.equal(
      (providerCapabilitiesService.getProviderCapabilities('codebuddy') as MatrixRow)
        .residentFeatures?.addressable,
      true,
      'CB-E2 is why addressable is true',
    );

    console.log(
      `[codebuddy-resident] session/load sessionId=${String((loadFrame.params as Frame)?.sessionId)} `
        + `replayItems=${String(replay.totalItems)} messages=${replay.messages.length} spawns=${rig.spawnCount()}`,
    );
  } finally {
    await rig.dispose();
  }
});

// ---------------------------
//--------------- (c) INPUT WHILE BUSY IS REFUSED, NOT QUEUED ------------
test('(c) inputWhileBusy: a second prompt while one is in flight never reaches the agent', async () => {
  const rig = await createFakeRig({ appSessionId: 'codebuddy-features-busy' });
  try {
    const context = createContext();
    await rig.driver.run(
      rig.appSessionId,
      { command: 'Say exactly: CB_FIRST', options: { cwd: rig.sandbox.dir } },
      createWriter(),
      context,
    );

    const firstWriter = createWriter();
    const firstRun = rig.driver.run(
      rig.appSessionId,
      { command: 'FAKE_CODEBUDDY_SLOW first turn', options: { cwd: rig.sandbox.dir } },
      firstWriter,
      context,
    );
    const deadline = Date.now() + 10_000;
    while (!writtenFrames(rig.written).some(
      (frame) => frame.method === 'session/prompt'
        && JSON.stringify(frame.params).includes('FAKE_CODEBUDDY_SLOW'),
    )) {
      if (Date.now() >= deadline) throw new Error('the first prompt never reached the fake');
      await wait(20);
    }

    await assert.rejects(
      () => rig.driver.run(
        rig.appSessionId,
        { command: 'Say exactly: CB_SECOND', options: { cwd: rig.sandbox.dir } },
        createWriter(),
        context,
      ),
      (error: unknown) => (error as { code?: string }).code === 'CODEBUDDY_ACP_BUSY',
      'the second prompt must be refused with the explicit busy code',
    );
    assert.equal(
      writtenFrames(rig.written).filter(
        (frame) => frame.method === 'session/prompt' && JSON.stringify(frame.params).includes('CB_SECOND'),
      ).length,
      0,
      'the refused prompt must never be written to the agent',
    );

    await rig.driver.interrupt(rig.host, rig.appSessionId);
    await firstRun;
    assert.equal(
      (providerCapabilitiesService.getProviderCapabilities('codebuddy') as MatrixRow)
        .residentFeatures?.inputWhileBusy,
      false,
      'CB-E3 is why inputWhileBusy stays false',
    );

    console.log(
      `[codebuddy-resident] busy=CODEBUDDY_ACP_BUSY promptsSeen=`
        + `${writtenFrames(rig.written).filter((frame) => frame.method === 'session/prompt').length} `
        + `firstFrames=${firstWriter.frames.length}`,
    );
  } finally {
    await rig.dispose();
  }
});

// ---------------------------
//--------------- (d) THE UNCARRIED VERBS ANSWER METHOD-NOT-FOUND ------------
/**
 * Drives the raw ACP connection the driver owns and records each verb's answer.
 *
 * These are the verbs the matrix keeps `false`. The fake deliberately models
 * the measured 2.190.0 answer for an unregistered method (-32601), so the shape
 * the driver would face is the same one the real CLI gave in CB-E4..E7; the
 * REAL arm below records the live frames.
 */
test('(d) cancelQueuedInput/backgroundTasks/stopTask/remoteControl are not carried', async () => {
  const rig = await createFakeRig({ appSessionId: 'codebuddy-features-verbs' });
  // The raw client keeps the JSON-RPC error code; the product connection wraps
  // a reply error in CODEBUDDY_ACP_RPC_ERROR, which would hide the -32601 this
  // arm is about.
  const probe = new RealAcpClient({
    home: rig.sandbox.homeDir,
    cwd: rig.sandbox.dir,
    binary: rig.sandbox.executable,
  });
  try {
    await probe.request('initialize', { protocolVersion: 1, clientCapabilities: {} });
    const created = await probe.request('session/new', {
      cwd: rig.sandbox.dir,
      mcpServers: [],
    }) as Frame;
    const sessionId = String(created.sessionId ?? '');

    const probes: Array<[string, string]> = [
      ['cancelQueuedInput', 'session/enqueue_message'],
      ['cancelQueuedInput', 'session/get_message_queue'],
      ['cancelQueuedInput', 'session/remove_queue_item'],
      ['backgroundTasks', 'session/background_task'],
      ['backgroundTasks', 'session/tasks/background'],
      ['stopTask', 'session/stop_task'],
      ['stopTask', 'session/task/cancel'],
      ['remoteControl', 'session/remote_control'],
      ['remoteControl', 'session/attach'],
    ];
    const readings: Array<{ field: string; method: string; code: number | null }> = [];
    for (const [field, method] of probes) {
      let code: number | null = null;
      try {
        await probe.request(method, { sessionId, itemId: 'probe', taskId: 'probe' });
      } catch (error) {
        code = (error as { rpc?: { code?: number } }).rpc?.code ?? null;
      }
      readings.push({ field, method, code });
      assert.equal(code, -32601, `${method} must answer method-not-found on the measured CLI`);
    }

    const features = (providerCapabilitiesService.getProviderCapabilities('codebuddy') as MatrixRow)
      .residentFeatures as ResidentFeatures & { stopTask?: boolean };
    for (const field of ['cancelQueuedInput', 'backgroundTasks', 'stopTask', 'remoteControl'] as const) {
      assert.equal(features[field], false, `${field} must stay false: ${RESIDENT_FEATURE_MEASUREMENTS[field].reading}`);
    }

    console.log(
      `[codebuddy-resident] uncarried=${readings.map((entry) => `${entry.method}:${entry.code}`).join(' ')}`,
    );
  } finally {
    await probe.close();
    await rig.dispose();
  }
});

// ---------------------------
//--------------- (e) A FALSE FLIPPED TO TRUE MUST GO RED ------------
/**
 * Imports a copy of the shipping service with one `false` flipped to `true`.
 *
 * Each mutant gets its own file name because ESM caches a module by URL. The
 * copies carry the `__criterion-falsify-` prefix `server/tsconfig.json`
 * excludes, and they are removed in `finally`. The anchor must hit exactly once:
 * a zero-hit mutation would replace nothing and test nothing.
 */
async function readFalsifiedCodebuddyRow(slug: string, anchor: string): Promise<MatrixRow> {
  const source = fs.readFileSync(SHIPPING_SERVICE_MODULE, 'utf8');
  const hits = source.split(anchor).length - 1;
  assert.equal(hits, 1, `the falsifying mutation must hit exactly one line (hit ${hits}): ${anchor}`);

  const copyPath = path.join(
    SERVICE_DIRECTORY,
    `__criterion-falsify-codebuddy-resident-${slug}-${process.pid}.ts`,
  );
  fs.writeFileSync(copyPath, source.replace(anchor, anchor.replace(': false', ': true')), 'utf8');

  try {
    const mutated = (await import(pathToFileURL(copyPath).href)) as {
      providerCapabilitiesService: { getProviderCapabilities(provider: 'codebuddy'): MatrixRow };
    };
    return mutated.providerCapabilitiesService.getProviderCapabilities('codebuddy');
  } finally {
    fs.rmSync(copyPath, { force: true });
    assert.equal(fs.existsSync(copyPath), false, 'the falsifying copy must be gone after the arm');
  }
}

test('(e) claiming an unmeasured capability turns the matrix reading red', async () => {
  const shipping = providerCapabilitiesService.getProviderCapabilities('codebuddy') as MatrixRow;
  assert.doesNotThrow(() => assertResidentFeatureMatrix(shipping), 'the shipping row must clear the reading');

  const falsified = await readFalsifiedCodebuddyRow(
    'cancel-queued',
    'cancelQueuedInput: false, // CB-E4:',
  );
  assert.equal(
    falsified.residentFeatures?.cancelQueuedInput,
    true,
    'the mutation must really change the copied row',
  );

  let red = false;
  try {
    assertResidentFeatureMatrix(falsified);
  } catch {
    red = true;
  }
  assert.equal(red, true, 'the reading must reject a row that claims unmeasured cancelQueuedInput');

  console.log(
    `shippingCancelQueued=${String(shipping.residentFeatures?.cancelQueuedInput)} `
      + `falsifiedCancelQueued=${String(falsified.residentFeatures?.cancelQueuedInput)} redOnCraft=${red}`,
  );
});

// ===========================================================================
// REAL READINGS (opt-in, labelled)
// ===========================================================================
const REAL_OPT_IN = process.env.CODEBUDDY_RESIDENT_FEATURES_REAL === '1';
const AUTH_PRODUCT_FILE = 'Tencent-Cloud.coding-copilot.info';
const AUTH_DIRECTORY = ['.local', 'share', 'CodeBuddyExtension', 'Data', 'Public', 'auth'] as const;

function resolveExecutable(name: string): string | null {
  const found = spawnSync('which', [name], { encoding: 'utf8' });
  const candidate = found.status === 0 ? found.stdout.trim() : '';
  return candidate && fs.existsSync(candidate) ? candidate : null;
}

function readRealCredential(): { path: string; expiresAt: number } | null {
  const primary = path.join(os.homedir(), ...AUTH_DIRECTORY, AUTH_PRODUCT_FILE);
  if (!fs.existsSync(primary)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(primary, 'utf8')) as Frame;
    const auth = parsed.auth as Frame | undefined;
    const accessToken = typeof auth?.accessToken === 'string' ? auth.accessToken : '';
    const raw = auth?.expiresAt;
    const expiresAt = typeof raw === 'number' ? raw : Date.parse(String(raw ?? ''));
    if (!accessToken || !Number.isFinite(expiresAt)) return null;
    return { path: primary, expiresAt };
  } catch {
    return null;
  }
}

/** The external prerequisite, read synchronously so the skip reason and the run agree. */
function readExternalPrerequisite(): { ok: boolean; reason: string; binary: string | null } {
  const binary = resolveExecutable('codebuddy');
  if (!binary) return { ok: false, reason: 'no real `codebuddy` executable on PATH', binary: null };
  const version = spawnSync(binary, ['--version'], { encoding: 'utf8', timeout: 15_000 });
  const versionText = `${version.stdout ?? ''}${version.stderr ?? ''}`.trim();
  if (version.status !== 0) return { ok: false, reason: `\`codebuddy --version\` exited ${version.status}`, binary };
  if (versionText !== MEASURED_CODEBUDDY_VERSION) {
    return {
      ok: false,
      reason: `measured CLI is ${MEASURED_CODEBUDDY_VERSION}, found ${versionText}; re-measure before trusting the ledger`,
      binary,
    };
  }
  const credential = readRealCredential();
  if (!credential) return { ok: false, reason: 'no readable CodeBuddy credential file', binary };
  if (credential.expiresAt <= Date.now()) {
    return { ok: false, reason: 'the CodeBuddy credential has expired; sign in again', binary };
  }
  return { ok: true, reason: `codebuddy ${versionText}; credential unexpired`, binary };
}

const EXTERNAL = readExternalPrerequisite();
const REAL_SKIP: false | string = !REAL_OPT_IN
  ? 'opt-in: set CODEBUDDY_RESIDENT_FEATURES_REAL=1 to run the real readings'
  : (EXTERNAL.ok ? false : `not-evaluated (待外部): ${EXTERNAL.reason}`);

/** A tiny newline-delimited JSON-RPC client for one real `codebuddy --acp`. */
class RealAcpClient {
  readonly frames: WireFrame[] = [];
  readonly pid: number;
  private readonly child: ReturnType<typeof spawn>;
  private readonly pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  private buffer = '';
  private nextId = 1;
  private exited = false;

  constructor(launch: { home: string; cwd: string; binary: string }) {
    const binaryDirectory = path.dirname(launch.binary);
    this.child = spawn(launch.binary, ['--acp'], {
      cwd: launch.cwd,
      env: {
        HOME: launch.home,
        PATH: [binaryDirectory, path.dirname(process.execPath), '/usr/local/bin', '/usr/bin', '/bin'].join(path.delimiter),
        LANG: 'C.UTF-8',
        LC_ALL: 'C.UTF-8',
        TERM: 'dumb',
      },
      stdio: ['pipe', 'pipe', 'pipe'],
      detached: true,
    });
    this.pid = this.child.pid as number;
    this.child.stdout?.setEncoding('utf8');
    this.child.stdout?.on('data', (chunk: string) => this.onData(chunk));
    this.child.stderr?.setEncoding('utf8');
    this.child.stderr?.on('data', () => {});
    this.child.on('exit', () => {
      this.exited = true;
      for (const [, entry] of this.pending) entry.reject(new Error('codebuddy --acp exited'));
      this.pending.clear();
    });
  }

  private onData(chunk: string): void {
    this.buffer += chunk;
    let index: number;
    while ((index = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, index);
      this.buffer = this.buffer.slice(index + 1);
      if (!line.trim()) continue;
      const frame = JSON.parse(line) as WireFrame;
      this.frames.push(frame);
      if (frame.id !== undefined && !frame.method && this.pending.has(Number(frame.id))) {
        const entry = this.pending.get(Number(frame.id)) as { resolve: (v: unknown) => void; reject: (e: Error) => void };
        this.pending.delete(Number(frame.id));
        if (frame.error) entry.reject(Object.assign(new Error(frame.error.message ?? 'rpc error'), { rpc: frame.error }));
        else entry.resolve(frame.result);
      } else if (frame.method && frame.id !== undefined) {
        this.write({
          jsonrpc: '2.0',
          id: frame.id,
          ...(frame.method === 'session/request_permission'
            ? { result: { outcome: { outcome: 'selected', optionId: 'allow_always' } } }
            : { error: { code: -32601, message: 'Method not found' } }),
        });
      }
    }
  }

  private write(frame: Frame): void {
    this.child.stdin?.write(`${JSON.stringify(frame)}\n`);
  }

  request(method: string, params: Frame, timeoutMs = 180_000): Promise<unknown> {
    const id = this.nextId++;
    this.write({ jsonrpc: '2.0', id, method, params });
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`timeout waiting for ${method}`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (value) => { clearTimeout(timer); resolve(value); },
        reject: (error) => { clearTimeout(timer); reject(error); },
      });
    });
  }

  async close(): Promise<void> {
    if (this.exited) return;
    try { process.kill(-this.pid, 'SIGTERM'); } catch { /* already gone */ }
    await wait(400);
    if (!this.exited) {
      try { process.kill(-this.pid, 'SIGKILL'); } catch { /* already gone */ }
    }
  }

  /** Frames with a `method` received after `fromIndex` (notifications included). */
  methodFramesSince(fromIndex: number, method?: string): WireFrame[] {
    return this.frames.slice(fromIndex).filter((frame) => frame.method && (method === undefined || frame.method === method));
  }
}

/** Copies the operator credential into an isolated HOME; never writes the real one. */
function seedIsolatedCredential(credentialSource: string, home: string): void {
  const directory = path.join(home, ...AUTH_DIRECTORY);
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const target = path.join(directory, AUTH_PRODUCT_FILE);
  fs.copyFileSync(credentialSource, target);
  fs.chmodSync(target, 0o600);
}

test(
  '(f) real codebuddy 2.190.0: E1..E7 readings',
  { skip: REAL_SKIP, timeout: 15 * 60_000 },
  async () => {
    const binary = EXTERNAL.binary as string;
    const credential = readRealCredential();
    assert.ok(credential, 'the external prerequisite already required a credential');
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'codebuddy-resident-features-'));
    const home = path.join(root, 'home');
    const cwd = path.join(root, 'work');
    fs.mkdirSync(home, { recursive: true, mode: 0o700 });
    fs.mkdirSync(cwd, { recursive: true });
    seedIsolatedCredential(credential.path, home);

    const a = new RealAcpClient({ home, cwd, binary });
    let b: RealAcpClient | null = null;
    try {
      const init = await a.request('initialize', { protocolVersion: 1, clientCapabilities: {} }) as Frame;
      const capabilities = (init.agentCapabilities ?? {}) as Frame;
      console.log(`[real codebuddy] pid=${a.pid} initialize.loadSession=${String(capabilities.loadSession)}`);

      const created = await a.request('session/new', { cwd, mcpServers: [] }) as Frame;
      const sessionId = String(created.sessionId ?? '');
      assert.match(sessionId, /^[0-9a-f-]{36}$/, 'session/new must name the ACP conversation');
      await a.request('session/set_mode', { sessionId, modeId: 'fullAccess' });
      console.log(`[real codebuddy] session/new pid=${a.pid} sessionId=${sessionId}`);

      // ---- E2 addressable: turn 1 carries a nonce; a second pid loads it ----
      const turnOneToken = 'CB_E2_TURN1_TOKEN';
      const turnOne = await a.request('session/prompt', {
        sessionId,
        prompt: [{ type: 'text', text: `Reply with exactly this token and nothing else: ${turnOneToken}` }],
      }) as Frame;
      assert.equal(turnOne.stopReason, 'end_turn', 'turn 1 must complete normally');
      console.log(`[real codebuddy] E2 turn1 pid=${a.pid} stopReason=${String(turnOne.stopReason)}`);

      // ---- E1 unattendedTurns: no client action, no self-initiated frame ----
      const idleStart = a.frames.length;
      await wait(6_000);
      const autonomous = a.methodFramesSince(idleStart);
      console.log(
        `[real codebuddy] E1 idle=6s pid=${a.pid} framesWithMethod=${autonomous.length} `
          + `sessionUpdate=${a.methodFramesSince(idleStart, 'session/update').length}`,
      );
      assert.equal(autonomous.length, 0, 'E1: no unattended turn may start without a client action');

      // ---- E2: a NEW process loads the same conversation ----
      b = new RealAcpClient({ home, cwd, binary });
      await b.request('initialize', { protocolVersion: 1, clientCapabilities: {} });
      const loaded = await b.request('session/load', { sessionId, cwd, mcpServers: [] }, 120_000) as Frame;
      await wait(1_500);
      const replay = b.methodFramesSince(0, 'session/update');
      const replayJson = JSON.stringify(replay);
      const replayNamesSession = replay.some((frame) => JSON.stringify(frame.params ?? {}).includes(sessionId));
      const replayCarriesTurn1 = replayJson.includes(turnOneToken);
      console.log(
        `[real codebuddy] E2 load pid=${b.pid} requested=${sessionId} `
          + `loadKeys=${Object.keys(loaded).sort().join(',')} replayFrames=${replay.length} `
          + `namesSameId=${replayNamesSession} carriesTurn1Token=${replayCarriesTurn1}`,
      );
      assert.ok(replay.length > 0, 'E2: session/load must replay the conversation');
      assert.equal(replayNamesSession, true, 'E2: the replay must belong to the requested ACP session id');
      assert.equal(replayCarriesTurn1, true, 'E2: the replay must carry turn 1, proving the id addresses it');

      const resumed = await b.request('session/resume', { sessionId, cwd, mcpServers: [] }, 60_000) as Frame;
      assert.ok(Array.isArray(resumed.models) || isObject(resumed.models), 'E2: session/resume must answer the session view');
      console.log(`[real codebuddy] E2 resume pid=${b.pid} keys=${Object.keys(resumed).sort().join(',')}`);

      // ---- E3 inputWhileBusy: the second prompt has no assistant turn in flight ----
      const slow = b.request('session/prompt', {
        sessionId,
        prompt: [{ type: 'text', text: 'Run the shell command `sleep 10` with your bash tool, then reply CB_E3_SLOW_DONE.' }],
      }, 240_000);
      await waitForFrame(b, (frame) => {
        const update = ((frame.params ?? {}) as Frame).update as Frame | undefined;
        const meta = (update?._meta ?? {}) as Frame;
        const phase = (meta['codebuddy.ai/agentPhase'] ?? {}) as Frame;
        return phase.phase === 'tool_executing';
      }, 'the slow turn to start its tool', 60_000);
      const secondToken = 'CB_E3_SECOND';
      // Snapshot before the concurrent prompt so the window judged below is
      // exactly "while the first turn was still in flight".
      const busyMark = b.frames.length;
      const second = await b.request('session/prompt', {
        sessionId,
        prompt: [{ type: 'text', text: `Reply with exactly ${secondToken}` }],
      }, 60_000) as Frame;
      const busyWindow = JSON.stringify(
        b.frames.slice(busyMark).filter((frame) => frame.method === 'session/update'),
      );
      assert.equal(second.userMessageId, undefined, 'E3: the concurrent prompt is acknowledged without becoming a user turn');
      assert.equal(
        busyWindow.includes(secondToken),
        false,
        'E3: no assistant turn was produced for the concurrent prompt while the first one was in flight',
      );

      const steered = await b.request('session/steer', {
        sessionId,
        contentBlocks: [{ type: 'text', text: 'CB_E3_STEER' }],
      }, 30_000) as Frame;
      const slowResult = await slow as Frame;
      console.log(
        `[real codebuddy] E3 slowStop=${String(slowResult.stopReason)} secondStop=${String(second.stopReason)} `
          + `secondUserMessageId=${String(second.userMessageId ?? 'absent')} steered=${String(steered.steered)} `
          + `busyWindowMentionsSecondToken=${busyWindow.includes(secondToken)}`,
      );

      // ---- E4..E7: the uncarried verbs answer method-not-found ----
      const probes: Array<[string, string]> = [
        ['E4', 'session/get_message_queue'],
        ['E4', 'session/enqueue_message'],
        ['E4', 'session/remove_queue_item'],
        ['E5', 'session/background_task'],
        ['E5', 'session/tasks/background'],
        ['E6', 'session/stop_task'],
        ['E6', 'session/task/cancel'],
        ['E7', 'session/remote_control'],
        ['E7', 'session/attach'],
      ];
      const codes: string[] = [];
      for (const [experiment, method] of probes) {
        let code: number | null = null;
        try {
          await b.request(method, { sessionId, itemId: 'probe', taskId: 'probe' }, 20_000);
        } catch (error) {
          code = (error as { rpc?: { code?: number } }).rpc?.code ?? null;
        }
        codes.push(`${experiment}:${method}:${String(code)}`);
        assert.equal(code, -32601, `${method} must answer -32601 on the measured CLI`);
      }
      // The one real method that exists and is NOT a task verb: multitask is a
      // config toggle, so it cannot make `backgroundTasks` true.
      const multitask = await b.request('session/set_multitask', { sessionId, multitask: true }) as Frame;
      console.log(`[real codebuddy] E5 set_multitask ok=${String(multitask.ok)} on=${String(multitask.on)}`);
      assert.equal(multitask.ok, true, 'E5: set_multitask is a config toggle, not a background-task promote verb');

      console.log(`[real codebuddy] E4-E7 ${codes.join(' ')}`);
      for (const [field, entry] of Object.entries(RESIDENT_FEATURE_MEASUREMENTS)) {
        console.log(`[real codebuddy] ledger ${field}=${JSON.stringify(entry.value)} (${entry.experiment})`);
      }
    } finally {
      await a.close();
      if (b) await b.close();
      fs.rmSync(root, { recursive: true, force: true });
    }
  },
);

function isObject(value: unknown): boolean {
  return typeof value === 'object' && value !== null;
}

async function waitForFrame(
  client: RealAcpClient,
  predicate: (frame: WireFrame) => boolean,
  label: string,
  timeoutMs: number,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!client.frames.some(predicate)) {
    if (Date.now() >= deadline) throw new Error(`timed out waiting for ${label}`);
    await wait(50);
  }
}

// ---------------------------------------------------------------------------
// THE AGENT TEAMS GATE (task codebuddy-agent-teams-default-off)
//
// codebuddy 2.190.0 turns Agent Teams ON unless the launch env carries
// `CODEBUDDY_CODE_EXPERIMENTAL_AGENT_TEAMS=0` (only the literal `'0'` disables
// it; unset and `'false'` leave it on). Cloudpit cannot consume the team frames
// yet, so the provider pins the gate closed and opens it only through its own
// opt-in, `CLOUDPIT_CODEBUDDY_AGENT_TEAMS=1`.
//
// These arms read the launch env the DRIVER actually receives (the object
// handed to `createConnection`) — not the helper's constant — on both a cold
// `startResidentSession` and a restore-style direct `startHost`.
// ---------------------------------------------------------------------------

type RecordedLaunch = { env?: NodeJS.ProcessEnv };

function createStubAcpConnection(): InstanceType<typeof CodebuddyAcpConnection> {
  return {
    pid: 4242,
    initialize: async (): Promise<void> => {},
    onExit(): void {},
    onNotification(): void {},
    onServerRequest(): boolean {
      return false;
    },
    close: async (): Promise<void> => {},
  } as unknown as InstanceType<typeof CodebuddyAcpConnection>;
}

/**
 * A provider wired with a stub connection that records every launch it is
 * handed, plus two start paths: the cold `startResidentSession` (pending launch
 * copied from `driverLaunch`) and a direct `startHost` (the restore/on-demand
 * path, which reads `driverLaunch` with no pending entry).
 */
async function createAgentTeamsGateRig(): Promise<{
  provider: InstanceType<typeof CodebuddyProvider>;
  launches: RecordedLaunch[];
  startCold: (appSessionId: string) => Promise<ProcessHost>;
  startDirect: (appSessionId: string) => Promise<ProcessHost>;
}> {
  const launches: RecordedLaunch[] = [];
  let provider: InstanceType<typeof CodebuddyProvider>;
  const hostPort = {
    snapshot: (): ProcessHost[] => [],
    openHost: async (spec: { appSessionId: string }): Promise<ProcessHost> => {
      const host = createHost(spec.appSessionId, null);
      await provider.residentHostDriver.startHost(host, createSink());
      await provider.residentHostDriver.bind(host, [...host.bindings.values()][0]);
      return host;
    },
  };
  provider = new CodebuddyProvider({
    hostDriver: {
      host: hostPort,
      createConnection: (launch) => {
        launches.push(launch as RecordedLaunch);
        return createStubAcpConnection();
      },
    },
  });
  return {
    provider,
    launches,
    startCold: async (appSessionId: string): Promise<ProcessHost> => {
      await provider.residentHostDriver.startResidentSession(appSessionId, {
        options: { cwd: process.cwd() },
        context: createContext(),
      });
      const live = provider.residentHostDriver.readSession(appSessionId);
      return { hostId: live.hostId } as ProcessHost;
    },
    startDirect: async (appSessionId: string): Promise<ProcessHost> => {
      const host = createHost(appSessionId, null);
      await provider.residentHostDriver.startHost(host, createSink());
      return host;
    },
  };
}

test('(g) agent teams gate: the default launch env pins =0 on every start path and keeps PATH/HOME', async () => {
  const previousOptIn = process.env[CLOUDPIT_CODEBUDDY_AGENT_TEAMS_ENV];
  const previousAmbient = process.env[CODEBUDDY_AGENT_TEAMS_ENV];
  // No Cloudpit opt-in, plus an ambient codebuddy value that MUST NOT leak.
  delete process.env[CLOUDPIT_CODEBUDDY_AGENT_TEAMS_ENV];
  process.env[CODEBUDDY_AGENT_TEAMS_ENV] = '1';
  try {
    const rig = await createAgentTeamsGateRig();
    let coldHost: ProcessHost | null = null;
    let directHost: ProcessHost | null = null;
    try {
      coldHost = await rig.startCold('agent-teams-default-cold');
      directHost = await rig.startDirect('agent-teams-default-restore');
      assert.equal(rig.launches.length, 2, 'one recorded launch per started host');
      const [cold, direct] = rig.launches;
      assert.equal(cold.env?.[CODEBUDDY_AGENT_TEAMS_ENV], '0', 'cold start pins Agent Teams off');
      assert.equal(direct.env?.[CODEBUDDY_AGENT_TEAMS_ENV], '0', 'restore/on-demand start pins Agent Teams off');
      assert.deepEqual(cold.env, direct.env, 'cold start and restore share one resolved launch env');
      assert.equal(cold.env?.PATH, process.env.PATH, 'PATH survives the gate');
      assert.equal(cold.env?.HOME, process.env.HOME, 'HOME survives the gate');
      assert.notEqual(cold.env, process.env, 'the child env is a fresh object, not process.env');
      assert.equal(
        process.env[CODEBUDDY_AGENT_TEAMS_ENV],
        '1',
        'resolving a launch env does not mutate the server env',
      );
    } finally {
      if (coldHost) await rig.provider.residentHostDriver.closeHost(coldHost, 'user');
      if (directHost) await rig.provider.residentHostDriver.closeHost(directHost, 'user');
    }
  } finally {
    if (previousOptIn === undefined) delete process.env[CLOUDPIT_CODEBUDDY_AGENT_TEAMS_ENV];
    else process.env[CLOUDPIT_CODEBUDDY_AGENT_TEAMS_ENV] = previousOptIn;
    if (previousAmbient === undefined) delete process.env[CODEBUDDY_AGENT_TEAMS_ENV];
    else process.env[CODEBUDDY_AGENT_TEAMS_ENV] = previousAmbient;
  }
});

test('(h) agent teams gate: CLOUDPIT_CODEBUDDY_AGENT_TEAMS=1 opens =1 for the isolated experiment', async () => {
  const previousOptIn = process.env[CLOUDPIT_CODEBUDDY_AGENT_TEAMS_ENV];
  process.env[CLOUDPIT_CODEBUDDY_AGENT_TEAMS_ENV] = '1';
  try {
    const rig = await createAgentTeamsGateRig();
    let host: ProcessHost | null = null;
    try {
      host = await rig.startCold('agent-teams-optin');
      assert.equal(rig.launches.length, 1);
      const env = rig.launches[0].env;
      assert.equal(env?.[CODEBUDDY_AGENT_TEAMS_ENV], '1', 'the opt-in reaches the real launch env');
      assert.equal(env?.PATH, process.env.PATH, 'PATH survives the opt-in arm');
      assert.equal(env?.HOME, process.env.HOME, 'HOME survives the opt-in arm');
    } finally {
      if (host) await rig.provider.residentHostDriver.closeHost(host, 'user');
    }
  } finally {
    if (previousOptIn === undefined) delete process.env[CLOUDPIT_CODEBUDDY_AGENT_TEAMS_ENV];
    else process.env[CLOUDPIT_CODEBUDDY_AGENT_TEAMS_ENV] = previousOptIn;
  }
});

test('(i) agent teams gate helper: only the literal Cloudpit opt-in 1 opens it, and the input env is untouched', () => {
  const base: NodeJS.ProcessEnv = {
    PATH: '/usr/local/bin:/usr/bin',
    HOME: '/home/isolated',
    [CODEBUDDY_AGENT_TEAMS_ENV]: '1',
  };
  const closed = resolveCodebuddyAgentTeamsEnv(base);
  assert.equal(closed[CODEBUDDY_AGENT_TEAMS_ENV], '0', 'no opt-in closes the gate even with ambient =1');
  assert.equal(base[CODEBUDDY_AGENT_TEAMS_ENV], '1', 'the input env keeps its ambient value (pure)');
  assert.notEqual(closed, base, 'the resolved env is a fresh object');

  for (const value of ['0', 'false', 'true', 'yes', ' 1 1 ']) {
    const resolved = resolveCodebuddyAgentTeamsEnv({
      ...base,
      [CLOUDPIT_CODEBUDDY_AGENT_TEAMS_ENV]: value,
    });
    assert.equal(resolved[CODEBUDDY_AGENT_TEAMS_ENV], '0', `opt-in ${JSON.stringify(value)} stays closed`);
  }
  const opened = resolveCodebuddyAgentTeamsEnv({
    ...base,
    [CLOUDPIT_CODEBUDDY_AGENT_TEAMS_ENV]: '1',
  });
  assert.equal(opened[CODEBUDDY_AGENT_TEAMS_ENV], '1', 'the literal 1 opens the gate');
  assert.equal(opened.PATH, base.PATH, 'PATH is carried through');
  assert.equal(opened.HOME, base.HOME, 'HOME is carried through');
});
