/**
 * agy provider M3 — ACP permission bridge (AC-484).
 *
 * The bridge's job is to place one `session/request_permission` on the SAME
 * client protocol Claude and Codex already speak, and to answer it exactly once:
 *
 *   · allow  -> `{outcome:{outcome:'selected',optionId:'allow'}}`, the tool runs;
 *   · deny   -> the deny option, the tool does not run, the turn still ends;
 *   · nobody can answer (no writer / no connected browser) -> deny at once, with
 *     an `unattended_refused` notification and NO pending approval left behind;
 *   · connected but silent -> the bounded wait times out as a deny, never a hang;
 *   · a repeated request frame is the same question, not a second card.
 *
 * agy is resident-only (A decision, 2026-12-08): the per-run headless arm this
 * file used to pin was removed with the runtime it drove, so the bridge's only
 * lifecycle mode is the measured resident one above.
 *
 * The arms run against the committed fake `agy acp` executable through the
 * product's own spawn path, so the process/stdio framing is the shipped one.
 * The real 1.5.25 readings for the allow and deny arms live in the task's
 * Evidence (a suite must not depend on one user's Google login).
 *
 * Run directly:
 *   npx tsx --tsconfig server/tsconfig.json --test \
 *     server/modules/providers/tests/agy-permission-bridge.test.ts
 */
import assert from 'node:assert/strict';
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

process.env.JWT_SECRET ??= 'agy-permission-bridge-test-secret';
delete process.env.VITE_IS_PLATFORM;

const { AgyHostDriver } = await import('@/modules/providers/list/agy/host/agy-host-driver.provider.js');
const {
  AGY_PERMISSION_OPTION,
  agyPermissionInput,
  agyPermissionOptionId,
  agyPermissionToolCallId,
  agyPermissionToolName,
  buildAgyPermissionResult,
  createAgyPermissionBroker,
} = await import('@/modules/providers/list/agy/acp/agy-acp-permissions.js');
const { createApprovalRequestsService } = await import(
  '@/modules/providers/shared/base/approval-requests.service.js'
);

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

/** A recording sink; only lease churn is observed here. */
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

/** The measured request frame the real 1.5.25 agent sends for `run_command`. */
const measuredPermissionRequest = {
  sessionId: 'acp-session-1',
  toolCall: {
    sessionUpdate: 'tool_call',
    toolCallId: 'call_measured_1',
    name: 'run_command',
    args: { CommandLine: 'echo AGY_M3', WaitMsBeforeAsync: 5000, toolSummary: 'Echo probe command' },
    status: 'pending',
    kind: 'execute',
    title: 'echo AGY_M3',
    rawInput: { CommandLine: 'echo AGY_M3', WaitMsBeforeAsync: 5000, toolSummary: 'Echo probe command' },
  },
  options: [
    { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
    { optionId: 'deny', name: 'Deny', kind: 'reject_once' },
  ],
};

type Rig = {
  driver: InstanceType<typeof AgyHostDriver>;
  host: ProcessHost;
  services: ReturnType<typeof createApprovalRequestsService>;
  state: { connected: number };
  writer: ProviderRuntimeWriter & { frames: Frame[] };
  dispose: () => Promise<void>;
};

const appSessionId = 'agy-m3-session';

/**
 * One fake-backed driver with an isolated approval registry and a controllable
 * browser count.
 *
 * `connected` is the count the broker reads when the agent asks; 0 is the
 * unattended arm. The registry is per-rig, so a pending wait from one arm can
 * never be settled by another.
 */
async function createRig(options: { approvalTimeoutMs?: number } = {}): Promise<Rig> {
  const sandbox = await createFakeAgySandbox();
  const executable = path.join(sandbox.dir, 'bin', 'agy');
  const services = createApprovalRequestsService();
  const state = { connected: 1 };
  const driver = new AgyHostDriver({
    launch: { command: executable, args: ['acp'], cwd: sandbox.dir, env: sandbox.env },
    interruptGraceMs: 500,
    closeRequestMs: 500,
    connectedClientCount: () => state.connected,
    approvalTimeoutMs: options.approvalTimeoutMs,
    approvalRequests: services,
  });
  const host = createHost(appSessionId);
  await driver.startHost(host, createSink());
  await driver.bind(host, [...host.bindings.values()][0]);
  return {
    driver,
    host,
    services,
    state,
    writer: createWriter(),
    dispose: async () => {
      await driver.closeHost(host, 'user');
      await sandbox.dispose();
    },
  };
}

/** The one permission card the writer has been handed, or null. */
const permissionFrame = (writer: { frames: Frame[] }): Frame | null =>
  writer.frames.find((frame) => frame.kind === 'permission_request') ?? null;

const framesOfKind = (writer: { frames: Frame[] }, kind: string): Frame[] =>
  writer.frames.filter((frame) => frame.kind === kind);

const lastToolResult = (writer: { frames: Frame[] }): Frame | null => {
  const results = framesOfKind(writer, 'tool_result');
  return results[results.length - 1] ?? null;
};

const turn = (text: string, permissionMode = 'default') => ({
  command: text,
  options: { cwd: '/workspace/agy-m3', permissionMode },
});

// ---------------------------
//--------------- (a) WIRE MAPPING: THE MEASURED FRAME ------------
test('(a) the measured request maps to toolName/input/options and back to an ACP outcome', () => {
  assert.equal(agyPermissionToolName(measuredPermissionRequest), 'run_command');
  assert.equal(agyPermissionToolCallId(measuredPermissionRequest), 'call_measured_1');
  assert.deepEqual(agyPermissionInput(measuredPermissionRequest), measuredPermissionRequest.toolCall.rawInput);
  assert.equal(agyPermissionOptionId(measuredPermissionRequest, 'allow'), AGY_PERMISSION_OPTION.allow);
  assert.equal(agyPermissionOptionId(measuredPermissionRequest, 'deny'), AGY_PERMISSION_OPTION.deny);
  assert.deepEqual(buildAgyPermissionResult(measuredPermissionRequest, 'allow'), {
    outcome: { outcome: 'selected', optionId: 'allow' },
  });

  // The negative shape: kind is the discriminator when a build renames the ids.
  const renamed = {
    toolCall: measuredPermissionRequest.toolCall,
    options: [
      { optionId: 'yes', name: 'Yes', kind: 'allow_once' },
      { optionId: 'no', name: 'No', kind: 'reject_once' },
    ],
  };
  assert.equal(agyPermissionOptionId(renamed, 'allow'), 'yes');
  assert.equal(agyPermissionOptionId(renamed, 'deny'), 'no');

  // No option this bridge can select is ACP's cancelled outcome, not a made-up option.
  assert.deepEqual(buildAgyPermissionResult({ options: [] }, 'deny'), {
    outcome: { outcome: 'cancelled' },
  });

  // Fallbacks stay honest rather than inventing a tool name.
  assert.equal(agyPermissionToolName({}), 'agy_tool');
  assert.equal(agyPermissionToolName({ toolCall: { title: 'echo hi' } }), 'echo hi');
});

// ---------------------------
//--------------- (b) ALLOW: THE TOOL RUNS ------------
test('(b) allowing the request runs the tool and ends the turn', async () => {
  const rig = await createRig();
  try {
    const run = rig.driver.run(appSessionId, turn('FAKE_AGY_PERMISSION allow arm'), rig.writer, createContext());
    await waitFor(() => permissionFrame(rig.writer) !== null, 'the permission card');

    const frame = permissionFrame(rig.writer)!;
    const requestId = frame.requestId as string;
    assert.ok(requestId, 'the card must carry the request id the client answers');
    assert.equal(frame.provider, 'agy');
    assert.equal(frame.toolName, 'run_command');
    // While the person decides, the shared registry holds exactly this wait.
    assert.equal(rig.services.getPendingApprovalsForSession(appSessionId).length, 1);

    rig.services.resolveToolApproval(requestId, { allow: true });
    await run;

    const resolved = framesOfKind(rig.writer, 'permission_resolved');
    assert.equal(resolved.length, 1, 'the answered card must be withdrawn exactly once');
    assert.equal(resolved[0].requestId, requestId);

    const toolResult = lastToolResult(rig.writer);
    assert.ok(toolResult, 'the tool call must produce a result row');
    assert.equal(toolResult.isError, false);
    assert.match(
      String(toolResult.content),
      /FAKE_AGY_PERMISSION/,
      'the allowed command output must reach the transcript row',
    );
    assert.ok(
      rig.writer.frames.some(
        (candidate) => candidate.kind === 'stream_delta' && candidate.content === 'ALLOWED',
      ),
      'the agent continues with the allow branch',
    );
    assert.equal(rig.driver.readSession(appSessionId).lastStopReason, 'end_turn');
    assert.equal(rig.services.getPendingApprovalsForSession(appSessionId).length, 0);

    const resolutions = rig.driver.permissions.resolvedFor(appSessionId);
    assert.equal(resolutions.length, 1);
    assert.equal(resolutions[0].requestId, requestId);
    assert.equal(resolutions[0].action, 'allow');
    assert.equal(resolutions[0].decidedBy, 'client');
    assert.equal(
      resolutions[0].toolCallId,
      toolResult.toolId,
      'the resolution must name the same tool call as the transcript row',
    );

    console.log(
      `[agy-permission] allow requestId=${requestId} action=allow stop=${rig.driver.readSession(appSessionId).lastStopReason}`,
    );
  } finally {
    await rig.dispose();
  }
});

// ---------------------------
//--------------- (c) DENY: THE TOOL DOES NOT RUN, THE TURN STILL ENDS ------------
test('(c) denying the request leaves the tool unexecuted and the turn ends', async () => {
  const rig = await createRig();
  try {
    const run = rig.driver.run(appSessionId, turn('FAKE_AGY_PERMISSION deny arm'), rig.writer, createContext());
    await waitFor(() => permissionFrame(rig.writer) !== null, 'the permission card');

    const frame = permissionFrame(rig.writer)!;
    rig.services.resolveToolApproval(frame.requestId as string, { allow: false });
    await run;

    const toolResult = lastToolResult(rig.writer);
    assert.ok(toolResult, 'a denied call still reports a result row');
    assert.equal(toolResult.isError, true);
    assert.match(String(toolResult.content), /Permission denied/);
    assert.ok(
      rig.writer.frames.some(
        (candidate) => candidate.kind === 'stream_delta' && candidate.content === 'DENIED',
      ),
      'the agent continues on the deny branch',
    );
    assert.ok(
      !rig.writer.frames.some(
        (candidate) => candidate.kind === 'stream_delta' && candidate.content === 'ALLOWED',
      ),
      'the allow branch must not have run',
    );
    assert.equal(rig.driver.readSession(appSessionId).lastStopReason, 'end_turn');

    const resolutions = rig.driver.permissions.resolvedFor(appSessionId);
    assert.equal(resolutions.length, 1);
    assert.equal(resolutions[0].action, 'deny');
    assert.equal(resolutions[0].decidedBy, 'client');

    console.log(
      `[agy-permission] deny requestId=${frame.requestId as string} action=deny stop=end_turn`,
    );
  } finally {
    await rig.dispose();
  }
});

// ---------------------------
//--------------- (d) UNATTENDED: DENIED AT ONCE, NOTHING PENDING ------------
test('(d) no connected browser denies at once, notifies, and leaves no pending approval', async () => {
  const rig = await createRig();
  try {
    rig.state.connected = 0;
    await rig.driver.run(appSessionId, turn('FAKE_AGY_PERMISSION unattended arm'), rig.writer, createContext());

    assert.equal(permissionFrame(rig.writer), null, 'an unattended request must not draw a card');
    assert.equal(rig.driver.permissions.pendingFor(appSessionId).length, 0);
    assert.equal(rig.driver.permissions.allPending().length, 0);
    assert.equal(rig.services.getPendingApprovalsForSession(appSessionId).length, 0);

    const resolutions = rig.driver.permissions.resolvedFor(appSessionId);
    assert.equal(resolutions.length, 1, 'the request must be recorded as resolved');
    assert.equal(resolutions[0].action, 'deny');
    assert.equal(resolutions[0].decidedBy, 'unattended');
    assert.equal(typeof resolutions[0].toolCallId, 'string', 'the request names the tool call it is about');

    const notifications = rig.driver.permissions.notificationsFor(appSessionId);
    const unattended = notifications.find((event) => event.code === 'permission.unattended_refused');
    assert.ok(unattended, 'an unattended refusal must be announced');
    assert.equal(unattended?.provider, 'agy');

    const toolResult = lastToolResult(rig.writer);
    assert.equal(toolResult?.isError, true);
    assert.equal(rig.driver.readSession(appSessionId).lastStopReason, 'end_turn', 'the turn must still end');

    console.log(
      `[agy-permission] unattended requestId=${resolutions[0].requestId} pending=${
        rig.driver.permissions.allPending().length
      } notifications=${notifications.length} stop=end_turn`,
    );
  } finally {
    await rig.dispose();
  }
});

// ---------------------------
//--------------- (e) TIMEOUT: CONNECTED BUT SILENT IS A DENY ------------
test('(e) a connected client that never answers times out as a deny', async () => {
  const rig = await createRig({ approvalTimeoutMs: 120 });
  try {
    await rig.driver.run(appSessionId, turn('FAKE_AGY_PERMISSION timeout arm'), rig.writer, createContext());

    // The card was drawn, then withdrawn by the timeout path.
    assert.ok(permissionFrame(rig.writer), 'a connected client is asked');
    const resolutions = rig.driver.permissions.resolvedFor(appSessionId);
    assert.equal(resolutions.length, 1);
    assert.equal(resolutions[0].action, 'deny');
    assert.equal(resolutions[0].decidedBy, 'timeout');
    assert.equal(rig.services.getPendingApprovalsForSession(appSessionId).length, 0);
    assert.equal(rig.driver.readSession(appSessionId).lastStopReason, 'end_turn');
    assert.equal(lastToolResult(rig.writer)?.isError, true);

    console.log(
      `[agy-permission] timeout requestId=${resolutions[0].requestId} decidedBy=timeout stop=end_turn`,
    );
  } finally {
    await rig.dispose();
  }
});

// ---------------------------
//--------------- (f) DUPLICATE REQUEST FRAMES ARE ONE CARD ------------
test('(f) a duplicated request frame arms exactly one approval wait', async () => {
  const services = createApprovalRequestsService();
  const writer = createWriter();
  const answers: Frame[] = [];
  const broker = createAgyPermissionBroker({
    resolveAppSession: () => appSessionId,
    writerFor: () => writer,
    connectedClientCount: () => 1,
    approvalRequests: services,
    approvalTimeoutMs: 5_000,
  });
  const respond = (result: Frame): void => {
    answers.push(result);
  };

  broker.handlePermissionRequest('agy-host-dup', 7, measuredPermissionRequest, respond);
  broker.handlePermissionRequest('agy-host-dup', 7, measuredPermissionRequest, respond);

  await waitFor(() => permissionFrame(writer) !== null, 'the first permission card');
  assert.equal(framesOfKind(writer, 'permission_request').length, 1, 'the duplicate frame must not draw a second card');
  assert.equal(broker.pendingFor(appSessionId).length, 1);

  services.resolveToolApproval(permissionFrame(writer)!.requestId as string, { allow: true });
  await waitFor(() => answers.length === 1, 'the answer frame');
  assert.deepEqual(answers[0], { outcome: { outcome: 'selected', optionId: 'allow' } });
  await waitFor(() => broker.pendingFor(appSessionId).length === 0, 'the pending wait to clear');
  assert.equal(broker.resolvedFor(appSessionId).length, 1);

  console.log(`[agy-permission] duplicate rpcId=7 cards=1 answers=${answers.length}`);
});

// ---------------------------
//--------------- (g) NO USER TURN IS UNATTENDED TOO ------------
test('(g) a turn with no writer denies instead of parking the agent', async () => {
  const rig = await createRig();
  try {
    rig.state.connected = 1; // a browser is connected, but this turn has no writer
    await rig.driver.submit(rig.host, appSessionId, turn('FAKE_AGY_PERMISSION headless arm'));

    const resolutions = rig.driver.permissions.resolvedFor(appSessionId);
    assert.equal(resolutions.length, 1);
    assert.equal(resolutions[0].decidedBy, 'unattended');
    assert.equal(resolutions[0].action, 'deny');
    assert.equal(rig.driver.permissions.allPending().length, 0);
    assert.equal(rig.driver.readSession(appSessionId).lastStopReason, 'end_turn');

    console.log(`[agy-permission] no-writer requestId=${resolutions[0].requestId} stop=end_turn`);
  } finally {
    await rig.dispose();
  }
});

// ---------------------------
//--------------- (h) BYPASS: ATTENDED, NO CARD, AUDITED ------------
test('(h) a bypassPermissions session answers its own request without drawing a card', async () => {
  const rig = await createRig();
  try {
    rig.state.connected = 1;
    await rig.driver.run(appSessionId, turn('FAKE_AGY_PERMISSION bypass attended', 'bypassPermissions'), rig.writer, createContext());

    assert.equal(permissionFrame(rig.writer), null, 'bypass must not draw a card');
    assert.ok(
      rig.writer.frames.some(
        (candidate) => candidate.kind === 'stream_delta' && candidate.content === 'ALLOWED',
      ),
      'the command executed through the broker answer',
    );
    const resolutions = rig.driver.permissions.resolvedFor(appSessionId);
    assert.equal(resolutions.length, 1);
    assert.equal(resolutions[0].action, 'allow');
    assert.equal(resolutions[0].decidedBy, 'bypass_mode');
    assert.equal(rig.driver.permissions.pendingFor(appSessionId).length, 0);
    const notifications = rig.driver.permissions.notificationsFor(appSessionId);
    assert.ok(
      notifications.some((event) => event.code === 'permission.bypass_auto_allowed'),
      'the silent allow must be auditable',
    );
    assert.equal(rig.driver.readSession(appSessionId).lastStopReason, 'end_turn');
    console.log(
      `[agy-permission] bypass cards=0 decidedBy=${resolutions[0].decidedBy} executions=1`,
    );
  } finally {
    await rig.dispose();
  }
});

// ---------------------------
//--------------- (i) BYPASS UNATTENDED: STILL RUNS ------------
test('(i) a bypassPermissions session runs with no browser attached', async () => {
  const rig = await createRig();
  try {
    rig.state.connected = 0;
    await rig.driver.run(appSessionId, turn('FAKE_AGY_PERMISSION bypass unattended', 'bypassPermissions'), rig.writer, createContext());

    assert.equal(permissionFrame(rig.writer), null);
    assert.equal(
      rig.writer.frames.some(
        (candidate) => candidate.kind === 'stream_delta' && candidate.content === 'DENIED',
      ),
      false,
      'the bypass policy is checked before the unattended refusal',
    );
    assert.ok(
      rig.writer.frames.some(
        (candidate) => candidate.kind === 'stream_delta' && candidate.content === 'ALLOWED',
      ),
      'the command executed even though nobody was connected',
    );
    const resolutions = rig.driver.permissions.resolvedFor(appSessionId);
    assert.equal(resolutions.length, 1);
    assert.equal(resolutions[0].decidedBy, 'bypass_mode');
    assert.equal(lastToolResult(rig.writer)?.isError, false);
    assert.equal(rig.driver.readSession(appSessionId).lastStopReason, 'end_turn');
    console.log(
      `[agy-permission] bypass-unattended connected=0 decidedBy=${resolutions[0].decidedBy} executed=true`,
    );
  } finally {
    await rig.dispose();
  }
});

// ---------------------------
//--------------- (j) SCOPE GRANT: SECOND REQUEST IN THE SESSION IS SILENT ------------
test('(j) scope:always grants this app session and dies with the host', async () => {
  const rig = await createRig();
  try {
    // First turn in default: one card, answered with the scope.
    const first = createWriter();
    const firstRun = rig.driver.run(appSessionId, turn('FAKE_AGY_PERMISSION grant one', 'default'), first, createContext());
    await waitFor(() => permissionFrame(first) !== null, 'the first grant card');
    rig.services.resolveToolApproval(permissionFrame(first)!.requestId as string, {
      allow: true,
      scope: 'always',
    });
    await firstRun;
    assert.equal(rig.driver.permissions.hasSessionGrant(appSessionId), true, 'the grant is recorded');
    assert.equal(
      rig.driver.readSession(appSessionId).permissionMode,
      'default',
      'the turn recorded the mode the grant applies to',
    );

    // Second turn in the same session: no card, and the command still runs.
    const second = createWriter();
    await rig.driver.run(appSessionId, turn('FAKE_AGY_PERMISSION grant two', 'default'), second, createContext());
    assert.equal(permissionFrame(second), null, 'a granted session asks nothing on the second turn');
    assert.ok(
      second.frames.some(
        (candidate) => candidate.kind === 'stream_delta' && candidate.content === 'ALLOWED',
      ),
      'the granted command executed',
    );
    const resolutions = rig.driver.permissions.resolvedFor(appSessionId);
    assert.equal(resolutions.length, 2);
    assert.equal(resolutions[1].action, 'allow');
    assert.equal(resolutions[1].decidedBy, 'session_grant');
    assert.ok(
      rig.driver.permissions.notificationsFor(appSessionId)
        .some((event) => event.code === 'permission.session_grant_allowed'),
      'the grant answer is auditable',
    );

    // Closing the host drops it: a grant belongs to this process's conversation.
    await rig.driver.closeHost(rig.host, 'user');
    assert.equal(rig.driver.permissions.hasSessionGrant(appSessionId), false, 'the close clears the grant');
    console.log('[agy-permission] grant cards=1 then 0; cleared on close');
  } finally {
    await rig.dispose();
  }
});

test('(k) a scope grant never leaks to another app session', async () => {
  const services = createApprovalRequestsService();
  const writer = createWriter();
  const cards: string[] = [];
  const broker = createAgyPermissionBroker({
    resolveAppSession: (providerSessionId) => providerSessionId ?? null,
    writerFor: () => writer,
    connectedClientCount: () => 1,
    sessionPermissionMode: () => 'default',
    approvalRequests: services,
    approvalTimeoutMs: 5_000,
  });

  const requestFor = (sessionId: string) => ({ ...measuredPermissionRequest, sessionId });
  const respond = (): void => undefined;

  broker.handlePermissionRequest('agy-host-grant', 21, requestFor('session-a'), respond);
  await waitFor(() => permissionFrame(writer) !== null, 'the card for session A');
  const firstCard = permissionFrame(writer)!;
  cards.push(String(firstCard.requestId));
  services.resolveToolApproval(String(firstCard.requestId), { allow: true, scope: 'always' });
  await waitFor(() => broker.hasSessionGrant('session-a'), 'the grant to land');

  broker.handlePermissionRequest('agy-host-grant', 22, requestFor('session-a'), respond);
  await waitFor(() => broker.resolvedFor('session-a').length === 2, 'the granted answer');
  assert.equal(
    framesOfKind(writer, 'permission_request').length,
    1,
    'the same session draws no second card',
  );

  broker.handlePermissionRequest('agy-host-grant', 23, requestFor('session-b'), respond);
  await waitFor(() => broker.pendingFor('session-b').length === 1, 'session B must still be asked');
  assert.equal(broker.hasSessionGrant('session-b'), false, 'the grant is keyed by app session');

  broker.clearSessionGrant('session-a');
  broker.handlePermissionRequest('agy-host-grant', 24, requestFor('session-a'), respond);
  await waitFor(() => broker.pendingFor('session-a').length === 1, 'a cleared grant asks again');

  await broker.settleAll();
  console.log(`[agy-permission] grant isolation cards=${framesOfKind(writer, 'permission_request').length}`);
});
