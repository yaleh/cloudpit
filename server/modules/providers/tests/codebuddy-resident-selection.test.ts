/**
 * codebuddy resident model / permission-mode selection — the selection really
 * reaches the ACP session.
 *
 * THE DEFECT (measured 2026-12-10 on the live instance, session
 * `cb4cc44a-3600-4719-b042-419b3ab5536f`): the UI and the `sessions` row said
 * `permission_mode=bypassPermissions`, `model=hy4std`, while every CodeBuddy
 * function call ran on `hy4flash-free` and the CLI logged 23
 * `[tool-permission] ASK … mode=default` lines. `defaultResidentLaunchOptions()`
 * assembled the selection, but the resident driver only read `cwd`; no
 * `session/set_mode` / `session/set_model` was ever written before a prompt.
 *
 * WHAT THIS FILE PINS, ARM BY ARM:
 *
 *   (a) a turn carrying `{model:'glm-5.4', permissionMode:'bypassPermissions'}`
 *       applies both verbs BEFORE `session/prompt`, the advertised catalog is
 *       `[hy4std, glm-5.4]` / modes `[default, bypassPermissions]`, and a
 *       bypass turn draws no permission request;
 *   (b) an EXPLICIT `default` still asks: the ask is answered, the tool really
 *       runs (marker on disk), so the bypass default cannot eat a user's choice;
 *   (c) the shipped posture: the capability row defaults to
 *       `bypassPermissions`, and the first-paint mirror resolves to it too (the
 *       assertion goes red if the capability value is put back to `default`);
 *   (d) an unadvertised model is NEVER handed to `set_model`: the turn runs on
 *       the advertised model it holds, warns once with `model_fallback`, and
 *       still prompts;
 *   (e) selection is idempotent: first `hy4std`, then `glm-5.4`, then the same
 *       value writes no third verb — asserted as a value table, not "a call
 *       happened";
 *   (f) a restored conversation applies its selection after `session/load` and
 *       before the prompt, while the replayed history stays off the live writer.
 *
 * The fake is the committed `codebuddy --acp` executable driven through the
 * product's own spawn path; its advertised rows are narrowed per arm through
 * `FAKE_CODEBUDDY_MODELS` / `FAKE_CODEBUDDY_MODES`.
 *
 * Run directly:
 *   npx tsx --tsconfig server/tsconfig.json --test \
 *     server/modules/providers/tests/codebuddy-resident-selection.test.ts
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import type { IProviderHostDriverSink } from '@/shared/interfaces.js';
import type {
  ProcessHost,
  ProviderRuntimeContext,
  ProviderRuntimeWriter,
  SessionBinding,
} from '@/shared/types.js';

import { createFakeCodebuddySandbox } from './helpers/fake-codebuddy-executable.js';

process.env.JWT_SECRET ??= 'codebuddy-resident-selection-test-secret';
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
const { createApprovalRequestsService } = await import(
  '@/modules/providers/shared/base/approval-requests.service.js'
);

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../../../..');

type Frame = Record<string, unknown>;
type WireFrame = Frame & { id?: number | string; method?: string; params?: Frame; result?: Frame };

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
    hostId: `codebuddy-selection-host-${appSessionId}`,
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

type Rig = {
  driver: InstanceType<typeof CodebuddyHostDriver>;
  host: ProcessHost;
  appSessionId: string;
  services: ReturnType<typeof createApprovalRequestsService>;
  sandbox: Awaited<ReturnType<typeof createFakeCodebuddySandbox>>;
  /** Every byte the driver wrote to the child (client → agent). */
  written: string[];
  /** Every byte the child sent (agent → client). */
  inbound: string[];
  dispose: () => Promise<void>;
};

/** One fake-backed driver with the approval bridge wired to a connected client. */
async function createRig(options: {
  appSessionId: string;
  providerSessionId?: string | null;
  advertisedModels?: string;
}): Promise<Rig> {
  const sandbox = await createFakeCodebuddySandbox({
    authenticated: true,
    env: options.advertisedModels
      ? { FAKE_CODEBUDDY_MODELS: options.advertisedModels }
      : {},
  });
  const services = createApprovalRequestsService();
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
    // One connected client: an explicit `default` turn must draw a card this
    // test can answer, which is how arm (b) proves the ask still happens.
    permission: { connectedClientCount: () => 1, approvalRequests: services },
  });
  const host = createHost(options.appSessionId, options.providerSessionId ?? null);
  await driver.startHost(host, createSink());
  await driver.bind(host, [...host.bindings.values()][0]);
  return {
    driver,
    host,
    appSessionId: options.appSessionId,
    services,
    sandbox,
    written,
    inbound,
    dispose: async () => {
      await driver.closeHost(host, 'user').catch(() => undefined);
      await sandbox.dispose();
    },
  };
}

const writtenFrames = (written: string[]): WireFrame[] =>
  written.map((line) => JSON.parse(line) as WireFrame);

const inboundFrames = (inbound: string[]): WireFrame[] =>
  inbound.map((line) => JSON.parse(line) as WireFrame);

const methodFrames = (frames: WireFrame[], method: string): WireFrame[] =>
  frames.filter((frame) => frame.method === method);

const turn = (text: string, cwd: string, selection: Frame = {}) => ({
  command: text,
  options: { cwd, ...selection },
});

const toolTurn = (rig: Rig, selection: Frame = {}) =>
  turn('Run exactly this bash command: echo FAKE_CODEBUDDY_TOOL_MARKER', rig.sandbox.dir, selection);

const markerPath = (rig: Rig): string => path.join(rig.sandbox.dir, 'codebuddy-tool-marker.txt');

const statusFrames = (writer: { frames: Frame[] }): Frame[] =>
  writer.frames.filter((frame) => frame.kind === 'status' && frame.status === 'model_fallback');

/** The result the fake answered for the `session/new` request the driver wrote. */
function sessionNewResult(rig: Rig): Frame {
  const request = writtenFrames(rig.written).find((frame) => frame.method === 'session/new');
  assert.ok(request, 'the driver must announce the conversation through session/new');
  const reply = inboundFrames(rig.inbound).find(
    (frame) => frame.id === request.id && frame.result !== undefined,
  );
  assert.ok(reply?.result, 'the fake must answer session/new with a result');
  return reply.result as Frame;
}

// ---------------------------
//--------------- (a) A TURN APPLIES BOTH VERBS BEFORE ITS PROMPT ------------
test('(a) a turn applies set_model + set_mode before prompt and bypass draws no ask', async () => {
  const rig = await createRig({ appSessionId: 'codebuddy-selection-apply' });
  try {
    fs.rmSync(markerPath(rig), { force: true });
    const writer = createWriter();
    await rig.driver.run(
      rig.appSessionId,
      toolTurn(rig, { model: 'glm-5.4', permissionMode: 'bypassPermissions' }),
      writer,
      createContext(),
    );

    const created = sessionNewResult(rig);
    const models = created.models as Frame;
    const modes = created.modes as Frame;
    assert.deepEqual(
      (models.availableModels as Frame[]).map((model) => model.modelId),
      ['hy4std', 'glm-5.4'],
      'the fake session/new must advertise the two-id catalog',
    );
    assert.equal(models.currentModelId, 'hy4std');
    assert.deepEqual(
      (modes.availableModes as Frame[]).map((mode) => mode.id),
      ['default', 'bypassPermissions'],
    );
    assert.equal(modes.currentModeId, 'default');

    const frames = writtenFrames(rig.written);
    const promptIndex = frames.findIndex((frame) => frame.method === 'session/prompt');
    assert.ok(promptIndex >= 0, 'the turn must write a prompt');

    const setModel = methodFrames(frames, 'session/set_model');
    assert.equal(setModel.length, 1, 'one model switch, before the prompt');
    assert.equal((setModel[0].params as Frame).modelId, 'glm-5.4');
    assert.ok(frames.indexOf(setModel[0]) < promptIndex, 'set_model must precede session/prompt');

    const setMode = methodFrames(frames, 'session/set_mode');
    assert.equal(setMode.length, 1, 'one mode switch, before the prompt');
    assert.equal((setMode[0].params as Frame).modeId, 'bypassPermissions');
    assert.ok(frames.indexOf(setMode[0]) < promptIndex, 'set_mode must precede session/prompt');

    assert.equal(
      methodFrames(inboundFrames(rig.inbound), 'session/request_permission').length,
      0,
      'a bypassPermissions turn must draw no permission request',
    );
    assert.ok(fs.existsSync(markerPath(rig)), 'the turn still ran its tool');
    assert.equal(rig.driver.readSession(rig.appSessionId).lastStopReason, 'end_turn');
  } finally {
    await rig.dispose();
  }
});

// ---------------------------
//--------------- (b) AN EXPLICIT default STILL ASKS AND THE TOOL RUNS --------
test('(b) an explicit default turn asks once, is answered, and the tool executes', async () => {
  const rig = await createRig({ appSessionId: 'codebuddy-selection-explicit-default' });
  try {
    await rig.driver.run(rig.appSessionId, toolTurn(rig, { permissionMode: 'bypassPermissions' }), createWriter(), createContext());
    const asksAfterBypass = methodFrames(inboundFrames(rig.inbound), 'session/request_permission').length;
    assert.equal(asksAfterBypass, 0, 'the bypass turn must not have asked');

    fs.rmSync(markerPath(rig), { force: true });
    const writer = createWriter();
    const run = rig.driver.run(
      rig.appSessionId,
      toolTurn(rig, { permissionMode: 'default' }),
      writer,
      createContext(),
    );
    await waitFor(
      () => writer.frames.some((frame) => frame.kind === 'permission_request'),
      'the explicit-default turn to ask for permission',
    );
    const card = writer.frames.find((frame) => frame.kind === 'permission_request')!;
    rig.services.resolveToolApproval(card.requestId as string, { allow: true });
    await run;

    const frames = writtenFrames(rig.written);
    const prompts = frames.filter((frame) => frame.method === 'session/prompt');
    const setModes = methodFrames(frames, 'session/set_mode');
    const defaultModes = setModes.filter((frame) => (frame.params as Frame).modeId === 'default');
    assert.equal(defaultModes.length, 1, 'the explicit default must be written once');
    assert.ok(
      frames.indexOf(defaultModes[0]) < frames.indexOf(prompts[1]),
      'set_mode default must precede the second prompt',
    );

    const asks = methodFrames(inboundFrames(rig.inbound), 'session/request_permission');
    assert.equal(asks.length, 1, 'exactly one ask across the explicit-default turn');
    assert.ok(fs.existsSync(markerPath(rig)), 'the allowed tool must really execute');
    assert.equal(rig.driver.readSession(rig.appSessionId).lastStopReason, 'end_turn');
  } finally {
    await rig.dispose();
  }
});

// ---------------------------
//--------------- (c) THE SHIPPED DEFAULT IS BYPASS, ON BOTH SIDES ------------
test('(c) the capability default and the first-paint mirror both resolve to bypass', () => {
  const capabilities = providerCapabilitiesService.getProviderCapabilities('codebuddy');
  assert.equal(
    capabilities.defaultPermissionMode,
    'bypassPermissions',
    'the resident posture is bypassPermissions (putting `default` back reds this)',
  );
  assert.ok(
    capabilities.permissionModes.includes(capabilities.defaultPermissionMode),
    'the default must be one of the modes the picker can cycle',
  );

  const stateFile = path.join(REPO_ROOT, 'src/modules/chat-session/hooks/useChatProviderState.ts');
  const fallbackLine = fs.readFileSync(stateFile, 'utf8')
    .match(/^\s*codebuddy:\s*\[([^\]]*)\],/m)?.[1];
  assert.ok(fallbackLine, 'FALLBACK_PERMISSION_MODES must declare a codebuddy row');
  const fallbackModes = [...fallbackLine.matchAll(/'([^']+)'/g)].map((match) => match[1]);
  assert.equal(
    fallbackModes[0],
    'bypassPermissions',
    'before the capability matrix loads, the first-paint default is the list head',
  );
});

// ---------------------------
//--------------- (d) AN UNADVERTISED MODEL FALLS BACK VISIBLY ------------
test('(d) an unadvertised model is never sent; the turn warns once and still runs', async () => {
  const rig = await createRig({
    appSessionId: 'codebuddy-selection-fallback',
    advertisedModels: 'hy4std',
  });
  try {
    fs.rmSync(markerPath(rig), { force: true });
    const writer = createWriter();
    await rig.driver.run(
      rig.appSessionId,
      toolTurn(rig, { model: 'removed-model', permissionMode: 'bypassPermissions' }),
      writer,
      createContext(),
    );

    const frames = writtenFrames(rig.written);
    const setModels = methodFrames(frames, 'session/set_model');
    assert.equal(
      setModels.filter((frame) => (frame.params as Frame).modelId === 'removed-model').length,
      0,
      'set_model echoes any id — an unadvertised one must never reach it',
    );
    assert.equal(setModels.length, 0, 'there is nothing else to switch to on this catalog');

    const fallbacks = statusFrames(writer);
    assert.equal(fallbacks.length, 1, 'exactly one model_fallback status row');
    assert.equal(fallbacks[0].requestedModel, 'removed-model');
    assert.equal(fallbacks[0].resolvedModel, 'hy4std');
    assert.equal(fallbacks[0].provider, 'codebuddy');

    assert.ok(
      frames.some((frame) => frame.method === 'session/prompt'),
      'the turn must still prompt on the advertised model',
    );
    assert.equal(rig.driver.readSession(rig.appSessionId).modelId, 'hy4std');
    assert.equal(rig.driver.readSession(rig.appSessionId).lastStopReason, 'end_turn');
    assert.ok(fs.existsSync(markerPath(rig)), 'the fallback turn still runs its tool');
  } finally {
    await rig.dispose();
  }
});

// ---------------------------
//--------------- (e) SELECTION IS IDEMPOTENT, ASSERTED AS A VALUE TABLE ------------
test('(e) set_model runs once per change and not at all for the same value', async () => {
  const rig = await createRig({ appSessionId: 'codebuddy-selection-table' });
  try {
    const table: Array<{ model: string; totalAfter: number; valuesAfter: string[] }> = [
      { model: 'hy4std', totalAfter: 1, valuesAfter: ['hy4std'] },
      { model: 'glm-5.4', totalAfter: 2, valuesAfter: ['hy4std', 'glm-5.4'] },
      { model: 'glm-5.4', totalAfter: 2, valuesAfter: ['hy4std', 'glm-5.4'] },
    ];
    for (const row of table) {
      await rig.driver.run(
        rig.appSessionId,
        turn(`Say exactly: TABLE_${row.model}`, rig.sandbox.dir, {
          model: row.model,
          permissionMode: 'bypassPermissions',
        }),
        createWriter(),
        createContext(),
      );
      const setModels = methodFrames(writtenFrames(rig.written), 'session/set_model');
      assert.equal(setModels.length, row.totalAfter, `set_model count after ${row.model}`);
      assert.deepEqual(
        setModels.map((frame) => (frame.params as Frame).modelId),
        row.valuesAfter,
        `set_model values after ${row.model}`,
      );
    }
    assert.equal(rig.driver.readSession(rig.appSessionId).modelId, 'glm-5.4');
    assert.equal(rig.driver.readSession(rig.appSessionId).lastStopReason, 'end_turn');
  } finally {
    await rig.dispose();
  }
});

// ---------------------------
//--------------- (f) A RESTORED CONVERSATION APPLIES AFTER session/load ------------
test('(f) session/load is followed by the selection, before the prompt, off the replay', async () => {
  const rig = await createRig({
    appSessionId: 'codebuddy-selection-load',
    providerSessionId: 'restored-codebuddy-conversation',
  });
  try {
    const writer = createWriter();
    await rig.driver.run(
      rig.appSessionId,
      turn('Reply with only the word LIVEREPLY', rig.sandbox.dir, {
        model: 'hy4std',
        permissionMode: 'bypassPermissions',
      }),
      writer,
      createContext(),
    );

    const frames = writtenFrames(rig.written);
    const loadIndex = frames.findIndex((frame) => frame.method === 'session/load');
    const promptIndex = frames.findIndex((frame) => frame.method === 'session/prompt');
    assert.ok(loadIndex >= 0, 'a bound conversation id must be restored through session/load');
    assert.ok(promptIndex > loadIndex, 'the prompt follows the load');

    const setModel = methodFrames(frames, 'session/set_model');
    assert.equal(setModel.length, 1);
    assert.equal((setModel[0].params as Frame).modelId, 'hy4std');
    assert.ok(frames.indexOf(setModel[0]) > loadIndex && frames.indexOf(setModel[0]) < promptIndex);

    const setMode = methodFrames(frames, 'session/set_mode');
    assert.equal(setMode.length, 1);
    assert.equal((setMode[0].params as Frame).modeId, 'bypassPermissions');
    assert.ok(frames.indexOf(setMode[0]) > loadIndex && frames.indexOf(setMode[0]) < promptIndex);

    const replay = rig.driver.readReplay(rig.appSessionId);
    assert.equal(replay.totalItems, 2);
    assert.equal(
      writer.frames.filter(
        (frame) => frame.content === 'PLAIN' || frame.content === 'Reply with only the word PLAIN',
      ).length,
      0,
      'the replayed history must stay off the live writer',
    );
    assert.ok(
      writer.frames.some((frame) => frame.kind === 'stream_delta' && frame.content === 'LIVEREPLY'),
      'the live turn after the replay still renders its own answer',
    );
    assert.equal(rig.driver.readSession(rig.appSessionId).lastStopReason, 'end_turn');
  } finally {
    await rig.dispose();
  }
});
