/**
 * codebuddy provider M3 — ACP permission bridge (AC-490).
 *
 * The bridge places one `session/request_permission` on the SAME client
 * protocol Claude, Codex and agy speak, answers it exactly once, and keeps the
 * three measured option ids distinct:
 *
 *   · allow        -> the `allow_once` option the REQUEST offered, tool runs;
 *   · allow_always -> the `allow_always` option, copied from the request;
 *   · reject       -> the reject option, the tool does NOT run, the turn ends
 *                     as `cancelled`/`PERMISSION_DENIED` and is rendered as the
 *                     denied tool row — never as "the conversation was
 *                     cancelled". The turn AFTER a reject is `CANCELLED` with a
 *                     complete body and is left alone.
 *   · nobody can answer (no writer / no connected browser) -> reject at once;
 *   · connected but silent -> the bounded wait times out as a reject, never a hang;
 *   · ViewImage auto-allow is an explicit policy whose decision is audited.
 *
 * The arms run against the committed fake `codebuddy --acp` executable through
 * the product's own spawn path, so process/stdio framing is the shipped one.
 *
 * Run directly:
 *   npx tsx --tsconfig server/tsconfig.json --test \
 *     server/modules/providers/tests/codebuddy-permission-bridge.test.ts
 */
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { existsSync, rmSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import type { IProviderHostDriverSink } from '@/shared/interfaces.js';
import type {
  ProcessHost,
  ProviderRuntimeContext,
  ProviderRuntimeWriter,
  SessionBinding,
} from '@/shared/types.js';

import { createFakeCodebuddySandbox } from './helpers/fake-codebuddy-executable.js';

process.env.JWT_SECRET ??= 'codebuddy-permission-bridge-test-secret';
delete process.env.VITE_IS_PLATFORM;

const { CodebuddyHostDriver } = await import(
  '@/modules/providers/list/codebuddy/host/codebuddy-host-driver.js'
);
const {
  CodebuddyAcpConnection,
  spawnCodebuddyAcpTransport,
} = await import('@/modules/providers/list/codebuddy/acp/codebuddy-acp-transport.js');
const {
  buildCodebuddyPermissionResult,
  codebuddyPermissionInput,
  codebuddyPermissionOptionId,
  codebuddyPermissionToolCallId,
  codebuddyPermissionToolName,
} = await import('@/modules/providers/list/codebuddy/acp/codebuddy-permission-bridge.js');
const {
  approvalRequests: sharedApprovalRequests,
  createApprovalRequestsService,
} = await import('@/modules/providers/shared/base/approval-requests.service.js');
// The provider fan-out the shipped `chat.subscribe` handler reads through. It is
// the REAL registry: Claude and Codex hand back the shared registry's own
// `listPending`, while DSH reaches the same registry through a wrapper — the
// shape that used to make one pending id appear twice in the subscribe ack.
const { createProviderRuntimeService } = await import(
  '@/modules/providers/services/provider-runtime.service.js'
);
const { providerRegistry } = await import('@/modules/providers/provider.registry.js');
// The browser's own path: `chat.permission-response` through the real WebSocket
// gateway. The always-allow arm decides through it rather than calling the
// registry directly, so a scope dropped in that adapter reds the arm.
const { handleChatConnection, connectedClients, chatRunRegistry } = await import(
  '@/modules/websocket/index.js'
);

type Frame = Record<string, unknown>;
type WrittenFrame = Frame & { id?: number | string; method?: string; params?: Frame; result?: Frame };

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

/** A recording sink; only the reports the driver makes are read here. */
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
 * Sends one client decision through the REAL WebSocket dispatch adapter, the
 * same `chat.permission-response` → `runtime.resolveToolApproval` chain a
 * browser drives. Its runtime gateway forwards to this rig's approval registry,
 * so the bridge receives exactly the decision the UI sent — and a `scope`
 * dropped in the adapter reds the always-allow arm.
 */
async function resolveViaBrowser(
  services: ReturnType<typeof createApprovalRequestsService>,
  decision: Frame & { requestId: string },
): Promise<void> {
  const socket = new EventEmitter() as EventEmitter & {
    readyState: number;
    send(data: string): void;
  };
  socket.readyState = 1;
  socket.send = () => undefined;
  handleChatConnection(
    socket as never,
    { user: { id: 7 } } as never,
    {
      runtime: { resolveToolApproval: services.resolveToolApproval },
      control: {
        send: async () => ({ ok: true }),
        abort: async () => ({ ok: true }),
        cancelQueued: async () => 'withdrawn',
      },
    } as never,
  );
  const listener = socket.listeners('message')[0] as unknown as (raw: string) => Promise<void>;
  await listener(JSON.stringify({ type: 'chat.permission-response', ...decision }));
  socket.emit('close');
  connectedClients.delete(socket as never);
}

/** The measured 2.190.0 request body for a Bash tool call, options included. */const measuredPermissionRequest = {
  sessionId: 'acp-session-1',
  toolCall: {
    sessionUpdate: 'tool_call',
    toolCallId: 'call_measured_1',
    rawInput: { command: 'echo cap-ok', description: 'Print cap-ok marker' },
    _meta: { 'codebuddy.ai/toolName': 'Bash' },
  },
  options: [
    { kind: 'allow_always', name: 'Always Allow', optionId: 'allow_always' },
    { kind: 'allow_once', name: 'Allow', optionId: 'allow' },
    { kind: 'reject_once', name: 'Reject', optionId: 'reject' },
  ],
};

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

const appSessionId = 'codebuddy-m3-session';
const markerPath = (sandbox: Rig['sandbox']): string =>
  path.join(sandbox.dir, 'codebuddy-tool-marker.txt');

/**
 * One fake-backed driver with an isolated approval registry and a controllable
 * browser count. `connected` is what the bridge reads when the agent asks; 0 is
 * the unattended arm. The registry is per-rig so one arm cannot settle another.
 */
async function createRig(options: {
  approvalTimeoutMs?: number;
  autoAllowViewImage?: boolean;
  maxRecordedResolutions?: number;
  /**
   * Point the bridge at the process-wide approval registry instead of an
   * isolated one. This is the production composition: the real provider facets
   * the `chat.subscribe` fan-out reads (`claude`, `codex`, `dsh`) all reach
   * THIS registry, which is what makes the duplicate-request regression
   * reproducible end to end. Isolated arms leave it false so one arm cannot
   * settle another.
   */
  useSharedApprovalRegistry?: boolean;
} = {}): Promise<Rig> {
  const sandbox = await createFakeCodebuddySandbox({ authenticated: true });
  const services = options.useSharedApprovalRegistry
    ? sharedApprovalRequests
    : createApprovalRequestsService();
  const state = { connected: 1 };
  const written: string[] = [];
  const inbound: string[] = [];
  const driver = new CodebuddyHostDriver({
    launch: { command: sandbox.executable, args: ['--acp'], cwd: sandbox.dir, env: sandbox.env },
    interruptGraceMs: 500,
    createConnection: (launch) => new CodebuddyAcpConnection({
      launch,
      // Records every byte the driver writes and every byte the agent sends:
      // the initialize capabilities, the exact optionId echoed back and the
      // request options it answers are all read from these two logs.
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
      ...(options.approvalTimeoutMs !== undefined ? { approvalTimeoutMs: options.approvalTimeoutMs } : {}),
      ...(options.autoAllowViewImage !== undefined ? { autoAllowViewImage: options.autoAllowViewImage } : {}),
      ...(options.maxRecordedResolutions !== undefined
        ? { maxRecordedResolutions: options.maxRecordedResolutions }
        : {}),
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

// These arms exist to exercise the approval path, so each turn states the
// asking mode explicitly: a resident turn that carries no mode now defaults to
// `bypassPermissions` (nobody is attached to answer), which would correctly
// skip every request this file is about.
const turn = (text: string, cwd: string) => ({
  command: text,
  options: { cwd, permissionMode: 'default' },
});

/** Parses the frames the driver wrote to the child's stdin. */
const writtenFrames = (written: string[]): WrittenFrame[] =>
  written.map((line) => JSON.parse(line) as WrittenFrame);

/** The one `session/request_permission` frame the agent sent, or null. */
const permissionRequestInbound = (inbound: string[]): WrittenFrame | null =>
  writtenFrames(inbound).find((frame) => frame.method === 'session/request_permission') ?? null;

/** The result frame the driver wrote for one agent request id. */
const replyWritten = (written: string[], id: number | string | undefined): WrittenFrame | null =>
  writtenFrames(written).find((frame) => frame.id === id && frame.result !== undefined) ?? null;

const optionsOf = (frame: WrittenFrame): Array<{ kind?: string; optionId?: string }> =>
  Array.isArray((frame.params as Frame | undefined)?.options)
    ? ((frame.params as Frame).options as Array<{ kind?: string; optionId?: string }>)
    : [];

// ---------------------------
//--------------- (a) WIRE MAPPING: THE THREE MEASURED OPTIONS ------------
test('(a) the three measured options map to request-carried ids, never literals', () => {
  assert.equal(codebuddyPermissionToolName(measuredPermissionRequest), 'Bash');
  assert.equal(codebuddyPermissionToolCallId(measuredPermissionRequest), 'call_measured_1');
  assert.deepEqual(
    codebuddyPermissionInput(measuredPermissionRequest),
    measuredPermissionRequest.toolCall.rawInput,
  );

  // Plain "allow" selects allow_once, never allow_always: the in-place widen is
  // exactly the boundary proposal §2.5 names.
  assert.equal(codebuddyPermissionOptionId(measuredPermissionRequest, 'allow'), 'allow');
  assert.equal(codebuddyPermissionOptionId(measuredPermissionRequest, 'allow_always'), 'allow_always');
  assert.equal(codebuddyPermissionOptionId(measuredPermissionRequest, 'reject'), 'reject');
  assert.deepEqual(buildCodebuddyPermissionResult(measuredPermissionRequest, 'reject'), {
    outcome: { outcome: 'selected', optionId: 'reject' },
  });

  // The negative shape: a build that renames the ids still gets ITS ids back,
  // so an adapter that writes 'allow'/'reject' literals fails this arm.
  const renamed = {
    toolCall: measuredPermissionRequest.toolCall,
    options: [
      { kind: 'allow_always', name: 'Always', optionId: 'yes-always' },
      { kind: 'allow_once', name: 'Yes', optionId: 'yes' },
      { kind: 'reject_once', name: 'No', optionId: 'no' },
    ],
  };
  assert.equal(codebuddyPermissionOptionId(renamed, 'allow'), 'yes');
  assert.equal(codebuddyPermissionOptionId(renamed, 'allow_always'), 'yes-always');
  assert.equal(codebuddyPermissionOptionId(renamed, 'reject'), 'no');
  assert.deepEqual(buildCodebuddyPermissionResult(renamed, 'allow'), {
    outcome: { outcome: 'selected', optionId: 'yes' },
  });

  // No option this bridge can select is ACP's cancelled outcome, not a made-up id.
  assert.deepEqual(buildCodebuddyPermissionResult({ options: [] }, 'reject'), {
    outcome: { outcome: 'cancelled' },
  });
  assert.equal(codebuddyPermissionToolName({}), 'codebuddy_tool');
});

// ---------------------------
//--------------- (b) INITIALIZE: NO terminal/fs DELEGATION ------------
test('(b) initialize advertises an empty clientCapabilities and no terminal or fs', async () => {
  const rig = await createRig();
  try {
    const initialize = writtenFrames(rig.written).find((frame) => frame.method === 'initialize');
    assert.ok(initialize, 'startHost must complete the initialize handshake');
    const capabilities = (initialize.params as Frame).clientCapabilities as Frame;
    assert.deepEqual(capabilities, {}, 'the measured default arm declares no delegation');
    assert.equal('terminal' in capabilities, false, 'terminal must not be declared');
    assert.equal('fs' in capabilities, false, 'fs must not be declared');
  } finally {
    await rig.dispose();
  }
});

// ---------------------------
//--------------- (c) ALLOW: THE TOOL REALLY RUNS ------------
test('(c) allowing runs the tool, echoes the request optionId, and ends the turn', async () => {
  const rig = await createRig();
  try {
    rmSync(markerPath(rig.sandbox), { force: true });
    const run = rig.driver.run(
      appSessionId,
      turn('Run exactly this bash command: echo FAKE_CODEBUDDY_TOOL_MARKER', rig.sandbox.dir),
      rig.writer,
      createContext(),
    );
    await waitFor(() => permissionFrame(rig.writer) !== null, 'the permission card');

    const frame = permissionFrame(rig.writer)!;
    const requestId = frame.requestId as string;
    assert.ok(requestId, 'the card must carry the request id the client answers');
    assert.equal(frame.provider, 'codebuddy');
    assert.equal(frame.toolName, 'Bash');
    assert.equal(rig.services.getPendingApprovalsForSession(appSessionId).length, 1);

    rig.services.resolveToolApproval(requestId, { allow: true });
    await run;

    // The tool executed on the agent side: the marker file is the proof, not
    // the fact that an "allow" frame was received.
    assert.ok(existsSync(markerPath(rig.sandbox)), 'an allowed tool must actually execute');

    // The reply echoes the option id THE REQUEST GAVE for allow_once.
    const request = permissionRequestInbound(rig.inbound);
    assert.ok(request, 'the agent must have asked for permission');
    const allowOption = optionsOf(request).find((option) => option.kind === 'allow_once');
    const reply = replyWritten(rig.written, request.id);
    assert.ok(reply, 'the driver must answer the agent request');
    assert.equal(
      ((reply.result as Frame).outcome as Frame).optionId,
      allowOption?.optionId,
      'the reply optionId must be the request-carried id verbatim',
    );

    const toolResult = framesOfKind(rig.writer, 'tool_result');
    assert.equal(toolResult.length, 1);
    assert.equal(toolResult[0].isError, false);
    assert.match(String(toolResult[0].content), /FAKE_CODEBUDDY_TOOL_MARKER/);

    const resolved = rig.driver.permissions.resolvedFor(appSessionId);
    assert.equal(resolved.length, 1);
    assert.equal(resolved[0].action, 'allow');
    assert.equal(resolved[0].decidedBy, 'client');
    assert.equal(rig.driver.readSession(appSessionId).lastStopReason, 'end_turn');
    assert.equal(rig.services.getPendingApprovalsForSession(appSessionId).length, 0);
    assert.equal(framesOfKind(rig.writer, 'permission_resolved').length, 1);
  } finally {
    await rig.dispose();
  }
});

// ---------------------------
//--------------- (c2) ALWAYS ALLOW: SESSION GRANT, SECOND CALL UNPROMPTED ------------
test('(c2) scope always selects allow_always and the next same-tool call is not prompted', async () => {
  const rig = await createRig();
  try {
    rmSync(markerPath(rig.sandbox), { force: true });
    const first = rig.driver.run(
      appSessionId,
      turn('Run exactly this bash command: echo FAKE_CODEBUDDY_TOOL_MARKER', rig.sandbox.dir),
      rig.writer,
      createContext(),
    );
    await waitFor(() => permissionFrame(rig.writer) !== null, 'the first permission card');
    const frame = permissionFrame(rig.writer)!;
    await resolveViaBrowser(rig.services, { requestId: frame.requestId as string, allow: true, scope: 'always' });
    await first;

    assert.ok(existsSync(markerPath(rig.sandbox)), 'the first allowed tool must actually execute');
    const request = permissionRequestInbound(rig.inbound);
    assert.ok(request, 'the agent must ask for permission on the first call');
    const alwaysOption = optionsOf(request).find((option) => option.kind === 'allow_always');
    const reply = replyWritten(rig.written, request.id);
    assert.equal(
      ((reply?.result as Frame | undefined)?.outcome as Frame | undefined)?.optionId,
      alwaysOption?.optionId,
      'scope:"always" must select the request-carried allow_always option id',
    );
    const resolved = rig.driver.permissions.resolvedFor(appSessionId);
    assert.equal(resolved.length, 1);
    assert.equal(resolved[0].action, 'allow_always', 'the bridge records the persistent grant, not plain allow');

    // Same session, same tool: the grant means the agent must not ask again, and
    // the second command must really run rather than the turn merely completing.
    rmSync(markerPath(rig.sandbox), { force: true });
    const secondWriter = createWriter();
    await rig.driver.run(
      appSessionId,
      turn('Run exactly this bash command: echo FAKE_CODEBUDDY_TOOL_MARKER', rig.sandbox.dir),
      secondWriter,
      createContext(),
    );
    const prompts = writtenFrames(rig.inbound).filter((entry) => entry.method === 'session/request_permission');
    assert.equal(prompts.length, 1, 'the second same-tool call must not emit a second permission request');
    assert.equal(permissionFrame(secondWriter), null, 'the second turn must show no approval card');
    assert.ok(existsSync(markerPath(rig.sandbox)), 'the second same-tool call must actually execute');
  } finally {
    await rig.dispose();
  }
});

// ---------------------------
//--------------- (d) REJECT: NO TOOL RUN, TURN ENDS, REJECTED ≠ CANCELLED ------------
test('(d) rejecting leaves the tool unexecuted, ends the turn, and is not a cancel', async () => {
  const rig = await createRig();
  try {
    rmSync(markerPath(rig.sandbox), { force: true });
    const run = rig.driver.run(
      appSessionId,
      turn('Run exactly this bash command: echo FAKE_CODEBUDDY_TOOL_MARKER', rig.sandbox.dir),
      rig.writer,
      createContext(),
    );
    await waitFor(() => permissionFrame(rig.writer) !== null, 'the permission card');
    const frame = permissionFrame(rig.writer)!;
    rig.services.resolveToolApproval(frame.requestId as string, { allow: false });
    await run;

    assert.equal(existsSync(markerPath(rig.sandbox)), false, 'a rejected tool must not execute');
    assert.equal(rig.driver.readSession(appSessionId).lastStopReason, 'cancelled');
    assert.equal(
      rig.driver.readSession(appSessionId).lastOutcome,
      'PERMISSION_DENIED',
      'a user reject is the measured PERMISSION_DENIED, not CANCELLED',
    );

    const resolved = rig.driver.permissions.resolvedFor(appSessionId);
    assert.equal(resolved.length, 1);
    assert.equal(resolved[0].action, 'reject');
    assert.equal(resolved[0].decidedBy, 'client');

    // The denial is rendered as the failed tool row it is, keyed by the request's tool call.
    const denials = framesOfKind(rig.writer, 'tool_result').filter((row) => row.isError === true);
    assert.equal(denials.length, 1, 'the rejected tool owes one failed result row');
    assert.match(String(denials[0].content), /Permission denied for tool: Bash/);
    assert.equal(denials[0].toolId, resolved[0].toolCallId);

    // The measured leak: the NEXT turn answers fully but says CANCELLED. It must
    // render its body and must NOT gain a denial row of its own.
    const nextWriter = createWriter();
    await rig.driver.run(appSessionId, turn('Reply with only the word AFTER', rig.sandbox.dir), nextWriter, createContext());
    const next = rig.driver.readSession(appSessionId);
    assert.equal(next.lastStopReason, 'cancelled');
    assert.equal(next.lastOutcome, 'CANCELLED', 'the leaked turn is a different state from the reject');
    const body = framesOfKind(nextWriter, 'stream_delta').map((chunk) => String(chunk.content)).join('');
    assert.equal(body, 'AFTER', 'a CANCELLED turn still carries its complete body');
    assert.equal(
      framesOfKind(nextWriter, 'tool_result').filter((row) => row.isError === true).length,
      0,
      'a CANCELLED turn owes no permission-denied row',
    );
  } finally {
    await rig.dispose();
  }
});

// ---------------------------
//--------------- (e) UNATTENDED: REJECTED IN WELL UNDER 5 s, PROCESS ALIVE ------------
test('(e) with no browser the request is rejected at once and the process survives', async () => {
  const rig = await createRig();
  try {
    rig.state.connected = 0;
    const startedAt = Date.now();
    await Promise.race([
      rig.driver.run(
        appSessionId,
        turn('Run exactly this bash command: echo FAKE_CODEBUDDY_TOOL_MARKER', rig.sandbox.dir),
        rig.writer,
        createContext(),
      ),
      wait(5_000).then(() => {
        throw new Error('an unattended permission request parked the turn beyond 5 s');
      }),
    ]);
    assert.ok(Date.now() - startedAt < 5_000, 'the rejection must arrive within the 5 s wall');

    assert.equal(permissionFrame(rig.writer), null, 'an unattended request must not draw a card');
    assert.equal(rig.driver.permissions.allPending().length, 0);
    assert.equal(rig.services.getPendingApprovalsForSession(appSessionId).length, 0);

    const resolved = rig.driver.permissions.resolvedFor(appSessionId);
    assert.equal(resolved.length, 1);
    assert.equal(resolved[0].action, 'reject');
    assert.equal(resolved[0].decidedBy, 'unattended');
    assert.equal(rig.driver.readSession(appSessionId).lastOutcome, 'PERMISSION_DENIED');

    const notifications = rig.driver.permissions.notificationsFor(appSessionId);
    assert.ok(notifications.some((event) => event.code === 'permission.unattended_refused'));

    // The process is still there: the next turn renders its body (it carries the
    // measured CANCELLED leak) and the one after it completes normally.
    const pid = rig.driver.readSession(appSessionId).pid;
    assert.ok(pid, 'the host must own a live process');
    process.kill(pid, 0);
    const nextWriter = createWriter();
    await rig.driver.run(appSessionId, turn('Reply with only the word ALIVE', rig.sandbox.dir), nextWriter, createContext());
    assert.equal(rig.driver.readSession(appSessionId).lastOutcome, 'CANCELLED');
    assert.equal(
      framesOfKind(nextWriter, 'stream_delta').map((chunk) => chunk.content).join(''),
      'ALIVE',
    );

    const cleanWriter = createWriter();
    await rig.driver.run(appSessionId, turn('Reply with only the word CLEAN', rig.sandbox.dir), cleanWriter, createContext());
    assert.equal(rig.driver.readSession(appSessionId).lastStopReason, 'end_turn');
    assert.equal(
      framesOfKind(cleanWriter, 'stream_delta').map((chunk) => chunk.content).join(''),
      'CLEAN',
    );
  } finally {
    await rig.dispose();
  }
});

// ---------------------------
//--------------- (f) NO USER TURN IS UNATTENDED TOO ------------
test('(f) a turn with no writer rejects instead of parking the agent', async () => {
  const rig = await createRig();
  try {
    rig.state.connected = 1; // a browser is connected, but this turn has no writer
    await rig.driver.submit(rig.host, appSessionId, turn('Run exactly this bash command: echo FAKE_CODEBUDDY_TOOL_MARKER', rig.sandbox.dir));

    const resolved = rig.driver.permissions.resolvedFor(appSessionId);
    assert.equal(resolved.length, 1);
    assert.equal(resolved[0].decidedBy, 'unattended');
    assert.equal(resolved[0].action, 'reject');
    assert.equal(rig.driver.permissions.allPending().length, 0);
    assert.equal(rig.driver.readSession(appSessionId).lastOutcome, 'PERMISSION_DENIED');
  } finally {
    await rig.dispose();
  }
});

// ---------------------------
//--------------- (g) CONNECTED BUT SILENT TIMES OUT AS A REJECT ------------
test('(g) a connected client that never answers times out as a reject', async () => {
  const rig = await createRig({ approvalTimeoutMs: 120 });
  try {
    await rig.driver.run(
      appSessionId,
      turn('Run exactly this bash command: echo FAKE_CODEBUDDY_TOOL_MARKER', rig.sandbox.dir),
      rig.writer,
      createContext(),
    );
    assert.ok(permissionFrame(rig.writer), 'a connected client is asked');
    const resolved = rig.driver.permissions.resolvedFor(appSessionId);
    assert.equal(resolved.length, 1);
    assert.equal(resolved[0].action, 'reject');
    assert.equal(resolved[0].decidedBy, 'timeout');
    assert.equal(rig.services.getPendingApprovalsForSession(appSessionId).length, 0);
    assert.equal(rig.driver.readSession(appSessionId).lastStopReason, 'cancelled');
  } finally {
    await rig.dispose();
  }
});

// ---------------------------
//--------------- (h) VIEWIMAGE POLICY ON: AUTO-ALLOWED AND AUDITED ------------
test('(h) ViewImage auto-allow lets the image turn through and records who allowed it', async () => {
  const rig = await createRig({ autoAllowViewImage: true });
  try {
    rig.state.connected = 0; // nobody could answer; the policy is what lets it through
    await rig.driver.run(
      appSessionId,
      turn('Read the attached image: FAKE_CODEBUDDY_IMAGE', rig.sandbox.dir),
      rig.writer,
      createContext(),
    );

    assert.equal(permissionFrame(rig.writer), null, 'the policy answers without drawing a card');
    const resolved = rig.driver.permissions.resolvedFor(appSessionId);
    assert.equal(resolved.length, 1);
    assert.equal(resolved[0].toolName, 'ViewImage');
    assert.equal(resolved[0].action, 'allow');
    assert.equal(resolved[0].decidedBy, 'view_image_policy');
    assert.equal(rig.driver.readSession(appSessionId).lastStopReason, 'end_turn');
    assert.equal(
      framesOfKind(rig.writer, 'stream_delta').map((chunk) => chunk.content).join(''),
      'RED',
      'the image round must actually run after the policy allows ViewImage',
    );

    const audited = rig.driver.permissions
      .notificationsFor(appSessionId)
      .find((event) => event.code === 'permission.view_image_auto_allowed');
    assert.ok(audited, 'an auto-allowed ViewImage must leave an audit event');
    assert.equal((audited?.meta as Frame | undefined)?.toolName, 'ViewImage');
  } finally {
    await rig.dispose();
  }
});

// ---------------------------
//--------------- (j) VIEWIMAGE POLICY OFF + A BROWSER: THE CLIENT CARD DECIDES ------------
test('(j) with the ViewImage policy off and a browser connected the request draws a card', async () => {
  const rig = await createRig({ autoAllowViewImage: false });
  try {
    rig.state.connected = 1; // somebody is watching, so the ordinary card path runs
    const run = rig.driver.run(
      appSessionId,
      turn('Read the attached image: FAKE_CODEBUDDY_IMAGE', rig.sandbox.dir),
      rig.writer,
      createContext(),
    );
    await waitFor(() => permissionFrame(rig.writer) !== null, 'the ViewImage card');

    const frame = permissionFrame(rig.writer)!;
    assert.equal(frame.toolName, 'ViewImage');
    assert.equal(rig.driver.permissions.allPending().length, 1);

    // The policy is off, so it must not have recorded an auto-allow.
    const audited = rig.driver.permissions
      .notificationsFor(appSessionId)
      .find((event) => event.code === 'permission.view_image_auto_allowed');
    assert.equal(audited, undefined, 'a policy-off request must not be audited as auto-allowed');

    rig.services.resolveToolApproval(frame.requestId as string, { allow: true });
    await run;

    const resolved = rig.driver.permissions.resolvedFor(appSessionId);
    assert.equal(resolved.length, 1);
    assert.equal(resolved[0].toolName, 'ViewImage');
    assert.equal(resolved[0].action, 'allow');
    assert.equal(resolved[0].decidedBy, 'client', 'the browser, not the policy, allowed the read');
    assert.equal(rig.driver.readSession(appSessionId).lastStopReason, 'end_turn');
    assert.equal(
      framesOfKind(rig.writer, 'stream_delta').map((chunk) => chunk.content).join(''),
      'RED',
      'the image turn must run after the client allowed ViewImage',
    );
  } finally {
    await rig.dispose();
  }
});

// ---------------------------
//--------------- (k) bypassPermissions ASKS NOTHING ------------
test('(k) a bypassPermissions image turn never sends a ViewImage request', async () => {
  const rig = await createRig({ autoAllowViewImage: true });
  try {
    // A browser is connected, so "nobody could answer" cannot be what skips the
    // request: the mode itself is the reason.
    rig.state.connected = 1;
    await rig.driver.run(
      appSessionId,
      {
        command: 'Read the attached image: FAKE_CODEBUDDY_IMAGE',
        options: { cwd: rig.sandbox.dir, permissionMode: 'bypassPermissions' },
      },
      rig.writer,
      createContext(),
    );

    assert.equal(
      permissionRequestInbound(rig.inbound),
      null,
      'bypassPermissions must not ask for ViewImage at all',
    );
    assert.equal(permissionFrame(rig.writer), null, 'no approval card is drawn');
    assert.equal(rig.driver.permissions.resolvedFor(appSessionId).length, 0);
    assert.equal(
      framesOfKind(rig.writer, 'stream_delta').map((chunk) => chunk.content).join(''),
      'RED',
    );
    assert.equal(rig.driver.readSession(appSessionId).lastStopReason, 'end_turn');
  } finally {
    await rig.dispose();
  }
});

// ---------------------------
//--------------- (i) VIEWIMAGE POLICY OFF: NO AUTO RECORD ------------
test('(i) with the ViewImage policy off the request follows the unattended path', async () => {
  const rig = await createRig({ autoAllowViewImage: false });
  try {
    rig.state.connected = 0;
    await rig.driver.run(
      appSessionId,
      turn('Read the attached image: FAKE_CODEBUDDY_IMAGE', rig.sandbox.dir),
      rig.writer,
      createContext(),
    );

    const audited = rig.driver.permissions
      .notificationsFor(appSessionId)
      .find((event) => event.code === 'permission.view_image_auto_allowed');
    assert.equal(audited, undefined, 'the policy must not record an auto-allow when it is off');
    const resolved = rig.driver.permissions.resolvedFor(appSessionId);
    assert.equal(resolved.length, 1);
    assert.equal(resolved[0].toolName, 'ViewImage');
    assert.equal(resolved[0].action, 'reject');
    assert.equal(resolved[0].decidedBy, 'unattended');
    assert.equal(rig.driver.readSession(appSessionId).lastOutcome, 'PERMISSION_DENIED');
  } finally {
    await rig.dispose();
  }
});

// ---------------------------
//--------------- (l) DIGEST: PENDING ZERO AND EACH decidedBy CHANNEL ------------
test('(l) one session reports pending zero and an exact decidedBy distribution', async () => {
  // The timeout arm needs a real bounded wait; the client arm answers in a few
  // milliseconds, so one shared 1 s ceiling leaves plenty of headroom.
  const rig = await createRig({ approvalTimeoutMs: 1_000 });
  const bashTurn = (): ReturnType<typeof turn> =>
    turn('Run exactly this bash command: echo FAKE_CODEBUDDY_TOOL_MARKER', rig.sandbox.dir);
  try {
    // Channel 1 — client allow. A live card means the digest's pending count is
    // live too, not a settled-total in disguise.
    const allowWriter = createWriter();
    const allowRun = rig.driver.run(appSessionId, bashTurn(), allowWriter, createContext());
    await waitFor(() => framesOfKind(allowWriter, 'permission_request').length > 0, 'the client-allow card');
    const whilePending = rig.driver.permissions.approvalDigestFor(appSessionId);
    assert.equal(whilePending.pending, 1, 'a card on screen is one pending request');
    assert.equal(whilePending.decidedBy.client, 0, 'an unanswered card is not a client decision');
    rig.services.resolveToolApproval(
      framesOfKind(allowWriter, 'permission_request')[0].requestId as string,
      { allow: true },
    );
    await allowRun;

    // Channel 2 — nobody can answer: rejected synchronously and recorded.
    rig.state.connected = 0;
    await rig.driver.run(appSessionId, bashTurn(), createWriter(), createContext());

    // Channel 3 — a connected client stays silent: the bounded wait times out.
    rig.state.connected = 1;
    const timeoutWriter = createWriter();
    await rig.driver.run(appSessionId, bashTurn(), timeoutWriter, createContext());
    assert.equal(
      rig.driver.permissions.resolvedFor(appSessionId).at(-1)?.decidedBy,
      'timeout',
      'a silent connected client must settle as timeout, not client',
    );

    // Channel 4 — the session settles while a card is still open (a closed
    // session/cancelled wait).
    const cancelledWriter = createWriter();
    const cancelledRun = rig.driver.run(appSessionId, bashTurn(), cancelledWriter, createContext());
    await waitFor(
      () => framesOfKind(cancelledWriter, 'permission_request').length > 0,
      'the card the close will cancel',
    );
    await rig.driver.permissions.settleSession(appSessionId);
    await cancelledRun;

    const digest = rig.driver.permissions.approvalDigestFor(appSessionId);
    assert.equal(digest.sessionId, appSessionId);
    assert.equal(digest.provider, 'codebuddy');
    assert.equal(digest.pending, 0, 'the turn is over, so nothing is left pending');
    assert.equal(digest.decided, 4);
    assert.deepEqual(digest.decidedBy, {
      client: 1,
      unattended: 1,
      timeout: 1,
      cancelled: 1,
      view_image_policy: 0,
    });
    assert.ok(
      typeof digest.lastDecidedAt === 'number' && digest.lastDecidedAt > 0,
      'the newest settlement is reported',
    );
    assert.ok(
      Number.isInteger(digest.retainedLimit) && digest.retainedLimit >= digest.decided,
      'the digest states the bound its counts describe',
    );
    assert.equal(rig.driver.permissions.pendingFor(appSessionId).length, 0);
    assert.equal(rig.services.getPendingApprovalsForSession(appSessionId).length, 0);
  } finally {
    await rig.dispose();
  }
});

// ---------------------------
//--------------- (m) DIGEST: PER-SESSION ISOLATION AND view_image_policy ------------
test('(m) digests do not mix sessions and view_image_policy is its own channel', async () => {
  const rig = await createRig({ autoAllowViewImage: true });
  const otherSessionId = 'codebuddy-m3-session-other';
  const otherHost = createHost(otherSessionId);
  try {
    // Session A first: the driver's single `host` slot is only reassigned when
    // the second host starts, so A's turn runs while A still owns it.
    rig.state.connected = 0;
    await rig.driver.run(
      appSessionId,
      turn('Read the attached image: FAKE_CODEBUDDY_IMAGE', rig.sandbox.dir),
      rig.writer,
      createContext(),
    );

    await rig.driver.startHost(otherHost, createSink());
    await rig.driver.bind(otherHost, [...otherHost.bindings.values()][0]);

    // Session B: an ordinary client decision. The same bridge serves both.
    rig.state.connected = 1;
    const writerB = createWriter();
    const runB = rig.driver.run(
      otherSessionId,
      turn('Run exactly this bash command: echo FAKE_CODEBUDDY_TOOL_MARKER', rig.sandbox.dir),
      writerB,
      createContext(),
    );
    await waitFor(
      () => framesOfKind(writerB, 'permission_request').length > 0,
      'session B card',
    );
    rig.services.resolveToolApproval(
      framesOfKind(writerB, 'permission_request')[0].requestId as string,
      { allow: true },
    );
    await runB;

    const digestA = rig.driver.permissions.approvalDigestFor(appSessionId);
    const digestB = rig.driver.permissions.approvalDigestFor(otherSessionId);
    assert.equal(digestA.decided, 1);
    assert.deepEqual(digestA.decidedBy, {
      client: 0,
      unattended: 0,
      timeout: 0,
      cancelled: 0,
      view_image_policy: 1,
    }, 'a policy auto-allow must not be counted as a client decision');
    assert.equal(digestB.decided, 1);
    assert.deepEqual(digestB.decidedBy, {
      client: 1,
      unattended: 0,
      timeout: 0,
      cancelled: 0,
      view_image_policy: 0,
    }, "the other session's decision must not leak into A's counts");

    assert.deepEqual(
      rig.driver.permissions.approvalDigests().map((digest) => digest.sessionId),
      [appSessionId, otherSessionId].sort(),
      'every session with approval activity is listed once, sorted',
    );

    const unseen = rig.driver.permissions.approvalDigestFor('never-asked-session');
    assert.equal(unseen.pending, 0);
    assert.equal(unseen.decided, 0);
    assert.deepEqual(unseen.decidedBy, {
      client: 0,
      unattended: 0,
      timeout: 0,
      cancelled: 0,
      view_image_policy: 0,
    }, 'a quiet session reads zeros rather than an error');
  } finally {
    await rig.driver.closeHost(otherHost, 'user').catch(() => undefined);
    await rig.dispose();
  }
});

// ---------------------------
//--------------- (n) DIGEST: THE RETAINED WINDOW IS BOUNDED ------------
test('(n) the retained decision window stops growing at its configured capacity', async () => {
  // Two slots prove the bound cheaply; the default (50) has the same shape.
  const rig = await createRig({ maxRecordedResolutions: 2 });
  try {
    for (let index = 0; index < 3; index += 1) {
      const writer = createWriter();
      const run = rig.driver.run(
        appSessionId,
        turn('Run exactly this bash command: echo FAKE_CODEBUDDY_TOOL_MARKER', rig.sandbox.dir),
        writer,
        createContext(),
      );
      await waitFor(
        () => framesOfKind(writer, 'permission_request').length > 0,
        `card ${index + 1}`,
      );
      rig.services.resolveToolApproval(
        framesOfKind(writer, 'permission_request')[0].requestId as string,
        { allow: true },
      );
      await run;
    }

    const digest = rig.driver.permissions.approvalDigestFor(appSessionId);
    assert.equal(digest.retainedLimit, 2);
    assert.equal(digest.decided, 2, 'the third settlement evicts the oldest instead of growing the window');
    assert.deepEqual(digest.decidedBy, {
      client: 2,
      unattended: 0,
      timeout: 0,
      cancelled: 0,
      view_image_policy: 0,
    });
    assert.equal(rig.driver.permissions.resolvedFor(appSessionId).length, 2);
  } finally {
    await rig.dispose();
  }
});

// ---------------------------
//--------------- (o) SUBSCRIBE: ONE LIVE REQUEST, ONE ACK RECORD ------------
/**
 * A socket the real chat gateway can drive and whose outbound frames can be
 * read. Structured like the gateway's own run-registry harness: an
 * `EventEmitter` with the `ws` surface plus a recording `send`.
 */
function createGatewaySocket(): EventEmitter & {
  readyState: number;
  frames: Frame[];
  send: (data: string) => void;
} {
  const socket = new EventEmitter() as EventEmitter & {
    readyState: number;
    frames: Frame[];
    send: (data: string) => void;
  };
  socket.readyState = 1;
  socket.frames = [];
  socket.send = (data: string) => socket.frames.push(JSON.parse(data) as Frame);
  return socket;
}

test('(o) chat.subscribe reports one live CodeBuddy request once across the shared registry fan-out', async () => {
  // Premise: the registries the shipped fan-out reads really do share one
  // reader for Claude and Codex, while DSH reaches the same registry through a
  // wrapper (a different function object). Without this shape the regression
  // this arm guards cannot occur.
  const facets = providerRegistry.listProviders()
    .map((provider) => provider.runtime.permissions?.listPending)
    .filter((reader): reader is NonNullable<typeof reader> => typeof reader === 'function');
  const claudeFacet = providerRegistry.resolveProvider('claude').runtime.permissions?.listPending;
  const codexFacet = providerRegistry.resolveProvider('codex').runtime.permissions?.listPending;
  const dshFacet = providerRegistry.resolveProvider('dsh').runtime.permissions?.listPending;
  assert.equal(claudeFacet, codexFacet, 'Claude and Codex must read the same shared registry function');
  assert.notEqual(dshFacet, claudeFacet, 'DSH must reach the registry through a wrapper');
  assert.ok(facets.length >= 2);

  // The shared registry IS the production composition: the CodeBuddy bridge
  // arms it and the real provider facets read it. That is exactly what makes
  // the same id arrive from two readers.
  const rig = await createRig({ useSharedApprovalRegistry: true });
  const socket = createGatewaySocket();
  let run: Promise<unknown> | null = null;
  let requestId: string | null = null;
  try {
    run = rig.driver.run(
      appSessionId,
      turn('Run exactly this bash command: echo FAKE_CODEBUDDY_TOOL_MARKER', rig.sandbox.dir),
      rig.writer,
      createContext(),
    );
    await waitFor(() => permissionFrame(rig.writer) !== null, 'the permission card');
    requestId = permissionFrame(rig.writer)!.requestId as string;
    assert.ok(requestId, 'the live request must carry an id');

    handleChatConnection(
      socket as never,
      { user: { id: 7 } } as never,
      {
        // The real dispatcher: its fan-out is the code under test.
        runtime: createProviderRuntimeService(),
        sessionHostManager: { attachViewer: () => {} } as never,
      },
    );
    const handleMessage = socket.listeners('message')[0] as (raw: string) => Promise<void>;
    await handleMessage(JSON.stringify({ type: 'chat.subscribe', sessions: [{ sessionId: appSessionId }] }));

    const ack = socket.frames.find((frame) => frame.kind === 'chat_subscribed');
    assert.ok(ack, 'chat.subscribe must be acknowledged');
    const pending = (ack.pendingPermissions ?? []) as Array<{ requestId?: string }>;
    assert.deepEqual(
      pending.map((request) => request.requestId),
      [requestId],
      'one pending id must be reported once, not once per provider that read the shared registry',
    );

    // A duplicated card is what submitted the same id twice. The server must
    // settle the id once and leave nothing pending.
    await handleMessage(JSON.stringify({ type: 'chat.permission-response', requestId, allow: true }));
    await handleMessage(JSON.stringify({ type: 'chat.permission-response', requestId, allow: true }));
    await run;

    assert.deepEqual(rig.services.getPendingApprovalsForSession(appSessionId), [], 'no pending request may survive the submit');
    assert.equal(
      rig.driver.permissions.resolvedFor(appSessionId).filter((entry) => entry.requestId === requestId).length,
      1,
      'the request must be settled exactly once',
    );
    assert.equal(
      rig.driver.permissions.approvalDigestFor(appSessionId).decided,
      1,
      'a duplicate submission must not be counted as a second decision',
    );
  } finally {
    // A failed assertion must not leave the turn parked: settle it, then wait
    // for the run so `dispose` cannot race an in-flight host read.
    if (requestId) {
      rig.services.resolveToolApproval(requestId, { allow: false });
    }
    await run?.catch(() => undefined);
    connectedClients.delete(socket as never);
    chatRunRegistry.clearAll();
    socket.emit('close');
    await rig.dispose();
  }
});

test('(p) the subscribe fan-out keeps the first record of a repeated id and preserves order', () => {
  const first = { requestId: 'shared-request', toolName: 'FirstTool', input: { question: 'Which?' } };
  const second = { requestId: 'second-request', toolName: 'SecondTool', input: { command: 'pwd' } };
  // Same id, different fields: a wrapper reader's copy must not replace the
  // record the direct reader already contributed, nor move it.
  const repeated = { requestId: 'shared-request', toolName: 'WrapperTool', input: { command: 'echo' } };
  const directReader = () => [first, second];
  const wrapperReader = () => [repeated];
  const service = createProviderRuntimeService({
    listProviders: () => [
      { id: 'claude', runtime: { permissions: { resolve() {}, listPending: directReader } } },
      { id: 'codex', runtime: { permissions: { resolve() {}, listPending: directReader } } },
      { id: 'dsh', runtime: { permissions: { resolve() {}, listPending: wrapperReader } } },
    ],
  } as never);

  assert.deepEqual(
    service.getPendingApprovalsForSession('session-1'),
    [first, second],
    'the first record of a repeated id wins and the distinct ids keep their original positions',
  );
});
