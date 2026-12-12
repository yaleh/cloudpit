/**
 * dsh provider M2b — ACP permission bridge.
 *
 * Proves, through the production driver + real `DshAcpHost` + the committed M0
 * fake and the EXISTING shared approval service:
 *
 *   1. `allow-once` / `reject-once` reach the approval broker and the agent
 *      verbatim, and an approved request makes the fake tool execute;
 *   2. a rejection becomes a failed tool result that keeps the assistant text,
 *      and its provider event is distinguishable from a cancellation;
 *   3. unattended, writerless and timed-out requests each refuse within five
 *      seconds and leave the SAME ACP process usable for the next prompt;
 *   4. `initialize` advertises empty client capabilities (no terminal /
 *      filesystem delegation), and `allow_always` / permanent authorization is
 *      absent and explicitly not-evaluated;
 *   5. captured frames, events, notifications and logs carry no fixture secret
 *      sentinel.
 *
 * Run directly:
 *   npx tsx --tsconfig server/tsconfig.json --test \
 *     server/modules/providers/tests/dsh-permission-bridge.test.ts
 */
import assert from 'node:assert/strict';
import { mkdir, readFile, rm } from 'node:fs/promises';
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
import { createApprovalRequestsService } from '@/modules/providers/shared/base/approval-requests.service.js';
import { DshHostDriver } from '@/modules/providers/list/dsh/acp/driver.js';
import { createDshPermissionBridge } from '@/modules/providers/list/dsh/acp/approval-bridge.js';
import {
  DSH_ACP_TIMEOUT_CODE,
  DshAcpHost,
  prepareDshAcpLaunch,
  type DshPermissionDecision,
} from '@/modules/providers/list/dsh/acp/host.js';
import { dshLateBlockKey } from '@/modules/providers/list/dsh/acp/normalizer.js';
import { createDshSettingsSource } from '@/modules/providers/list/dsh/dsh-settings-service.js';
import {
  DSH_ACP_CLIENT_CAPABILITY_DECLARATION,
  DSH_PERMANENT_PERMISSION_SEMANTICS,
  DSH_PERMISSION_OPTION,
  DSH_REDACTED_VALUE,
  buildDshPermissionResult,
  dshPermissionOptionId,
  type DshAcpPermissionRequest,
} from '@/modules/providers/list/dsh/acp/permission-bridge.js';

import {
  createFakeDshSandbox,
  type FakeDshSandbox,
} from './helpers/fake-dsh-executable.js';

const PROVIDER_RUNTIME_CONTEXT = {} as ProviderRuntimeContext;

/** The longest a fail-closed arm may take before it counts as a hang. */
const FAIL_CLOSED_BUDGET_MS = 5_000;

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

/** Polls a predicate; returns how long it took. */
const waitFor = async (
  predicate: () => boolean | Promise<boolean>,
  message: string,
  timeoutMs = 8_000,
): Promise<number> => {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    if (await predicate()) return Date.now() - startedAt;
    await delay(10);
  }
  throw new Error(`timed out after ${timeoutMs}ms waiting for ${message}`);
};

type Sandbox = {
  sandbox: FakeDshSandbox;
  frameLog: string;
};

const createSandbox = async (extraEnv: NodeJS.ProcessEnv = {}): Promise<Sandbox> => {
  const frameLog = path.join(os.tmpdir(), `fake-dsh-perm-frames-${process.pid}-${Date.now()}.jsonl`);
  const sandbox = await createFakeDshSandbox({
    env: { FAKE_DSH_FRAME_LOG: frameLog, ...extraEnv },
  });
  return { sandbox, frameLog };
};

const disposeSandbox = async (created: Sandbox): Promise<void> => {
  await created.sandbox.dispose();
  await rm(created.frameLog, { force: true });
};

type Rig = {
  driver: DshHostDriver;
  host: ProcessHost;
  approvalRequests: ReturnType<typeof createApprovalRequestsService>;
  connected: { count: number };
};

const createRig = async (
  created: Sandbox,
  options: {
    connected?: number;
    approvalTimeoutMs?: number;
    requestTimeoutMs?: number;
    permissionDecision?: DshPermissionDecision;
  } = {},
): Promise<Rig> => {
  const approvalRequests = createApprovalRequestsService();
  const connected = { count: options.connected ?? 1 };
  const ownerId = 1;
  const ownerDshHome = path.join(created.sandbox.dir, 'dsh-home', 'users', String(ownerId));
  const settingsSource = createDshSettingsSource({
    settingsPath: path.join(created.sandbox.dir, 'settings', 'profile.json'),
    secretsDir: path.join(created.sandbox.dir, 'settings', 'secrets'),
    dshHome: ownerDshHome,
    homeDir: created.sandbox.homeDir,
    userId: ownerId,
  });
  const defaults = settingsSource.read();
  await settingsSource.write({
    expectedRevision: defaults.revision,
    profile: defaults.profile,
    apiKey: 'sk-fake-dsh-permission-test',
  });
  const driver = new DshHostDriver({
    dshHome: ownerDshHome,
    readProfile: (requestedOwnerId) => {
      assert.equal(requestedOwnerId, ownerId, 'the DSH host requests the owning user profile');
      return settingsSource.readForHost();
    },
    launch: { command: created.sandbox.executable, env: created.sandbox.env },
    hostPort: null,
    connectedClientCount: () => connected.count,
    approvalTimeoutMs: options.approvalTimeoutMs,
    requestTimeoutMs: options.requestTimeoutMs,
    permissionDecision: options.permissionDecision,
    approvalRequests,
  });
  const host = createHostRecord('dsh-perm-host');
  await driver.startHost(host, createSink());
  return { driver, host, approvalRequests, connected };
};

const createWorkspace = async (created: Sandbox, name: string): Promise<string> => {
  const dir = path.join(created.sandbox.dir, name);
  await mkdir(dir, { recursive: true });
  return dir;
};

const firstFrame = (frames: Frame[], predicate: (frame: Frame) => boolean): Frame | undefined =>
  frames.find(predicate);

/** Reads the fake's inbound frame log as parsed JSON lines. */
const readInboundFrames = async (frameLog: string): Promise<Frame[]> => {
  let text = '';
  try {
    text = await readFile(frameLog, 'utf8');
  } catch {
    return [];
  }
  const frames: Frame[] = [];
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      frames.push(JSON.parse(trimmed) as Frame);
    } catch {
      // A line mid-write is not a frame.
    }
  }
  return frames;
};

type Done = {
  error: unknown;
};

/** Runs one prompt without awaiting it, and returns a settle handle. */
const startPrompt = (
  driver: DshHostDriver,
  appSessionId: string,
  command: string,
  writer: ProviderRuntimeWriter,
  cwd: string,
): Promise<Done> => driver
  .run(appSessionId, { command, options: { cwd } }, writer, PROVIDER_RUNTIME_CONTEXT)
  .then(() => ({ error: null }), (error: unknown) => ({ error }));

test('initialize advertises empty client capabilities with no terminal or filesystem delegation', async () => {
  const created = await createSandbox();
  try {
    const rig = await createRig(created);
    await rig.driver.closeHost(rig.host, 'user');

    const inbound = await readInboundFrames(created.frameLog);
    const initialize = inbound.find((frame) => frame.method === 'initialize');
    assert.ok(initialize, 'the host must send one initialize frame');
    const params = initialize.params as { clientCapabilities?: unknown } | undefined;
    assert.deepEqual(params?.clientCapabilities, {}, 'clientCapabilities must be the measured empty object');

    const capabilities = JSON.stringify(params?.clientCapabilities ?? {});
    for (const forbidden of ['terminal', 'fs', 'filesystem', 'readTextFile', 'writeTextFile']) {
      assert.equal(
        capabilities.includes(forbidden),
        false,
        `client capabilities must not advertise ${forbidden}`,
      );
    }

    assert.deepEqual(DSH_ACP_CLIENT_CAPABILITY_DECLARATION.clientCapabilities, {});
    assert.equal(DSH_ACP_CLIENT_CAPABILITY_DECLARATION.terminal, 'not-advertised');
    assert.equal(DSH_ACP_CLIENT_CAPABILITY_DECLARATION.filesystem, 'not-advertised');
    assert.equal(DSH_ACP_CLIENT_CAPABILITY_DECLARATION.allowAlways, 'not-evaluated');
    assert.deepEqual(
      DSH_ACP_CLIENT_CAPABILITY_DECLARATION.supportedPermissionKinds,
      ['allow_once', 'reject_once'],
    );
  } finally {
    await disposeSandbox(created);
  }
});

test('allow-once reaches the approval broker verbatim and the approved fake tool executes', async () => {
  const created = await createSandbox();
  const cwd = await createWorkspace(created, 'workspace-allow');
  let rig: Rig | null = null;
  try {
    const createdRig = await createRig(created);
    rig = createdRig;
    await createdRig.driver.bind(createdRig.host, createBinding('app-allow'));
    const captured = createWriter();
    const done = startPrompt(createdRig.driver, 'app-allow', 'run the tool', captured.writer, cwd);

    await waitFor(
      () => captured.frames.some((frame) => frame.kind === 'permission_request'),
      'the permission card',
    );
    const card = firstFrame(captured.frames, (frame) => frame.kind === 'permission_request')!;
    const requestId = String(card.requestId);
    assert.ok(requestId);

    const pending = createdRig.approvalRequests.getPendingApprovalsForSession('app-allow');
    assert.equal(pending.length, 1, 'the card must be a wait in the EXISTING approval registry');
    const input = (pending[0] as { input?: AnyRecord }).input as AnyRecord;
    assert.deepEqual(
      (input.permissionOptions as Array<{ optionId?: string }>).map((option) => option.optionId),
      ['allow-once', 'reject-once'],
      'both measured option ids reach the broker verbatim',
    );
    assert.deepEqual(
      createdRig.driver.permissions.pendingFor('app-allow')[0].optionIds,
      ['allow-once', 'reject-once'],
    );

    createdRig.approvalRequests.resolveToolApproval(requestId, { allow: true }, 'test-client');
    const outcome = await done;
    assert.equal(outcome.error, null, 'the turn completes after an approval');

    const resolved = createdRig.driver.permissions.resolvedFor('app-allow');
    assert.equal(resolved.length, 1);
    assert.equal(resolved[0].outcome, 'allow');
    assert.equal(resolved[0].decidedBy, 'client');
    assert.equal(resolved[0].selectedOptionId, DSH_PERMISSION_OPTION.allow);

    const toolResult = firstFrame(captured.frames, (frame) => frame.kind === 'tool_result');
    assert.ok(toolResult, 'the fake tool must report its result');
    assert.equal(toolResult.isError, false, 'the approved fake tool executes');
    assert.equal(toolResult.content, 'fixture tool ok');

    const permissionEvent = firstFrame(captured.frames, (frame) => (
      frame.kind === 'permission_resolved' && frame.permissionOutcome === 'allow'
    ));
    assert.ok(permissionEvent, 'an allow provider event is published');
    assert.equal(permissionEvent.selectedOptionId, 'allow-once');

    // The wire proof: the reply the FAKE received named its own option id.
    const inbound = await readInboundFrames(created.frameLog);
    const reply = inbound.find((frame) => (
      frame.result && JSON.stringify(frame.result).includes('"optionId":"allow-once"')
    ));
    assert.ok(reply, 'the ACP reply echoes allow-once verbatim');
  } finally {
    if (rig) await rig.driver.closeHost(rig.host, 'user');
    await disposeSandbox(created);
  }
});

test('reject-once fails the tool while preserving assistant text, distinct from cancellation', async () => {
  const created = await createSandbox();
  const cwd = await createWorkspace(created, 'workspace-reject');
  let rig: Rig | null = null;
  try {
    const createdRig = await createRig(created);
    rig = createdRig;
    await createdRig.driver.bind(createdRig.host, createBinding('app-reject'));

    const rejectWriter = createWriter();
    const rejectDone = startPrompt(createdRig.driver, 'app-reject', 'reject me', rejectWriter.writer, cwd);
    await waitFor(
      () => rejectWriter.frames.some((frame) => frame.kind === 'permission_request'),
      'the rejection card',
    );
    const rejectCard = firstFrame(rejectWriter.frames, (frame) => frame.kind === 'permission_request')!;
    createdRig.approvalRequests.resolveToolApproval(String(rejectCard.requestId), { allow: false }, 'test-client');
    assert.equal((await rejectDone).error, null, 'a rejection is an answer, not a transport failure');

    const rejectedTool = firstFrame(rejectWriter.frames, (frame) => frame.kind === 'tool_result');
    assert.ok(rejectedTool, 'rejection settles the tool row');
    assert.equal(rejectedTool.isError, true);
    assert.equal(rejectedTool.content, 'rejected');
    const assistantText = rejectWriter.frames
      .filter((frame) => frame.kind === 'stream_delta')
      .map((frame) => String(frame.content ?? ''))
      .join('');
    assert.match(assistantText, /fake dsh reply: reject me/, 'assistant text survives a rejection');
    const rejectEvent = firstFrame(rejectWriter.frames, (frame) => (
      frame.kind === 'permission_resolved' && frame.permissionOutcome === 'reject'
    ));
    assert.ok(rejectEvent, 'a reject provider event is published');
    assert.equal(rejectEvent.decidedBy, 'client');
    assert.equal(rejectEvent.selectedOptionId, 'reject-once');
    const rejectComplete = firstFrame(rejectWriter.frames, (frame) => frame.kind === 'complete');
    assert.equal(rejectComplete?.aborted, false, 'a rejection is not an aborted turn');

    const cancelWriter = createWriter();
    const cancelDone = startPrompt(createdRig.driver, 'app-reject', 'cancel me', cancelWriter.writer, cwd);
    await waitFor(
      () => cancelWriter.frames.some((frame) => frame.kind === 'permission_request'),
      'the cancellation card',
    );
    // The turn/session close path settles an outstanding request as a
    // cancellation; the agent must see ACP's cancelled outcome, not a reject.
    await createdRig.driver.permissions.settleSession('app-reject');
    await cancelDone;

    const cancelEvent = firstFrame(cancelWriter.frames, (frame) => (
      frame.kind === 'permission_resolved' && frame.permissionOutcome === 'cancel'
    ));
    assert.ok(
      cancelEvent,
      'the cancellation is the provider event that separates it from a rejection',
    );
    assert.equal(cancelEvent.decidedBy, 'cancelled');
    assert.equal(cancelEvent.selectedOptionId, null);
    assert.notEqual(
      `${cancelEvent.permissionOutcome}:${cancelEvent.decidedBy}`,
      `${rejectEvent.permissionOutcome}:${rejectEvent.decidedBy}`,
      'rejection and cancellation are distinguishable provider events',
    );

    const inbound = await readInboundFrames(created.frameLog);
    assert.ok(
      inbound.some((frame) => JSON.stringify(frame.result ?? '').includes('"optionId":"reject-once"')),
      'the ACP reply echoes reject-once verbatim',
    );
    assert.ok(
      inbound.some((frame) => JSON.stringify(frame.result ?? '').includes('"outcome":"cancelled"')),
      'the cancellation uses ACP\'s cancelled outcome',
    );
  } finally {
    if (rig) await rig.driver.closeHost(rig.host, 'user');
    await disposeSandbox(created);
  }
});

test('unattended mode rejects within five seconds and the next prompt reuses the process', async () => {
  const created = await createSandbox();
  const cwd = await createWorkspace(created, 'workspace-unattended');
  let rig: Rig | null = null;
  try {
    const createdRig = await createRig(created, { connected: 0 });
    rig = createdRig;
    await createdRig.driver.bind(createdRig.host, createBinding('app-unattended'));
    const pidBefore = createdRig.host.pid;

    const first = createWriter();
    const firstDone = startPrompt(createdRig.driver, 'app-unattended', 'nobody is watching', first.writer, cwd);
    const elapsed = await waitFor(
      () => createdRig.driver.permissions.resolvedFor('app-unattended').length > 0,
      'the unattended refusal',
      FAIL_CLOSED_BUDGET_MS,
    );
    assert.ok(elapsed < FAIL_CLOSED_BUDGET_MS, `unattended refusal took ${elapsed}ms`);
    const record = createdRig.driver.permissions.resolvedFor('app-unattended')[0];
    assert.equal(record.outcome, 'unattended');
    assert.equal(record.decidedBy, 'unattended');
    assert.equal(record.action, 'reject');
    assert.equal((await firstDone).error, null);
    assert.ok(
      first.frames.some((frame) => frame.kind === 'permission_resolved' && frame.permissionOutcome === 'unattended'),
      'the client is told the request was refused unattended',
    );

    createdRig.connected.count = 1;
    const second = createWriter();
    const secondDone = startPrompt(createdRig.driver, 'app-unattended', 'now I am watching', second.writer, cwd);
    await waitFor(
      () => second.frames.some((frame) => frame.kind === 'permission_request'),
      'the second prompt card',
    );
    const card = firstFrame(second.frames, (frame) => frame.kind === 'permission_request')!;
    createdRig.approvalRequests.resolveToolApproval(String(card.requestId), { allow: true }, 'test-client');
    assert.equal((await secondDone).error, null, 'the same process completes the next prompt');
    assert.equal(createdRig.host.pid, pidBefore, 'the subsequent prompt runs on the SAME ACP process');

    const inbound = await readInboundFrames(created.frameLog);
    assert.equal(
      inbound.filter((frame) => frame.method === 'initialize').length,
      1,
      'no second ACP process was started',
    );
  } finally {
    if (rig) await rig.driver.closeHost(rig.host, 'user');
    await disposeSandbox(created);
  }
});

test('no approval writer rejects within five seconds and the next prompt reuses the process', async () => {
  const created = await createSandbox();
  const cwd = await createWorkspace(created, 'workspace-no-writer');
  let rig: Rig | null = null;
  try {
    const createdRig = await createRig(created, { connected: 1 });
    rig = createdRig;
    await createdRig.driver.bind(createdRig.host, createBinding('app-no-writer'));
    const pidBefore = createdRig.host.pid;

    const startedAt = Date.now();
    await createdRig.driver.submit(createdRig.host, 'app-no-writer', {
      command: 'writerless turn',
      options: { cwd },
    });
    const elapsed = Date.now() - startedAt;
    assert.ok(elapsed < FAIL_CLOSED_BUDGET_MS, `writerless refusal took ${elapsed}ms`);
    const record = createdRig.driver.permissions.resolvedFor('app-no-writer')[0];
    assert.equal(record.outcome, 'unattended');
    assert.equal(record.decidedBy, 'unattended');

    const second = createWriter();
    const secondDone = startPrompt(createdRig.driver, 'app-no-writer', 'with a writer now', second.writer, cwd);
    await waitFor(
      () => second.frames.some((frame) => frame.kind === 'permission_request'),
      'the subsequent card',
    );
    const card = firstFrame(second.frames, (frame) => frame.kind === 'permission_request')!;
    createdRig.approvalRequests.resolveToolApproval(String(card.requestId), { allow: true }, 'test-client');
    assert.equal((await secondDone).error, null);
    assert.equal(createdRig.host.pid, pidBefore, 'the subsequent prompt runs on the SAME ACP process');
  } finally {
    if (rig) await rig.driver.closeHost(rig.host, 'user');
    await disposeSandbox(created);
  }
});

test('a forced approval timeout rejects within five seconds and the next prompt reuses the process', async () => {
  const created = await createSandbox();
  const cwd = await createWorkspace(created, 'workspace-timeout');
  let rig: Rig | null = null;
  try {
    const createdRig = await createRig(created, { connected: 1, approvalTimeoutMs: 300 });
    rig = createdRig;
    await createdRig.driver.bind(createdRig.host, createBinding('app-timeout'));
    const pidBefore = createdRig.host.pid;

    const first = createWriter();
    const firstDone = startPrompt(createdRig.driver, 'app-timeout', 'silent client', first.writer, cwd);
    const elapsed = await waitFor(
      () => createdRig.driver.permissions.resolvedFor('app-timeout').length > 0,
      'the timeout refusal',
      FAIL_CLOSED_BUDGET_MS,
    );
    assert.ok(elapsed < FAIL_CLOSED_BUDGET_MS, `timeout refusal took ${elapsed}ms`);
    const record = createdRig.driver.permissions.resolvedFor('app-timeout')[0];
    assert.equal(record.outcome, 'timeout');
    assert.equal(record.decidedBy, 'timeout');
    assert.equal(record.action, 'reject');
    assert.equal((await firstDone).error, null);

    const second = createWriter();
    const secondDone = startPrompt(createdRig.driver, 'app-timeout', 'answered this time', second.writer, cwd);
    await waitFor(
      () => second.frames.some((frame) => frame.kind === 'permission_request'),
      'the subsequent card',
    );
    const card = firstFrame(second.frames, (frame) => frame.kind === 'permission_request')!;
    createdRig.approvalRequests.resolveToolApproval(String(card.requestId), { allow: true }, 'test-client');
    assert.equal((await secondDone).error, null);
    assert.equal(createdRig.host.pid, pidBefore, 'the subsequent prompt runs on the SAME ACP process');
  } finally {
    if (rig) await rig.driver.closeHost(rig.host, 'user');
    await disposeSandbox(created);
  }
});

test('allow_always and permanent whitelist are absent and explicitly not-evaluated', async () => {
  const request: DshAcpPermissionRequest = {
    sessionId: 'session-permanent',
    toolCall: { toolCallId: 'tool-permanent' },
    options: [
      { optionId: 'allow-always', name: 'Always allow', kind: 'allow_always' },
      { optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' },
      { optionId: 'reject-once', name: 'Reject', kind: 'reject_once' },
    ],
  };

  // Even when the agent offers a permanent option, the once-option wins.
  assert.equal(dshPermissionOptionId(request, 'allow'), 'allow-once');
  assert.notEqual(dshPermissionOptionId(request, 'allow'), 'allow-always');
  assert.deepEqual(
    buildDshPermissionResult(request, 'allow'),
    { outcome: { outcome: 'selected', optionId: 'allow-once' } },
  );

  // A request offering ONLY a permanent grant cannot be answered with it.
  const permanentOnly: DshAcpPermissionRequest = {
    sessionId: 'session-permanent',
    toolCall: { toolCallId: 'tool-permanent' },
    options: [{ optionId: 'allow-always', name: 'Always allow', kind: 'allow_always' }],
  };
  assert.equal(dshPermissionOptionId(permanentOnly, 'allow'), null);
  assert.deepEqual(buildDshPermissionResult(permanentOnly, 'allow'), { outcome: { outcome: 'cancelled' } });
  assert.equal(DSH_PERMANENT_PERMISSION_SEMANTICS, 'not-evaluated');
  assert.equal(DSH_PERMANENT_PERMISSION_SEMANTICS, DSH_ACP_CLIENT_CAPABILITY_DECLARATION.allowAlways);
});

test('a prompt timeout cancels on the wire first and streams the late answer into a late block', async () => {
  const created = await createSandbox({ FAKE_DSH_LATE_ANSWER_MS: '1200' });
  const cwd = await createWorkspace(created, 'workspace-late-answer');
  let rig: Rig | null = null;
  try {
    const createdRig = await createRig(created, {
      connected: 1,
      requestTimeoutMs: 500,
      // The timeout arm must not park on a card the test never answers.
      permissionDecision: 'allow-once',
    });
    rig = createdRig;
    await createdRig.driver.bind(createdRig.host, createBinding('app-late'));

    const captured = createWriter();
    const done = startPrompt(
      createdRig.driver,
      'app-late',
      '[late-answer] finish despite the client window',
      captured.writer,
      cwd,
    );

    // The client-side timeout settles the turn and reports a visible failure.
    // After the merge the prompt deadline is the progress-aware watchdog: a
    // `requestTimeoutMs` used only as the host's fallback is the prompt's idle
    // window, so the row states the window that fired. The machine code is the
    // same one the driver branches on.
    await waitFor(
      () => captured.frames.some((frame) => frame.kind === 'complete'),
      'the timeout complete',
      8_000,
    );
    assert.equal((await done).error, null, 'a timeout settles the dispatch, it does not throw');
    const timeoutError = firstFrame(captured.frames, (frame) => frame.kind === 'error');
    assert.ok(timeoutError, 'the timeout is a visible row');
    assert.match(String(timeoutError.content ?? ''), /made no progress for 500ms \(idle window\)/);
    assert.equal(timeoutError.code, 'DSH_ACP_REQUEST_TIMEOUT');

    const complete = firstFrame(captured.frames, (frame) => frame.kind === 'complete')!;
    assert.equal(complete.exitCode, 1, 'the timed-out turn still ends as a failed run');
    assert.equal(complete.aborted, false, 'a timeout is not a user abort; complete semantics are unchanged');

    const conversationId = createdRig.driver.readSession('app-late').providerSessionId;
    assert.ok(conversationId);
    await waitFor(
      async () => (await readInboundFrames(created.frameLog)).some((frame) => frame.method === 'session/cancel'),
      'the timeout cancel notification',
      5_000,
    );
    const inbound = await readInboundFrames(created.frameLog);
    const cancel = inbound.find((frame) => frame.method === 'session/cancel')!;
    assert.ok(cancel, 'the timeout must put a cancel on the wire');
    assert.equal(Object.prototype.hasOwnProperty.call(cancel, 'id'), false, 'cancel is id-less');
    assert.deepEqual(cancel.params, { sessionId: conversationId }, 'cancel names the ACP conversation');
    assert.ok(
      inbound.findIndex((frame) => frame.method === 'session/prompt')
        < inbound.findIndex((frame) => frame.method === 'session/cancel'),
      'the cancel is written after the prompt it cancels',
    );

    // The agent keeps going: its terminal answer is a second, late block the
    // transcript can draw, not an unknown id.
    const lateBlock = dshLateBlockKey(`dsh-app-late-1-1`);
    await waitFor(
      () => captured.frames.some((frame) => (
        frame.kind === 'stream_delta'
        && frame.blockKey === lateBlock
        && String(frame.content ?? '').includes('late answer')
      )),
      'the late answer text',
      8_000,
    );
    await waitFor(
      () => captured.frames.some((frame) => frame.kind === 'stream_end' && frame.blockKey === lateBlock),
      'the late block to settle',
      8_000,
    );
    const completeIndex = captured.frames.findIndex((frame) => frame.kind === 'complete');
    const lateIndex = captured.frames.findIndex((frame) => (
      frame.kind === 'stream_delta' && frame.blockKey === lateBlock
    ));
    assert.ok(lateIndex > completeIndex, 'the late answer arrives after the timeout report');
    assert.equal(
      captured.frames.filter((frame) => frame.kind === 'complete').length,
      1,
      'the late reply does not mint a second terminal frame',
    );

    // AC-4: the process and the conversation are untouched.
    const pidBefore = createdRig.host.pid;
    const next = createWriter();
    const nextDone = startPrompt(createdRig.driver, 'app-late', 'ordinary follow-up', next.writer, cwd);
    await waitFor(() => next.frames.some((frame) => frame.kind === 'complete'), 'the follow-up complete', 8_000);
    assert.equal((await nextDone).error, null);
    assert.equal(createdRig.host.pid, pidBefore, 'the next prompt reuses the SAME ACP process');
  } finally {
    if (rig) await rig.driver.closeHost(rig.host, 'user');
    await disposeSandbox(created);
  }
});

test('the ACP connection retains a timed-out prompt id for its late reply (and drops it without a hook)', async () => {
  const created = await createSandbox({ FAKE_DSH_LATE_ANSWER_MS: '700' });
  const cwd = path.join(created.sandbox.dir, 'workspace-host-late');
  await mkdir(cwd, { recursive: true });
  const protocolErrors: string[] = [];
  const launch = await prepareDshAcpLaunch({
    dshHome: created.sandbox.dshHome,
    command: created.sandbox.executable,
    env: created.sandbox.env,
  });
  const host = new DshAcpHost({
    launch,
    requestTimeoutMs: 250,
    permissionDecision: 'allow-once',
    onProtocolError: (message) => protocolErrors.push(message),
  });
  try {
    host.start();
    await host.initialize();
    const session = await host.request('session/new', { cwd, mcpServers: [] }) as { sessionId: string };
    assert.ok(session.sessionId);

    const settlements: Array<{ result?: unknown; error?: Error }> = [];
    await assert.rejects(
      host.request('session/prompt', {
        sessionId: session.sessionId,
        prompt: [{ type: 'text', text: '[late-answer] keep working' }],
      }, 250, { onLateReply: (settlement) => settlements.push(settlement) }),
      (error: unknown) => (error as { code?: string }).code === DSH_ACP_TIMEOUT_CODE,
    );
    assert.equal(settlements.length, 0, 'the hook fires only when the reply actually lands');
    await waitFor(() => settlements.length === 1, 'the retained late reply', 5_000);
    assert.equal(settlements[0].error, undefined);
    assert.deepEqual(settlements[0].result, { stopReason: 'end_turn' });
    assert.equal(
      protocolErrors.some((message) => /reply for unknown id/.test(message)),
      false,
      'a retained id is not reported as unknown',
    );
    assert.equal(host.isAlive(), true);

    // Negative arm — the pre-fix shape. With no `onLateReply` hook the id is
    // forgotten at the window, so the same terminal reply is dropped as an
    // unknown id and nothing can observe the answer. Delete the retention and
    // the positive arm above goes red exactly here.
    await assert.rejects(
      host.request('session/prompt', {
        sessionId: session.sessionId,
        prompt: [{ type: 'text', text: '[late-answer] dropped without retention' }],
      }, 250),
      (error: unknown) => (error as { code?: string }).code === DSH_ACP_TIMEOUT_CODE,
    );
    await waitFor(
      () => protocolErrors.some((message) => /reply for unknown id/.test(message)),
      'the dropped late reply to be reported unknown',
      5_000,
    );
    assert.equal(host.isAlive(), true, 'the process survives both arms');
  } finally {
    await host.stop();
    await disposeSandbox(created);
  }
});

test('captured events, notifications and logs carry no fixture secret sentinel', async () => {
  const SECRET = 'sk-dsh-fixture-sentinel-9f3a7c21';
  const writerCaptured = createWriter();
  const approvalRequests = createApprovalRequestsService();
  const responses: AnyRecord[] = [];
  const bridge = createDshPermissionBridge({
    resolveAppSession: () => 'app-secret',
    writerFor: () => writerCaptured.writer,
    connectedClientCount: () => 1,
    approvalRequests,
    approvalTimeoutMs: 2_000,
  });

  const logged: string[] = [];
  const original = {
    log: console.log,
    warn: console.warn,
    error: console.error,
    debug: console.debug,
  };
  console.log = (...args: unknown[]) => { logged.push(args.map(String).join(' ')); };
  console.warn = (...args: unknown[]) => { logged.push(args.map(String).join(' ')); };
  console.error = (...args: unknown[]) => { logged.push(args.map(String).join(' ')); };
  console.debug = (...args: unknown[]) => { logged.push(args.map(String).join(' ')); };

  try {
    const request: DshAcpPermissionRequest = {
      sessionId: 'session-secret',
      toolCall: {
        toolCallId: 'tool-secret',
        rawInput: {
          path: 'README.md',
          apiKey: SECRET,
          headers: { authorization: `Bearer ${SECRET}` },
          env: { DSH_FIXTURE_SECRET: SECRET },
        },
      },
      options: [
        { optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' },
        { optionId: 'reject-once', name: 'Reject', kind: 'reject_once' },
      ],
    };

    bridge.handlePermissionRequest('host-secret', 42, request, (result) => responses.push(result));
    await waitFor(
      () => writerCaptured.frames.some((frame) => frame.kind === 'permission_request'),
      'the secret-bearing card',
    );
    const card = firstFrame(writerCaptured.frames, (frame) => frame.kind === 'permission_request')!;
    approvalRequests.resolveToolApproval(String(card.requestId), { allow: false }, 'test-client');
    await waitFor(() => bridge.resolvedFor('app-secret').length === 1, 'the secret-bearing settlement');

    const surfaces = {
      clientFrames: JSON.stringify(writerCaptured.frames),
      notifications: JSON.stringify(bridge.notificationsFor('app-secret')),
      resolutions: JSON.stringify(bridge.resolvedFor('app-secret')),
      acpReplies: JSON.stringify(responses),
      console: logged.join('\n'),
    };
    for (const [surface, text] of Object.entries(surfaces)) {
      assert.equal(text.includes(SECRET), false, `${surface} must not carry the fixture secret`);
    }

    const input = card.input as AnyRecord;
    const toolInput = input.toolInput as AnyRecord;
    assert.equal(toolInput.apiKey, DSH_REDACTED_VALUE);
    assert.equal(toolInput.env, DSH_REDACTED_VALUE);
    assert.deepEqual(toolInput.headers, { authorization: DSH_REDACTED_VALUE });
    assert.equal(toolInput.path, 'README.md', 'non-secret tool input still reaches the card');
    assert.deepEqual(
      (input.permissionOptions as Array<{ optionId?: string }>).map((option) => option.optionId),
      ['allow-once', 'reject-once'],
    );
  } finally {
    console.log = original.log;
    console.warn = original.warn;
    console.error = original.error;
    console.debug = original.debug;
  }
});
