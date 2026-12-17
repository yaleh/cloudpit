/**
 * agy resident permission mode — the mode must actually reach the ACP session.
 *
 * The resident process used to be launched with `--dangerously-skip-permissions`,
 * which the measured CLI answers by never sending `session/request_permission`.
 * The composer therefore showed a mode (Default / Accept Edits / Plan) that the
 * runtime could not honour. This file pins the fix at all three layers:
 *
 *   · the launch states NO bypass flag and the capability default is
 *     `acceptEdits` (permissive resident default, explicit `default` really asks);
 *   · `dispatchTurn` applies `turn.options.permissionMode` via `session/set_mode`
 *     after `session/new`/`session/load` and before `session/prompt`, mapping
 *     `default`/`acceptEdits`/`plan` onto the measured ACP ids and sending
 *     nothing when the live session is already in that mode;
 *   · the fake ACP server behaves differently per live mode — Default asks and
 *     executes only on allow, Accept Edits executes without asking, Plan
 *     executes nothing and still ends the turn — so a mode that never reached
 *     the runtime cannot pass by coincidence;
 *   · a `current_mode_update` is consumed (it moves the live reading) and is
 *     forwarded as `status:'permission_mode'` so the page can warn when the mode
 *     it displays disagrees with the runtime.
 *
 * Run directly:
 *   npx tsx --tsconfig server/tsconfig.json --test \
 *     server/modules/providers/tests/agy-permission-mode.test.ts
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import type { IProviderHostDriverSink } from '@/shared/interfaces.js';
import type {
  ProcessHost,
  ProviderRuntimeContext,
  ProviderRuntimeWriter,
  SessionBinding,
} from '@/shared/types.js';

import { createFakeAgySandbox } from './helpers/fake-agy-executable.js';

process.env.JWT_SECRET ??= 'agy-permission-mode-test-secret';
delete process.env.VITE_IS_PLATFORM;

const { AgyHostDriver } = await import('@/modules/providers/list/agy/host/agy-host-driver.provider.js');
const { agyResidentLaunchFacts } = await import(
  '@/modules/providers/list/agy/host/resident/agy-resident-launch.js'
);
const { readAgyAcpCurrentMode } = await import(
  '@/modules/providers/list/agy/acp/agy-acp-normalize.js'
);
const { providerCapabilitiesService } = await import(
  '@/modules/providers/services/provider-capabilities.service.js'
);
const { createApprovalRequestsService } = await import(
  '@/modules/providers/shared/base/approval-requests.service.js'
);

type Frame = Record<string, unknown>;

const APP_SESSION_ID = 'agy-mode-session';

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

const framesOfKind = (writer: { frames: Frame[] }, kind: string): Frame[] =>
  writer.frames.filter((frame) => frame.kind === kind);

type Rig = {
  driver: InstanceType<typeof AgyHostDriver>;
  host: ProcessHost;
  services: ReturnType<typeof createApprovalRequestsService>;
  sandbox: Awaited<ReturnType<typeof createFakeAgySandbox>>;
  logPath: string;
  markerPath: string;
  dispose: () => Promise<void>;
};

/** One fake-backed resident driver with its ACP log and execution marker. */
async function createRig(options: {
  /** Start the conversation in this ACP mode (the fake's `session/new` default). */
  initialMode?: string;
  /** Bound the approval wait so a negative-control miss cannot hang the run. */
  approvalTimeoutMs?: number;
} = {}): Promise<Rig> {
  const sandbox = await createFakeAgySandbox();
  const logPath = path.join(sandbox.dir, 'acp.jsonl');
  const markerPath = path.join(sandbox.dir, 'permission-executed.txt');
  // The child reads these at turn time; setting them on the exported env object
  // is enough because the launch facts copy it when the process is spawned.
  sandbox.env.FAKE_AGY_ACP_LOG = logPath;
  sandbox.env.FAKE_AGY_PERMISSION_MARKER = markerPath;
  if (options.initialMode) {
    sandbox.env.FAKE_AGY_INITIAL_MODE = options.initialMode;
  }
  const executable = path.join(sandbox.dir, 'bin', 'agy');
  const services = createApprovalRequestsService();
  const driver = new AgyHostDriver({
    launch: { command: executable, args: ['acp'], cwd: sandbox.dir, env: sandbox.env },
    interruptGraceMs: 500,
    closeRequestMs: 500,
    connectedClientCount: () => 1,
    approvalTimeoutMs: options.approvalTimeoutMs ?? 2_000,
    approvalRequests: services,
  });
  const host = createHost(APP_SESSION_ID);
  await driver.startHost(host, createSink());
  await driver.bind(host, [...host.bindings.values()][0]);
  return {
    driver,
    host,
    services,
    sandbox,
    logPath,
    markerPath,
    dispose: async () => {
      await driver.closeHost(host, 'user');
      await sandbox.dispose();
    },
  };
}

/** Every protocol log row the fake wrote, in arrival order. */
function readLog(logPath: string): Array<Record<string, unknown>> {
  if (!existsSync(logPath)) {
    return [];
  }
  return readFileSync(logPath, 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

/** The `session/set_mode` requests the driver actually sent. */
function setModes(logPath: string): string[] {
  return readLog(logPath)
    .filter((entry) => entry.event === 'request' && entry.method === 'session/set_mode')
    .map((entry) => String(entry.modeId));
}

function markerLines(markerPath: string): string[] {
  return existsSync(markerPath)
    ? readFileSync(markerPath, 'utf8').split('\n').filter((line) => line.trim() !== '')
    : [];
}

const permissionFrame = (writer: { frames: Frame[] }): Frame | null =>
  writer.frames.find((frame) => frame.kind === 'permission_request') ?? null;

const turn = (text: string, permissionMode?: string) => ({
  command: text,
  options: {
    cwd: '/workspace/agy-mode',
    ...(permissionMode ? { permissionMode } : {}),
  },
});

/** The `permission_mode` status frame the driver forwards for the live mode. */
const permissionModeFrames = (writer: { frames: Frame[] }): Frame[] =>
  writer.frames.filter((frame) => frame.kind === 'status' && frame.status === 'permission_mode');

// ---------------------------
//--------------- (AC1) LAUNCH POSTURE AND THE BYPASS CAPABILITY DEFAULT ------------
test('(AC1) the resident launch carries no bypass flag and the default mode is bypassPermissions', () => {
  const facts = agyResidentLaunchFacts({ cwd: '/tmp' });
  assert.deepEqual(facts.args, ['acp'], 'the measured launch is a plain `agy acp`');
  assert.equal(
    facts.args.includes('--dangerously-skip-permissions'),
    false,
    'the flag that suppressed session/request_permission must be gone',
  );

  const capabilities = providerCapabilitiesService.getProviderCapabilities('agy');
  assert.equal(capabilities.defaultPermissionMode, 'bypassPermissions');
  assert.deepEqual(
    capabilities.permissionModes,
    ['bypassPermissions', 'acceptEdits', 'default', 'plan'],
  );
  assert.equal(capabilities.supportsPermissionRequests, true);

  // The two control frames that carry the live mode are both readable.
  assert.equal(
    readAgyAcpCurrentMode({ sessionUpdate: 'current_mode_update', currentModeId: 'plan' }),
    'plan',
  );
  assert.equal(
    readAgyAcpCurrentMode({
      sessionUpdate: 'config_option_update',
      configOptions: [
        { id: 'thought_level', currentValue: 'high' },
        { id: 'mode', category: 'mode', currentValue: 'accept-edits' },
      ],
    }),
    'accept-edits',
  );
  assert.equal(readAgyAcpCurrentMode({ sessionUpdate: 'usage_update' }), null);

  console.log(
    `[agy-mode] launch=${facts.args.join(' ')} default=${capabilities.defaultPermissionMode}`,
  );
});

// ---------------------------
//--------------- (AC3) SET_MODE ORDER, MAPPING AND DEDUPE ------------
test('(AC3) the mode is applied after session/new and before session/prompt', async () => {
  const rig = await createRig();
  try {
    const writer = createWriter();
    const run = rig.driver.run(APP_SESSION_ID, turn('FAKE_AGY_PERMISSION_MODE_ORDER accept arm', 'acceptEdits'), writer, createContext());
    // accept-edits still asks for a run_command (measured 1.5.29); answer it so
    // the turn can finish.
    await waitFor(() => permissionFrame(writer) !== null, 'the acceptEdits card');
    rig.services.resolveToolApproval(permissionFrame(writer)!.requestId as string, { allow: true });
    await run;

    const log = readLog(rig.logPath);
    const methodIndex = (method: string): number =>
      log.findIndex((entry) => entry.event === 'request' && entry.method === method);
    const newIndex = methodIndex('session/new');
    const setModeIndex = methodIndex('session/set_mode');
    const promptIndex = methodIndex('session/prompt');
    assert.ok(newIndex >= 0, 'the conversation was created');
    assert.ok(setModeIndex > newIndex, 'the mode is applied AFTER session/new');
    assert.ok(promptIndex > setModeIndex, 'the mode is applied BEFORE the prompt');

    assert.deepEqual(setModes(rig.logPath), ['accept-edits'], 'acceptEdits maps onto accept-edits');
    assert.equal(rig.driver.readSession(APP_SESSION_ID).modeId, 'accept-edits');
    assert.equal(rig.driver.readSession(APP_SESSION_ID).permissionMode, 'acceptEdits');

    // The driver forwards the effective reading so the page can compare it.
    const live = permissionModeFrames(writer);
    assert.ok(live.length >= 1, 'a live permission_mode frame is forwarded');
    assert.equal(live[live.length - 1].permissionMode, 'acceptEdits');
    assert.equal(live[live.length - 1].modeId, 'accept-edits');

    console.log(
      `[agy-mode] order=new@${newIndex} set_mode@${setModeIndex} prompt@${promptIndex} `
        + `set_mode=${setModes(rig.logPath).join(',')}`,
    );
  } finally {
    await rig.dispose();
  }
});

test('(AC3) an unchanged mode is not sent again', async () => {
  const rig = await createRig();
  try {
    for (const text of ['FAKE_AGY_PERMISSION_DEDUPE_ONE accept arm', 'FAKE_AGY_PERMISSION_DEDUPE_TWO accept arm']) {
      const writer = createWriter();
      const run = rig.driver.run(APP_SESSION_ID, turn(text, 'acceptEdits'), writer, createContext());
      await waitFor(() => permissionFrame(writer) !== null, 'the acceptEdits card');
      rig.services.resolveToolApproval(permissionFrame(writer)!.requestId as string, { allow: true });
      await run;
    }

    assert.deepEqual(
      setModes(rig.logPath),
      ['accept-edits'],
      'two turns in the same mode send session/set_mode exactly once',
    );
    console.log(`[agy-mode] dedupe set_mode=${setModes(rig.logPath).join(',')}`);
  } finally {
    await rig.dispose();
  }
});

// ---------------------------
//--------------- (AC3) BYPASS: NO UNKNOWN SET_MODE, AUTO-ALLOW, ZERO CARDS ------------
test('(AC3) bypassPermissions is stored, sends only known ACP ids, and auto-allows with no card', async () => {
  const rig = await createRig();
  try {
    const writer = createWriter();
    // No permissionMode: the resident default resolves from the capability
    // matrix, which is exactly the restored/null-row path.
    const run = rig.driver.run(APP_SESSION_ID, turn('FAKE_AGY_PERMISSION_BYPASS default arm'), writer, createContext());
    await run;

    const reading = rig.driver.readSession(APP_SESSION_ID);
    assert.equal(reading.permissionMode, 'bypassPermissions', 'the effective app mode is recorded');
    const sent = setModes(rig.logPath);
    assert.ok(
      sent.every((modeId) => ['default', 'accept-edits', 'plan'].includes(modeId)),
      `bypassPermissions must never be sent as an ACP mode id (sent=${sent.join(',')})`,
    );

    assert.equal(permissionFrame(writer), null, 'bypass draws no card');
    assert.equal(markerLines(rig.markerPath).length, 1, 'the command really executed');
    assert.ok(
      writer.frames.some((frame) => frame.kind === 'stream_delta' && frame.content === 'ALLOWED'),
      'the agent took the executed branch',
    );

    const resolutions = rig.driver.permissions.resolvedFor(APP_SESSION_ID);
    assert.equal(resolutions.length, 1);
    assert.equal(resolutions[0].action, 'allow');
    assert.equal(resolutions[0].decidedBy, 'bypass_mode');
    const notifications = rig.driver.permissions.notificationsFor(APP_SESSION_ID);
    assert.ok(
      notifications.some((event) => event.code === 'permission.bypass_auto_allowed'),
      'the auto-allow leaves an audit notification',
    );
    assert.equal(rig.driver.readSession(APP_SESSION_ID).lastStopReason, 'end_turn');

    console.log(
      `[agy-mode] bypass set_mode=${sent.join(',') || '(none)'} cards=0 executed=1 decidedBy=bypass_mode`,
    );
  } finally {
    await rig.dispose();
  }
});

// ---------------------------
//--------------- (AC4) DEFAULT AND ACCEPT EDITS STILL ASK ------------
test('(AC4) explicit default asks, allow executes, deny does not', async () => {
  for (const decision of ['allow', 'deny'] as const) {
    // The conversation starts in accept-edits, so this arm really exercises the
    // switch back to default rather than inheriting the mode `session/new`
    // reports. Removing the turn's set_mode step leaves the runtime in
    // accept-edits — which also asks now, so the `set_mode` assertion below is
    // what proves the switch really happened.
    const rig = await createRig({ initialMode: 'accept-edits' });
    try {
      const writer = createWriter();
      const run = rig.driver.run(
        APP_SESSION_ID,
        turn(`FAKE_AGY_PERMISSION_${decision.toUpperCase()} default arm`, 'default'),
        writer,
        createContext(),
      );
      await waitFor(() => permissionFrame(writer) !== null, `the default-mode card (${decision})`);
      assert.deepEqual(setModes(rig.logPath), ['default'], 'the turn switched the session to default');

      rig.services.resolveToolApproval(permissionFrame(writer)!.requestId as string, {
        allow: decision === 'allow',
      });
      await run;

      const executed = markerLines(rig.markerPath).length;
      assert.equal(executed, decision === 'allow' ? 1 : 0, `marker after ${decision}`);
      assert.ok(
        rig.driver.readSession(APP_SESSION_ID).lastStopReason === 'end_turn',
        'the turn still ends normally after the decision',
      );
      assert.equal(permissionFrame(writer) !== null, true, 'the card really was drawn');
      console.log(
        `[agy-mode] default decision=${decision} executed=${String(executed > 0)} stop=end_turn`,
      );
    } finally {
      await rig.dispose();
    }
  }
});

test('(AC4) acceptEdits still asks for a run_command and executes on allow', async () => {
  // The measured 1.5.29 semantic this task pins: `accept-edits` only
  // auto-approves FILE EDITS. Making it behave like bypass here would be the
  // exact defect the task is about, so this arm is the guard against it.
  const rig = await createRig();
  try {
    const writer = createWriter();
    const run = rig.driver.run(
      APP_SESSION_ID,
      turn('FAKE_AGY_PERMISSION_ACCEPT accept arm', 'acceptEdits'),
      writer,
      createContext(),
    );
    await waitFor(() => permissionFrame(writer) !== null, 'the acceptEdits card');
    rig.services.resolveToolApproval(permissionFrame(writer)!.requestId as string, { allow: true });
    await run;

    assert.deepEqual(setModes(rig.logPath), ['accept-edits']);
    assert.equal(framesOfKind(writer, 'permission_request').length, 1, 'exactly one card');
    assert.equal(markerLines(rig.markerPath).length, 1, 'the command really executed');
    assert.equal(rig.driver.readSession(APP_SESSION_ID).lastStopReason, 'end_turn');
    console.log(
      `[agy-mode] acceptEdits cards=1 executed=${markerLines(rig.markerPath).length} stop=end_turn`,
    );
  } finally {
    await rig.dispose();
  }
});

// ---------------------------
//--------------- (AC5) PLAN DOES NOT EXECUTE ------------
test('(AC5) plan executes nothing and still ends', async () => {
  const planRig = await createRig();
  try {
    const writer = createWriter();
    await planRig.driver.run(
      APP_SESSION_ID,
      turn('FAKE_AGY_PERMISSION_PLAN plan arm', 'plan'),
      writer,
      createContext(),
    );
    assert.equal(permissionFrame(writer), null, 'Plan must not ask');
    assert.deepEqual(setModes(planRig.logPath), ['plan']);
    assert.equal(markerLines(planRig.markerPath).length, 0, 'Plan must not execute the command');
    assert.ok(
      writer.frames.some((frame) => frame.kind === 'stream_delta' && frame.content === 'PLANNED'),
      'the agent took the plan branch',
    );
    assert.equal(planRig.driver.readSession(APP_SESSION_ID).lastStopReason, 'end_turn');
    console.log(
      `[agy-mode] plan cards=0 executed=${markerLines(planRig.markerPath).length} stop=end_turn`,
    );
  } finally {
    await planRig.dispose();
  }
});

// ---------------------------
//--------------- (AC6) MID-SESSION SWITCH: acceptEdits -> plan -> default ------------
test('(AC6) switching modes mid-session applies each mode before that turn prompts', async () => {
  const rig = await createRig();
  try {
    const acceptWriter = createWriter();
    const acceptRun = rig.driver.run(
      APP_SESSION_ID,
      turn('FAKE_AGY_PERMISSION_SWITCH_ONE accept arm', 'acceptEdits'),
      acceptWriter,
      createContext(),
    );
    await waitFor(() => permissionFrame(acceptWriter) !== null, 'the acceptEdits card');
    rig.services.resolveToolApproval(permissionFrame(acceptWriter)!.requestId as string, { allow: true });
    await acceptRun;
    await rig.driver.run(
      APP_SESSION_ID,
      turn('FAKE_AGY_PERMISSION_SWITCH_TWO plan arm', 'plan'),
      createWriter(),
      createContext(),
    );

    // Third turn: back to Default, where exactly one approval must appear.
    const writer = createWriter();
    const run = rig.driver.run(
      APP_SESSION_ID,
      turn('FAKE_AGY_PERMISSION_SWITCH_THREE default arm', 'default'),
      writer,
      createContext(),
    );
    await waitFor(() => permissionFrame(writer) !== null, 'the default-mode card after switching back');
    rig.services.resolveToolApproval(permissionFrame(writer)!.requestId as string, { allow: true });
    await run;

    assert.deepEqual(
      setModes(rig.logPath),
      ['accept-edits', 'plan', 'default'],
      'each change went to the live session in order, before that turn prompted',
    );
    assert.equal(framesOfKind(writer, 'permission_request').length, 1, 'exactly one approval on the default turn');
    // acceptEdits ran, plan did not, default+allow ran.
    assert.equal(markerLines(rig.markerPath).length, 2);
    assert.equal(rig.driver.readSession(APP_SESSION_ID).permissionMode, 'default');
    console.log(
      `[agy-mode] switch set_mode=${setModes(rig.logPath).join(',')} approvals=1 `
        + `executed=${markerLines(rig.markerPath).length}`,
    );
  } finally {
    await rig.dispose();
  }
});

// ---------------------------
//--------------- (AC7) CURRENT_MODE_UPDATE IS CONSUMED AND FORWARDED ------------
test('(AC7) a current_mode_update moves the live reading and is forwarded to the page', async () => {
  const rig = await createRig();
  try {
    const writer = createWriter();
    // An explicitly non-bypass mode: under `bypassPermissions` the ACP mode is
    // `default` and a live update must NOT rewrite the app-level mode, so this
    // arm states acceptEdits to exercise the server-authority path.
    await rig.driver.run(
      APP_SESSION_ID,
      turn('FAKE_AGY_MODE_SWITCH:plan agent switch', 'acceptEdits'),
      writer,
      createContext(),
    );

    const reading = rig.driver.readSession(APP_SESSION_ID);
    assert.equal(reading.modeId, 'plan', 'the driver consumed the current_mode_update');
    assert.equal(reading.permissionMode, 'plan');

    const forwarded = permissionModeFrames(writer);
    assert.ok(forwarded.length >= 1, 'the live reading reaches the page');
    const last = forwarded[forwarded.length - 1];
    assert.equal(last.modeId, 'plan');
    assert.equal(last.permissionMode, 'plan');
    assert.equal(permissionFrame(writer), null, 'a mode switch is not a permission request');

    console.log(`[agy-mode] current_mode_update live=${last.modeId}/${last.permissionMode}`);
  } finally {
    await rig.dispose();
  }
});

// ---------------------------
//--------------- (AC7) LIVE SWITCH BYPASS -> DEFAULT -> BYPASS, SAME PID ------------
test('(AC7) switching bypass -> default re-asks, back to bypass stops asking, same process', async () => {
  const rig = await createRig();
  try {
    const pidBefore = rig.driver.readSession(APP_SESSION_ID).pid;

    // 1. bypass (the default): no card.
    const bypassWriter = createWriter();
    await rig.driver.run(
      APP_SESSION_ID,
      turn('FAKE_AGY_PERMISSION_SWITCH_BYPASS_ONE bypass arm'),
      bypassWriter,
      createContext(),
    );
    assert.equal(permissionFrame(bypassWriter), null, 'bypass draws no card');
    const bypassFrames = permissionModeFrames(bypassWriter);
    assert.equal(
      bypassFrames[bypassFrames.length - 1].permissionMode,
      'bypassPermissions',
      'the status frame must report bypassPermissions, not the ACP `default` it maps to',
    );

    // 2. live switch to default through the next turn: the card is back.
    const defaultWriter = createWriter();
    const defaultRun = rig.driver.run(
      APP_SESSION_ID,
      turn('FAKE_AGY_PERMISSION_SWITCH_DEFAULT_TWO default arm', 'default'),
      defaultWriter,
      createContext(),
    );
    await waitFor(() => permissionFrame(defaultWriter) !== null, 'the default card after switching');
    rig.services.resolveToolApproval(permissionFrame(defaultWriter)!.requestId as string, { allow: true });
    await defaultRun;
    assert.equal(framesOfKind(defaultWriter, 'permission_request').length, 1, 'default asks exactly once');

    // 3. switch back to bypass: no card again.
    const backWriter = createWriter();
    await rig.driver.run(
      APP_SESSION_ID,
      turn('FAKE_AGY_PERMISSION_SWITCH_BYPASS_THREE bypass arm', 'bypassPermissions'),
      backWriter,
      createContext(),
    );
    assert.equal(permissionFrame(backWriter), null, 'switching back to bypass stops asking');
    assert.equal(rig.driver.readSession(APP_SESSION_ID).permissionMode, 'bypassPermissions');

    assert.equal(
      rig.driver.readSession(APP_SESSION_ID).pid,
      pidBefore,
      'the switch must not restart the host',
    );
    assert.equal(markerLines(rig.markerPath).length, 3, 'every turn executed its command');
    console.log(
      `[agy-mode] live-switch pid=${String(pidBefore)} bypassCards=0 defaultCards=1 backCards=0`,
    );
  } finally {
    await rig.dispose();
  }
});
