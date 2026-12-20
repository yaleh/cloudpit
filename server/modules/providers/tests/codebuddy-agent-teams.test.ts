/**
 * codebuddy Agent Teams Phase 1→2: team observation, member attribution and an
 * unattended wake-up turn.
 *
 * The wire shapes asserted here are the ones measured from the shipped
 * `@tencent-ai/codebuddy-code` 2.190.0 (`AcpTeamBridge`, `DetachedSseBridge`,
 * `InFlightTurnTracker`):
 *
 *   · `session_info_update._meta["codebuddy.ai/teamUpdate"]` —
 *     `{type, teamName, members?, isAutoTeam?, hasLiveMembers?}` with
 *     `TeamMemberStatus` rows.
 *   · `_meta["codebuddy.ai/memberEvent"]` = the teammate nickname, and
 *     `_meta["codebuddy.ai/parentToolCallId"]` = an explicit parent tool call.
 *   · `_meta["codebuddy.ai/turn"] = {phase, turnId, promptId?}` fences, plus a
 *     `session_end` update.
 *   · a `<teammate-message teammate_id summary>` user chunk.
 *   · `toolCall._meta` naming `isTeamMember`/`memberName`/`agentColor`.
 *
 * The hermetic arms drive the product's spawn path through the committed fake
 * executable. The last arm repeats the shipped 2.190.0 capability row against
 * its measurement ledger through the existing `assertResidentFeatureMatrix`,
 * so a team flag flipped without a reading reds here.
 *
 * Run directly:
 *   npx tsx --tsconfig server/tsconfig.json --test \
 *     server/modules/providers/tests/codebuddy-agent-teams.test.ts
 */
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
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

process.env.JWT_SECRET ??= 'codebuddy-agent-teams-test-secret';
delete process.env.VITE_IS_PLATFORM;

const {
  applyCodebuddyTeamUpdate,
  isCodebuddyTeammateTranscript,
  parseCodebuddyTeammateMessage,
  readCodebuddyAgentPhase,
  readCodebuddyAgentSpawn,
  readCodebuddyMemberEvent,
  readCodebuddyTeamUpdate,
  readCodebuddyTurnFence,
} = await import('@/modules/providers/list/codebuddy/acp/codebuddy-team-protocol.js');
const { CodebuddyHostDriver } = await import(
  '@/modules/providers/list/codebuddy/host/codebuddy-host-driver.js'
);
const {
  CodebuddyAcpConnection,
  spawnCodebuddyAcpTransport,
} = await import('@/modules/providers/list/codebuddy/acp/codebuddy-acp-transport.js');
const { CodebuddySessionSynchronizer, CodebuddySessionsProvider } = await import(
  '@/modules/providers/list/codebuddy/sessions/codebuddy-sessions.js'
);
const { initializeDatabase, closeConnection } = await import('@/modules/database/index.js');
const { providerCapabilitiesService } = await import(
  '@/modules/providers/services/provider-capabilities.service.js'
);
type Frame = Record<string, unknown>;

const teamUpdateFrame = (body: Record<string, unknown>): Frame => ({
  sessionUpdate: 'session_info_update',
  _meta: { 'codebuddy.ai/teamUpdate': body },
});

// ---------------------------------------------------------------------------
// Pure readings
// ---------------------------------------------------------------------------

test('teamUpdate decodes every measured event type and keeps the member roster', () => {
  const created = readCodebuddyTeamUpdate(teamUpdateFrame({ type: 'team_created', teamName: 'alpha' }));
  assert.deepEqual(created, {
    type: 'team_created',
    teamName: 'alpha',
    members: null,
    isAutoTeam: null,
    hasLiveMembers: null,
  });

  const change = readCodebuddyTeamUpdate(teamUpdateFrame({
    type: 'member_status_change',
    teamName: 'alpha',
    isAutoTeam: false,
    hasLiveMembers: true,
    members: [{ name: 'worker', agentType: 'general-purpose', color: '#f59e0b', description: 'Build widgets', status: 'running', taskId: 't1', sessionId: 's1' }],
  }));
  assert.ok(change);
  assert.equal(change.type, 'member_status_change');
  assert.equal(change.members?.[0].name, 'worker');
  assert.equal(change.members?.[0].color, '#f59e0b');
  assert.equal(change.members?.[0].status, 'running');

  for (const type of ['team_busy', 'team_idle', 'team_deleted']) {
    const reading = readCodebuddyTeamUpdate(teamUpdateFrame({ type, teamName: 'alpha' }));
    assert.equal(reading?.type, type);
  }
  // A type this build does not know is not a team frame.
  assert.equal(readCodebuddyTeamUpdate(teamUpdateFrame({ type: 'team_unknown' })), null);
  assert.equal(readCodebuddyTeamUpdate({ sessionUpdate: 'agent_message_chunk' }), null);
});

test('team state folds busy/idle/deleted and roster snapshots without mutating', () => {
  const created = applyCodebuddyTeamUpdate(null, {
    type: 'team_created', teamName: 'alpha', members: null, isAutoTeam: null, hasLiveMembers: null,
  });
  assert.ok(created);
  assert.equal(created.busy, false);

  const busy = applyCodebuddyTeamUpdate(created, {
    type: 'member_status_change',
    teamName: 'alpha',
    isAutoTeam: false,
    hasLiveMembers: true,
    members: [{ name: 'worker', agentType: null, color: null, description: null, status: 'running', taskId: null, sessionId: null }],
  });
  assert.ok(busy);
  assert.equal(busy.busy, true, 'a roster with a live member is busy');
  assert.equal(busy.members.length, 1);

  const signalledBusy = applyCodebuddyTeamUpdate(busy, {
    type: 'team_busy', teamName: 'alpha', members: null, isAutoTeam: null, hasLiveMembers: null,
  });
  assert.equal(signalledBusy?.busy, true);

  const idle = applyCodebuddyTeamUpdate(signalledBusy, {
    type: 'team_idle', teamName: 'alpha', members: null, isAutoTeam: null, hasLiveMembers: false,
  });
  assert.equal(idle?.busy, false, 'team_idle ends the busy reading');
  assert.equal(busy.busy, true, 'the previous state is untouched (pure fold)');

  const deleted = applyCodebuddyTeamUpdate(idle, {
    type: 'team_deleted', teamName: 'alpha', members: null, isAutoTeam: null, hasLiveMembers: null,
  });
  assert.equal(deleted, null);
});

test('the turn fence decodes started/ended and the session_end terminal', () => {
  const started = readCodebuddyTurnFence({
    sessionUpdate: 'session_info_update',
    _meta: {
      'codebuddy.ai/turn': { phase: 'started', turnId: 7, promptId: 'p-1' },
      'codebuddy.ai/conversationRequestId': 'p-1',
    },
  });
  assert.deepEqual(started, { phase: 'started', turnId: 7, promptId: 'p-1', sessionEnd: false });

  const ended = readCodebuddyTurnFence({
    sessionUpdate: 'session_info_update',
    _meta: { 'codebuddy.ai/turn': { phase: 'ended', turnId: 7 } },
  });
  assert.deepEqual(ended, { phase: 'ended', turnId: 7, promptId: null, sessionEnd: false });

  assert.deepEqual(
    readCodebuddyTurnFence({ sessionUpdate: 'session_end' }),
    { phase: 'ended', turnId: null, promptId: null, sessionEnd: true },
  );
  assert.equal(readCodebuddyTurnFence({ sessionUpdate: 'agent_message_chunk' }), null);
});

test('the agent phase (the real build\'s fence-less turn signal) is readable', () => {
  const frame = (phase: string) => ({
    sessionUpdate: 'session_info_update',
    _meta: { 'codebuddy.ai/agentPhase': { phase, startedAt: 1 } },
  });
  assert.equal(readCodebuddyAgentPhase(frame('preparing')), 'preparing');
  assert.equal(readCodebuddyAgentPhase(frame('tool_executing')), 'tool_executing');
  assert.equal(readCodebuddyAgentPhase(frame('idle')), 'idle');
  assert.equal(readCodebuddyAgentPhase({ sessionUpdate: 'agent_message_chunk' }), null);
});

test('memberEvent and Agent-spawn metadata decode the measured join keys', () => {
  assert.deepEqual(readCodebuddyMemberEvent({
    sessionUpdate: 'tool_call',
    _meta: { 'codebuddy.ai/memberEvent': 'worker', 'codebuddy.ai/parentToolCallId': 'agent-call-1' },
  }), { memberName: 'worker', parentToolCallId: 'agent-call-1', historyItemId: null });

  assert.equal(readCodebuddyMemberEvent({ sessionUpdate: 'tool_call', _meta: {} }), null);

  assert.deepEqual(readCodebuddyAgentSpawn({
    sessionUpdate: 'tool_call',
    _meta: {
      'codebuddy.ai/memberName': 'worker',
      'codebuddy.ai/subagentType': 'general-purpose',
      'codebuddy.ai/description': 'Build widgets',
    },
  }), { memberName: 'worker', subagentType: 'general-purpose', description: 'Build widgets' });

  // The identity is only on the spawning frame, never on a member's own call.
  assert.equal(readCodebuddyAgentSpawn({
    sessionUpdate: 'tool_call',
    _meta: { 'codebuddy.ai/memberEvent': 'worker' },
  }), null);
});

test('a teammate-message user chunk parses its sender, summary and payload text', () => {
  const dm = parseCodebuddyTeammateMessage(
    '<teammate-message teammate_id="worker" message_id="m1" kind="dm" channel="agent-home" summary="Build finished">\n{"text":"All widgets built","summary":"Build finished"}\n</teammate-message>',
  );
  assert.deepEqual(dm, { from: 'worker', summary: 'Build finished', content: 'All widgets built' });

  // The channel form has a different attribute set but the same envelope.
  const channel = parseCodebuddyTeammateMessage(
    '  <teammate-message teammate_id="worker" kind="channel" channel_id="c1" channel_name="home" round="2">{"text":"status update"}</teammate-message>',
  );
  assert.deepEqual(channel, { from: 'worker', summary: null, content: 'status update' });

  // Plain prose (a build that does not JSON-encode the payload) still parses.
  assert.deepEqual(
    parseCodebuddyTeammateMessage('<teammate-message teammate_id="w">hello</teammate-message>'),
    { from: 'w', summary: null, content: 'hello' },
  );

  assert.equal(parseCodebuddyTeammateMessage('just a normal user message'), null);
  assert.equal(parseCodebuddyTeammateMessage('<task-notification></task-notification>'), null);
});

test('a persisted teammate user row is not repainted as the reader\'s own turn', () => {
  const provider = new CodebuddySessionsProvider();
  const [message] = provider.normalizeMessage({
    type: 'message',
    role: 'user',
    id: 'm-7',
    content: [{
      type: 'input_text',
      text: '<teammate-message teammate_id="worker" summary="Build finished">{"text":"All widgets built"}</teammate-message>',
    }],
  }, 'lead-session');
  assert.ok(message);
  assert.equal(message.content, 'All widgets built');
  assert.deepEqual(message.origin, { trigger: 'cross-session', sender: 'worker' });
  assert.equal(message.teammateFrom, 'worker');
  assert.equal(message.teammateSummary, 'Build finished');

  // An ordinary user row keeps no origin.
  const [plain] = provider.normalizeMessage({
    type: 'message', role: 'user', id: 'm-8',
    content: [{ type: 'input_text', text: 'build it' }],
  }, 'lead-session');
  assert.equal(plain.origin, undefined);
});

test('a teammate transcript is detected from any session-meta marker', () => {
  assert.equal(isCodebuddyTeammateTranscript([
    { type: 'session-meta', meta: { parentSessionId: 'lead-session' } },
  ]), true);
  assert.equal(isCodebuddyTeammateTranscript([
    { type: 'session-meta', meta: { isTeamMember: true } },
  ]), true);
  assert.equal(isCodebuddyTeammateTranscript([
    { type: 'session-meta', meta: { teamContext: { teamName: 'alpha', memberName: 'worker' } } },
  ]), true);
  assert.equal(isCodebuddyTeammateTranscript([
    { type: 'session-meta', meta: { isTeamLead: true, teamName: 'alpha' } },
    { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'lead' }] },
  ]), false);
});

// ---------------------------------------------------------------------------
// Driver rig
// ---------------------------------------------------------------------------

type OpenTurnInput = {
  provider: string;
  appSessionId: string;
  providerSessionId: string | null;
  userId: string | number | null;
  sessionName?: string | null;
  kind: 'delivered' | 'unattended';
};

function createContext(): ProviderRuntimeContext {
  return {
    resolveProviderSessionId: () => null,
    resolveResumeModel: (_sessionId: string, requestedModel: string | null) => requestedModel ?? null,
    getProviderModels: async () => [],
    normalizeMessage: (raw: unknown) => raw,
    isProviderInstalled: async () => true,
  } as unknown as ProviderRuntimeContext;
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

function createWriter(userId: string | number | null = 'user-1'): ProviderRuntimeWriter & { frames: Frame[] } {
  const frames: Frame[] = [];
  return {
    frames,
    userId,
    send(data: unknown): void {
      frames.push(data as Frame);
    },
    setSessionId(): void {},
  };
}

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
    hostId: `codebuddy-teams-host-${appSessionId}`,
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

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(
  predicate: () => boolean,
  label: string,
  timeoutMs = 4_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await wait(25);
  }
  assert.ok(predicate(), `timed out waiting for ${label}`);
}

async function createFakeRig(options: {
  appSessionId?: string;
  env?: NodeJS.ProcessEnv;
  permission?: { connectedClientCount?: () => number };
  openTurn?: (input: OpenTurnInput) => { runId: string; writer: ProviderRuntimeWriter } | null;
} = {}) {
  const appSessionId = options.appSessionId ?? 'codebuddy-teams-session';
  const sandbox = await createFakeCodebuddySandbox({ authenticated: true, env: options.env });
  const driver = new CodebuddyHostDriver({
    launch: { command: sandbox.executable, args: ['--acp'], cwd: sandbox.dir, env: sandbox.env },
    interruptGraceMs: 500,
    permission: options.permission ?? { connectedClientCount: () => 0 },
    ...(options.openTurn
      ? {
          host: {
            openHost: async () => {
              throw new Error('the rig starts its host directly');
            },
            snapshot: () => ({ hosts: [], closed: [] }),
            openTurn: options.openTurn,
          } as never,
        }
      : {}),
    createConnection: (launch) => new CodebuddyAcpConnection({
      launch,
      createTransport: (transportLaunch) => spawnCodebuddyAcpTransport(transportLaunch),
    }),
  });
  const host = createHost(appSessionId);
  await driver.startHost(host, createSink());
  await driver.bind(host, [...host.bindings.values()][0]);
  return {
    driver,
    host,
    appSessionId,
    sandbox,
    dispose: async () => {
      await driver.closeHost(host, 'user').catch(() => undefined);
      await sandbox.dispose();
    },
  };
}

// ---------------------------------------------------------------------------
// Phase 1 driver arms
// ---------------------------------------------------------------------------

test('a team turn exposes the roster, the Agent container and member attribution', async () => {
  const rig = await createFakeRig({ appSessionId: 'codebuddy-teams-member' });
  try {
    const writer = createWriter();
    await rig.driver.run(
      rig.appSessionId,
      { command: 'FAKE_CODEBUDDY_TEAM', options: { cwd: rig.sandbox.dir } },
      writer,
      createContext(),
    );

    const reading = rig.driver.readSession(rig.appSessionId);
    assert.equal(reading.team?.teamName, 'alpha');
    assert.equal(reading.team?.busy, true);
    assert.equal(reading.team?.members[0]?.name, 'worker');
    assert.equal(reading.team?.members[0]?.color, '#f59e0b');

    const byToolId = (id: string) => writer.frames.filter((frame) => frame.toolId === id);

    const spawn = writer.frames.find(
      (frame) => frame.kind === 'tool_use' && frame.toolId === 'team-agent-call-1',
    );
    assert.ok(spawn, 'the Agent spawn row must be forwarded');
    assert.equal(spawn.toolName, 'Agent');
    assert.equal(spawn.parentToolUseId, undefined, 'the container itself is not a child row');
    const subagent = spawn.subagent as Frame | undefined;
    assert.equal(subagent?.name, 'worker');
    assert.equal(subagent?.type, 'general-purpose');
    assert.equal(subagent?.description, 'Build widgets');
    assert.equal(subagent?.color, '#f59e0b');
    assert.equal(subagent?.status, 'running');

    const memberTool = writer.frames.find(
      (frame) => frame.kind === 'tool_use' && frame.toolId === 'member-tool-1',
    );
    assert.ok(memberTool, "a member's own tool row must be forwarded");
    assert.equal(memberTool.parentToolUseId, 'team-agent-call-1');

    const memberText = writer.frames.find(
      (frame) => frame.kind === 'stream_delta' && frame.content === 'worker: listing done',
    );
    assert.ok(memberText);
    assert.equal(memberText.parentToolUseId, 'team-agent-call-1');

    // The explicit parent wins over the member→container join.
    assert.equal(byToolId('member-inner-1')[0]?.parentToolUseId, 'member-tool-1');

    const teammate = writer.frames.find(
      (frame) => frame.kind === 'text' && frame.content === 'All widgets built',
    );
    assert.ok(teammate, 'the teammate envelope must normalize to its payload');
    assert.equal(teammate.role, 'user');
    assert.deepEqual(teammate.origin, { trigger: 'cross-session', sender: 'worker' });
    assert.equal(teammate.teammateFrom, 'worker');
    assert.equal(teammate.teammateSummary, 'Build finished');
  } finally {
    await rig.dispose();
  }
});

test('team frames arriving with no active turn are not dropped (roster → busy → idle → deleted)', async () => {
  const rig = await createFakeRig({
    appSessionId: 'codebuddy-teams-idle',
    env: { FAKE_CODEBUDDY_TEAM_IDLE_SEQUENCE: '1', FAKE_CODEBUDDY_TEAM_IDLE_DELAY_MS: '100', FAKE_CODEBUDDY_TEAM_IDLE_STEP_MS: '200' },
  });
  try {
    await rig.driver.run(
      rig.appSessionId,
      { command: 'Reply with only the word OK', options: { cwd: rig.sandbox.dir } },
      createWriter(),
      createContext(),
    );

    await waitFor(
      () => rig.driver.readSession(rig.appSessionId).team?.busy === true,
      'the busy roster after the delivered turn settled',
    );
    const busy = rig.driver.readSession(rig.appSessionId);
    assert.equal(busy.team?.teamName, 'idle-team');
    assert.equal(busy.team?.members[0]?.name, 'idle-worker');
    assert.equal(busy.busy, true, 'a live teammate keeps the reading non-idle');

    await waitFor(
      () => rig.driver.readSession(rig.appSessionId).team?.busy === false,
      'the team_idle signal',
    );

    await waitFor(
      () => rig.driver.readSession(rig.appSessionId).team === null,
      'the team_deleted signal',
    );
    assert.equal(rig.driver.readSession(rig.appSessionId).busy, false);
  } finally {
    await rig.dispose();
  }
});

test('a member permission request carries its teammate attribution', async () => {
  const rig = await createFakeRig({
    appSessionId: 'codebuddy-teams-permission',
    env: { FAKE_CODEBUDDY_PERMISSION_MEMBER: 'worker' },
  });
  try {
    await rig.driver.run(
      rig.appSessionId,
      {
        command: 'run exactly this bash command echo PERM',
        // A resident turn that states no mode runs trusted; pick the mode that
        // really asks so the permission path is exercised.
        options: { cwd: rig.sandbox.dir, permissionMode: 'default' },
      },
      // No account id: the unattended refusal's notification path is skipped,
      // which keeps this arm to the approval reading it is about.
      createWriter(null),
      createContext(),
    );

    const resolved = rig.driver.permissions.resolvedFor(rig.appSessionId);
    const record = resolved.find((entry) => entry.toolCallId !== null);
    assert.ok(record, 'the unattended request must be settled');
    assert.deepEqual(record.member, { name: 'worker', color: '#10b981', isTeamMember: true });
  } finally {
    await rig.dispose();
  }
});

test('a teammate transcript is not indexed as its own Cloudpit session', async () => {
  const previousDatabasePath = process.env.DATABASE_PATH;
  const root = await mkdtemp(path.join(os.tmpdir(), 'codebuddy-teammate-sync-'));
  try {
    const projectsRoot = path.join(root, 'projects');
    const slug = path.join(projectsRoot, 'tmp-project');
    await mkdir(slug, { recursive: true });
    const leadRows = [
      { type: 'session-meta', sessionId: 'lead-session', cwd: '/tmp/project', meta: { isTeamLead: true, teamName: 'alpha' } },
      { type: 'ai-title', aiTitle: 'Lead' },
      { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'build it' }] },
    ];
    const memberRows = [
      { type: 'session-meta', sessionId: 'worker-session', cwd: '/tmp/project', meta: { teamContext: { teamName: 'alpha', memberName: 'worker' }, parentSessionId: 'lead-session', isTeamMember: true } },
      { type: 'ai-title', aiTitle: 'Worker' },
      { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'do the work' }] },
    ];
    const writeRows = async (sessionId: string, rows: unknown[]) => {
      await writeFile(
        path.join(slug, `${sessionId}.jsonl`),
        rows.map((row) => JSON.stringify(row)).join('\n') + '\n',
      );
    };
    await writeRows('lead-session', leadRows);
    await writeRows('worker-session', memberRows);

    closeConnection();
    process.env.DATABASE_PATH = path.join(root, 'auth.db');
    await initializeDatabase();
    const synchronizer = new CodebuddySessionSynchronizer({ projectsRoot });

    assert.equal(await synchronizer.synchronize(), 1, 'only the lead transcript is indexed');
    assert.equal(
      await synchronizer.synchronizeFile(path.join(slug, 'worker-session.jsonl')),
      null,
      'the watched teammate file is refused too',
    );
    const { sessionsDb } = await import('@/modules/database/index.js');
    const indexed = sessionsDb.getAllSessions()
      .filter((session) => session.provider === 'codebuddy')
      .map((session) => session.session_id);
    assert.deepEqual(indexed, ['lead-session']);
  } finally {
    closeConnection();
    if (previousDatabasePath === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = previousDatabasePath;
    await rm(root, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// Phase 2 driver arms
// ---------------------------------------------------------------------------

test('a turn the process starts by itself opens ONE unattended run and settles it once', async () => {
  const openTurnCalls: OpenTurnInput[] = [];
  const runWriter = createWriter('user-42');
  const rig = await createFakeRig({
    appSessionId: 'codebuddy-teams-unattended',
    env: { FAKE_CODEBUDDY_UNATTENDED_TURN: '1', FAKE_CODEBUDDY_UNATTENDED_DELAY_MS: '100' },
    openTurn: (input) => {
      openTurnCalls.push(input);
      return { runId: 'run-unattended-1', writer: runWriter };
    },
  });
  try {
    const delivered = createWriter('user-42');
    await rig.driver.run(
      rig.appSessionId,
      {
        command: 'Reply with only the word OK',
        options: { cwd: rig.sandbox.dir, sessionSummary: 'Team Lead' },
      },
      delivered,
      createContext(),
    );
    // The delivered turn is over before the process announces its own.
    await waitFor(() => openTurnCalls.length === 1, 'the unattended run to be opened');

    assert.equal(openTurnCalls[0].kind, 'unattended');
    assert.equal(openTurnCalls[0].provider, 'codebuddy');
    assert.equal(openTurnCalls[0].userId, 'user-42');
    assert.equal(openTurnCalls[0].sessionName, 'Team Lead');

    await waitFor(
      () => runWriter.frames.some((frame) => frame.kind === 'complete'),
      'the unattended run to settle',
    );

    assert.equal(openTurnCalls.length, 1, 'the fence must not open a second run');
    const text = runWriter.frames.find(
      (frame) => frame.kind === 'stream_delta' && frame.content === 'WOKEN BY TEAMMATE',
    );
    assert.ok(text, 'the process-originated frames go to the run writer');
    const toolUse = runWriter.frames.find((frame) => frame.kind === 'tool_use' && frame.toolId === 'wake-tool-1');
    assert.ok(toolUse);
    const completes = runWriter.frames.filter((frame) => frame.kind === 'complete');
    assert.equal(completes.length, 1, 'exactly one terminal complete');
    assert.equal(completes[0].exitCode, 0);
    await waitFor(
      () => rig.driver.readSession(rig.appSessionId).busy === false,
      'the session to return to idle',
    );
  } finally {
    await rig.dispose();
  }
});

test('the real build\'s fence-less wake (agentPhase only) still opens and settles one run', async () => {
  const openTurnCalls: OpenTurnInput[] = [];
  const runWriter = createWriter('user-7');
  const rig = await createFakeRig({
    appSessionId: 'codebuddy-teams-phase-wake',
    env: { FAKE_CODEBUDDY_PHASE_WAKE: '1', FAKE_CODEBUDDY_PHASE_WAKE_DELAY_MS: '100' },
    openTurn: (input) => {
      openTurnCalls.push(input);
      return { runId: 'run-phase-wake', writer: runWriter };
    },
  });
  try {
    await rig.driver.run(
      rig.appSessionId,
      { command: 'Reply with only the word OK', options: { cwd: rig.sandbox.dir } },
      createWriter('user-7'),
      createContext(),
    );
    await waitFor(() => openTurnCalls.length === 1, 'the phase-only wake to open a run');
    await waitFor(
      () => runWriter.frames.some((frame) => frame.kind === 'complete'),
      'the phase-only run to settle',
    );
    assert.equal(openTurnCalls.length, 1);
    assert.equal(openTurnCalls[0].kind, 'unattended');
    assert.ok(runWriter.frames.some(
      (frame) => frame.kind === 'stream_delta' && frame.content === 'PHASE WOKEN',
    ));
    assert.equal(runWriter.frames.filter((frame) => frame.kind === 'complete').length, 1);
  } finally {
    await rig.dispose();
  }
});

test('a fence that arrives while a delivered prompt is in flight opens no second run', async () => {
  const openTurnCalls: OpenTurnInput[] = [];
  const rig = await createFakeRig({
    appSessionId: 'codebuddy-teams-busy-fence',
    openTurn: (input) => {
      openTurnCalls.push(input);
      return { runId: 'run-should-not-open', writer: createWriter() };
    },
  });
  try {
    const writer = createWriter();
    await rig.driver.run(
      rig.appSessionId,
      { command: 'FAKE_CODEBUDDY_TURN_FENCE_WHILE_BUSY', options: { cwd: rig.sandbox.dir } },
      writer,
      createContext(),
    );

    assert.deepEqual(openTurnCalls, [], 'an in-flight delivered turn owns the fence');
    const text = writer.frames.find(
      (frame) => frame.kind === 'stream_delta' && frame.content === 'DELIVERED WORK',
    );
    assert.ok(text, 'the delivered writer still receives the turn output');
    assert.equal(
      writer.frames.filter((frame) => frame.kind === 'complete').length,
      1,
      'the delivered turn still settles exactly once',
    );
  } finally {
    await rig.dispose();
  }
});

test('the permission bridge reads member attribution off the request tool call', async () => {
  const { codebuddyPermissionMember } = await import(
    '@/modules/providers/list/codebuddy/acp/codebuddy-permission-bridge.js'
  );
  assert.deepEqual(codebuddyPermissionMember({
    sessionId: 'provider-session',
    options: [{ kind: 'allow_once', optionId: 'allow' }],
    toolCall: {
      toolCallId: 'member-call',
      rawInput: { command: 'ls' },
      _meta: {
        'codebuddy.ai/toolName': 'Bash',
        'codebuddy.ai/isTeamMember': true,
        'codebuddy.ai/memberName': 'worker',
        'codebuddy.ai/agentColor': '#10b981',
      },
    },
  }), { name: 'worker', color: '#10b981', isTeamMember: true });

  // The lead's own request has no member meta and stays unattributed.
  assert.equal(codebuddyPermissionMember({
    toolCall: { toolCallId: 'lead-call', _meta: { 'codebuddy.ai/toolName': 'Bash' } },
  }), null);
});

// ---------------------------------------------------------------------------
// Capability row
// ---------------------------------------------------------------------------

test('the shipped codebuddy row states the team readings it measured', () => {
  const row = providerCapabilitiesService.getProviderCapabilities('codebuddy') as {
    lifecycleModes: string[];
    residentFeatures?: Record<string, unknown>;
  };
  // The full key-set equality against the measurement ledger lives in
  // `codebuddy-resident-features.test.ts` arm (a); this arm pins the two team
  // facts so a flag flipped without a reading reds in the team criterion too.
  assert.equal(row.residentFeatures?.teamObservation, true);
  assert.equal(
    row.residentFeatures?.teamUnattendedWake,
    true,
    'the real 2.191.3 wake-up run is measured: agentPhase leaves idle after the lead turn resolves',
  );
  assert.equal(row.residentFeatures?.unattendedTurns, false, 'a generic self-initiated turn is still not measured');
});
