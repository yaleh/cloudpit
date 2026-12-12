/**
 * The shared approval-broker criterion.
 *
 * Three resident providers used to carry the same per-session approval state
 * machine (pending map, settled ledger, notification log, in-flight JSON-RPC
 * keys, settle waits). This file drives the extracted owner directly with TWO
 * different protocol strategies and measures the guarantees the copies each
 * re-implemented:
 *
 *   (a) nobody connected is refused at once, recorded, with no card drawn;
 *   (b) a connected-but-silent client times out as a refusal, never a hang;
 *   (c) a client's own answer settles as `client` and produces that strategy's
 *       wire result;
 *   (d) a repeated rpc key is ONE question — one card, one answer;
 *   (e) `settleSession` / `settleAll` drain every parked wait;
 *   (f) two strategy objects drive one owner and each result matches its own
 *       protocol table (two-option vs three-option);
 *   (g) the shared layer contains no provider-id literal;
 *   (h) the criterion discriminates (a wrong channel or a leftover pending
 *       request throws);
 *   (i) the settled window is bounded by the configured capacity.
 *
 * Run directly:
 *   npx tsx --tsconfig server/tsconfig.json --test \
 *     server/modules/providers/tests/shared-approval-broker.test.ts
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  createApprovalBroker,
  type ApprovalBroker,
  type ApprovalStrategy,
} from '@/modules/providers/shared/base/approval-broker.js';
import { createApprovalRequestsService } from '@/modules/providers/shared/base/approval-requests.service.js';
import type { AnyRecord, ProviderRuntimeWriter } from '@/shared/types.js';

process.env.JWT_SECRET ??= 'shared-approval-broker-test-secret';

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Polls until `predicate` holds, or fails with `label` after the ceiling. */
async function waitFor(predicate: () => boolean, label: string, timeoutMs = 3_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() >= deadline) {
      throw new Error(`timed out waiting for ${label}`);
    }
    await wait(5);
  }
}

/** A writer that records every normalized frame the broker forwarded. */
function createWriter(): ProviderRuntimeWriter & { frames: AnyRecord[] } {
  const frames: AnyRecord[] = [];
  return {
    frames,
    send(data: unknown): void {
      frames.push(data as AnyRecord);
    },
    setSessionId(): void {},
  };
}

const framesOfKind = (writer: { frames: AnyRecord[] }, kind: string): AnyRecord[] =>
  writer.frames.filter((frame) => frame.kind === kind);

const permissionFrame = (writer: { frames: AnyRecord[] }): AnyRecord | null =>
  writer.frames.find((frame) => frame.kind === 'permission_request') ?? null;

/* -------------------------------------------------------------------------- */
/* Two distinct protocol strategies                                           */
/* -------------------------------------------------------------------------- */

/** The measured two-option agent: allow/deny, answered with the request's own ids. */
type TwoOptionRequest = { tool: string; toolCallId?: string; options?: Array<{ id: string }> };
type TwoOptionAction = 'allow' | 'deny';

const twoOptionStrategy: ApprovalStrategy<TwoOptionRequest, TwoOptionAction> = {
  provider: 'agy',
  toolName: (request) => request.tool,
  toolCallId: (request) => request.toolCallId ?? null,
  input: (request) => request,
  unattendedAction: 'deny',
  timeoutAction: 'deny',
  cancelledAction: 'deny',
  clientAction: (decision) => (decision.allow === true ? 'allow' : 'deny'),
  buildResult: (request, settlement) => {
    const optionId = settlement.action === 'allow' ? request.options?.[0]?.id : request.options?.[1]?.id;
    return optionId
      ? { outcome: { outcome: 'selected', optionId } }
      : { outcome: { outcome: 'cancelled' } };
  },
  unattendedNotification: ({ requestId, appSessionId }) => ({
    kind: 'action_required',
    code: 'permission.unattended_refused',
    sessionId: appSessionId,
    dedupeKey: `two-option:unattended:${appSessionId}:${requestId}`,
  }),
};

/** A three-option protocol: allow once / always allow / reject, with distinct ids. */
type ThreeOptionRequest = { tool: string; toolCallId?: string };
type ThreeOptionAction = 'allow' | 'allow_always' | 'reject';

const threeOptionStrategy: ApprovalStrategy<ThreeOptionRequest, ThreeOptionAction> = {
  provider: 'codebuddy',
  toolName: (request) => request.tool,
  toolCallId: (request) => request.toolCallId ?? null,
  input: (request) => request,
  unattendedAction: 'reject',
  timeoutAction: 'reject',
  cancelledAction: 'reject',
  clientAction: (decision) => {
    if (decision.allow !== true) return 'reject';
    return decision.scope === 'always' ? 'allow_always' : 'allow';
  },
  buildResult: (_request, settlement) => ({
    outcome: {
      outcome: 'selected',
      optionId: settlement.action === 'reject'
        ? 'no'
        : settlement.action === 'allow_always' ? 'always' : 'once',
    },
  }),
};

/* -------------------------------------------------------------------------- */
/* Rig                                                                        */
/* -------------------------------------------------------------------------- */

type Rig<Request, Action extends string> = {
  broker: ApprovalBroker<Request, Action>;
  services: ReturnType<typeof createApprovalRequestsService>;
  writer: ProviderRuntimeWriter & { frames: AnyRecord[] };
  state: { connected: number };
  answers: AnyRecord[];
  respond: (result: AnyRecord) => void;
};

/** One broker with an isolated registry and a controllable browser count. */
function createRig<Request, Action extends string>(
  strategy: ApprovalStrategy<Request, Action>,
  options: { approvalTimeoutMs?: number; maxRecordedResolutions?: number } = {},
): Rig<Request, Action> {
  const services = createApprovalRequestsService();
  const writer = createWriter();
  const state = { connected: 1 };
  const answers: AnyRecord[] = [];
  const broker = createApprovalBroker(strategy, {
    writerFor: () => writer,
    connectedClientCount: () => state.connected,
    approvalRequests: services,
    ...(options.approvalTimeoutMs !== undefined ? { approvalTimeoutMs: options.approvalTimeoutMs } : {}),
    ...(options.maxRecordedResolutions !== undefined
      ? { maxRecordedResolutions: options.maxRecordedResolutions }
      : {}),
  });
  return {
    broker,
    services,
    writer,
    state,
    answers,
    respond: (result) => {
      answers.push(result);
    },
  };
}

const SESSION = 'shared-broker-session';
const twoOptionRequest = (): TwoOptionRequest => ({
  tool: 'run_command',
  toolCallId: 'call-1',
  options: [{ id: 'yes-allow' }, { id: 'yes-deny' }],
});

/** The settlement a test reads back for one session. */
function settlementOf<Action extends string>(
  broker: ApprovalBroker<unknown, Action>,
  sessionId: string,
): { action: Action; decidedBy: string } | null {
  const records = broker.resolvedFor(sessionId);
  const last = records[records.length - 1];
  return last ? { action: last.action, decidedBy: last.decidedBy } : null;
}

/**
 * The discriminating reading: the newest settlement must name this action and
 * channel, and the session must have nothing left pending.
 */
function assertSettled<Action extends string>(
  broker: ApprovalBroker<unknown, Action>,
  sessionId: string,
  expected: { action: Action; decidedBy: string },
): void {
  assert.equal(broker.pendingFor(sessionId).length, 0, `session ${sessionId} still has a pending request`);
  const settled = settlementOf(broker, sessionId);
  assert.deepEqual(settled, expected, `session ${sessionId} settlement`);
}

/** Parses the request id the broker put on its permission card. */
function requestIdOf(writer: { frames: AnyRecord[] }): string {
  const frame = permissionFrame(writer);
  assert.ok(frame, 'the broker must have drawn a permission card');
  return String(frame.requestId);
}

/* -------------------------------------------------------------------------- */
/* Arms                                                                       */
/* -------------------------------------------------------------------------- */

test('(a) nobody connected: refused at once, recorded, no card', () => {
  const rig = createRig(twoOptionStrategy);
  rig.state.connected = 0;

  rig.broker.handle({ appSessionId: SESSION, rpcId: 1, rpcKey: 'h:1', request: twoOptionRequest(), respond: rig.respond });

  assert.equal(rig.answers.length, 1, 'the unattended answer must be written synchronously');
  assert.deepEqual(rig.answers[0], { outcome: { outcome: 'selected', optionId: 'yes-deny' } });
  assert.equal(permissionFrame(rig.writer), null, 'an unattended request must not draw a card');
  assert.equal(rig.broker.pendingFor(SESSION).length, 0);
  assertSettled(rig.broker, SESSION, { action: 'deny', decidedBy: 'unattended' });
  assert.ok(
    rig.broker.notificationsFor(SESSION).some((event) => event.code === 'permission.unattended_refused'),
    'an unattended refusal must be announced',
  );
});

test('(b) a connected client that never answers times out as a refusal', async () => {
  const rig = createRig(twoOptionStrategy, { approvalTimeoutMs: 60 });
  rig.broker.handle({ appSessionId: SESSION, rpcId: 2, request: twoOptionRequest(), respond: rig.respond });

  await waitFor(() => rig.answers.length === 1, 'the timeout answer');

  assert.deepEqual(rig.answers[0], { outcome: { outcome: 'selected', optionId: 'yes-deny' } });
  assertSettled(rig.broker, SESSION, { action: 'deny', decidedBy: 'timeout' });
  assert.equal(rig.services.getPendingApprovalsForSession(SESSION).length, 0);
});

test('(c) a client decision settles as client and writes that strategy result', async () => {
  const rig = createRig(twoOptionStrategy);
  rig.broker.handle({ appSessionId: SESSION, rpcId: 3, request: twoOptionRequest(), respond: rig.respond });

  await waitFor(() => permissionFrame(rig.writer) !== null, 'the permission card');
  rig.services.resolveToolApproval(requestIdOf(rig.writer), { allow: true });
  await waitFor(() => rig.answers.length === 1, 'the client answer');

  assert.deepEqual(rig.answers[0], { outcome: { outcome: 'selected', optionId: 'yes-allow' } });
  assertSettled(rig.broker, SESSION, { action: 'allow', decidedBy: 'client' });
});

test('(d) a repeated rpc key is one card and one answer', async () => {
  const rig = createRig(twoOptionStrategy);
  const request = twoOptionRequest();
  rig.broker.handle({ appSessionId: SESSION, rpcId: 7, rpcKey: 'host:7', request, respond: rig.respond });
  rig.broker.handle({ appSessionId: SESSION, rpcId: 7, rpcKey: 'host:7', request, respond: rig.respond });

  await waitFor(() => permissionFrame(rig.writer) !== null, 'the first permission card');
  assert.equal(framesOfKind(rig.writer, 'permission_request').length, 1, 'a duplicate frame must not draw a second card');
  assert.equal(rig.broker.pendingFor(SESSION).length, 1);

  rig.services.resolveToolApproval(requestIdOf(rig.writer), { allow: true });
  await waitFor(() => rig.answers.length === 1, 'the single answer');
  await waitFor(() => rig.broker.pendingFor(SESSION).length === 0, 'the wait to clear');
  assert.equal(rig.answers.length, 1, 'the duplicate must not be answered twice');
  assert.equal(rig.broker.resolvedFor(SESSION).length, 1);
});

test('(e) settleSession and settleAll drain every parked wait', async () => {
  const rig = createRig(twoOptionStrategy, { approvalTimeoutMs: 5_000 });
  rig.broker.handle({ appSessionId: 'session-a', rpcId: 10, request: twoOptionRequest(), respond: rig.respond });
  rig.broker.handle({ appSessionId: 'session-b', rpcId: 11, request: twoOptionRequest(), respond: rig.respond });
  await waitFor(() => rig.broker.allPending().length === 2, 'two parked requests');

  await rig.broker.settleSession('session-a');
  assert.equal(rig.broker.pendingFor('session-a').length, 0);
  assertSettled(rig.broker, 'session-a', { action: 'deny', decidedBy: 'cancelled' });
  assert.equal(rig.broker.pendingFor('session-b').length, 1, 'the other session must not be settled');

  await Promise.race([
    rig.broker.settleAll(),
    wait(2_000).then(() => {
      throw new Error('settleAll hung on a parked wait');
    }),
  ]);
  assert.equal(rig.broker.allPending().length, 0, 'settleAll must drain every session');
  assertSettled(rig.broker, 'session-b', { action: 'deny', decidedBy: 'cancelled' });
  assert.equal(rig.answers.length, 2, 'each drained wait answers exactly once');
});

test('(f) two strategy objects drive one owner and keep their own result shapes', async () => {
  const two = createRig(twoOptionStrategy);
  two.broker.handle({ appSessionId: 'two', rpcId: 20, request: twoOptionRequest(), respond: two.respond });
  await waitFor(() => permissionFrame(two.writer) !== null, 'the two-option card');
  two.services.resolveToolApproval(requestIdOf(two.writer), { allow: true });
  await waitFor(() => two.answers.length === 1, 'the two-option answer');

  const three = createRig(threeOptionStrategy);
  three.broker.handle({
    appSessionId: 'three',
    rpcId: 21,
    request: { tool: 'Bash', toolCallId: 'call-3' },
    respond: three.respond,
  });
  await waitFor(() => permissionFrame(three.writer) !== null, 'the three-option card');
  three.services.resolveToolApproval(requestIdOf(three.writer), { allow: true, scope: 'always' });
  await waitFor(() => three.answers.length === 1, 'the three-option answer');

  assert.deepEqual(two.answers[0], { outcome: { outcome: 'selected', optionId: 'yes-allow' } });
  assert.deepEqual(three.answers[0], { outcome: { outcome: 'selected', optionId: 'always' } });
  assertSettled(two.broker, 'two', { action: 'allow', decidedBy: 'client' });
  assertSettled(three.broker, 'three', { action: 'allow_always', decidedBy: 'client' });
});

test('(g) the shared layer carries no provider-id literal', () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const base = path.join(here, '..', 'shared', 'base');
  const sharedFiles = ['approval-broker.ts', 'approval-broker.contract.ts', 'approval-broker-state.ts'];
  for (const name of sharedFiles) {
    const text = readFileSync(path.join(base, name), 'utf8');
    assert.doesNotMatch(
      text,
      /(['"])(?:claude|codex|cursor|opencode|agy|codebuddy|dsh)\1/,
      `${name} must not name a provider id`,
    );
    assert.doesNotMatch(
      text,
      /(?:===|!==)\s*(['"])(?:claude|codex|cursor|opencode|agy|codebuddy|dsh)\1/,
      `${name} must not branch on a provider id`,
    );
  }
});

test('(h) the criterion discriminates: a wrong channel or leftover pending throws', async () => {
  const rig = createRig(twoOptionStrategy);
  rig.state.connected = 0;
  rig.broker.handle({ appSessionId: SESSION, rpcId: 30, request: twoOptionRequest(), respond: rig.respond });

  assert.throws(
    () => assertSettled(rig.broker, SESSION, { action: 'deny', decidedBy: 'timeout' }),
    /settlement/,
    'an unattended refusal must not read as a timeout',
  );
  assertSettled(rig.broker, SESSION, { action: 'deny', decidedBy: 'unattended' });

  const parked = createRig(twoOptionStrategy, { approvalTimeoutMs: 5_000 });
  parked.broker.handle({ appSessionId: 'parked', rpcId: 31, request: twoOptionRequest(), respond: parked.respond });
  assert.throws(
    () => assertSettled(parked.broker, 'parked', { action: 'deny', decidedBy: 'unattended' }),
    /pending/,
    'a still-pending request must not read as settled',
  );
  await parked.broker.settleAll();
});

test('(i) the retained settled window stops at its configured capacity', async () => {
  const rig = createRig(twoOptionStrategy, { maxRecordedResolutions: 2 });
  for (let index = 0; index < 3; index += 1) {
    rig.broker.handle({
      appSessionId: SESSION,
      rpcId: 40 + index,
      request: { ...twoOptionRequest(), toolCallId: `call-${index}` },
      respond: rig.respond,
    });
    await waitFor(() => framesOfKind(rig.writer, 'permission_request').length === index + 1, `card ${index + 1}`);
    const cards = framesOfKind(rig.writer, 'permission_request');
    rig.services.resolveToolApproval(String(cards[cards.length - 1].requestId), { allow: true });
    await waitFor(() => rig.answers.length === index + 1, `answer ${index + 1}`);
  }
  assert.equal(rig.broker.retainedLimit, 2);
  assert.equal(rig.broker.resolvedFor(SESSION).length, 2, 'the third settlement evicts the oldest');
  assert.deepEqual(rig.broker.sessionsWithActivity(), [SESSION]);
});
