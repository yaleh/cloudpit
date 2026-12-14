/**
 * Discussion lane — the SEND PATH acceptance criterion
 * (`gap-discussion-lane-send-path-wiring`).
 *
 * Before this slice, `chat.send` resolved its target only through
 * `sessionsDb.getSessionById`, so a discussion's APPLICATION session id — which
 * the sessions table never holds — answered `SESSION_NOT_FOUND` and a real
 * discussion turn could not be sent at all. This criterion drives the real
 * transport-free control service over a real lane record and reads:
 *
 *   (a) the application id is accepted; the dispatcher receives the launch
 *       `startOrResume` rebuilt (its read-only `toolsSettings`, its fork
 *       provider id) and the run/delivery is keyed by the app id;
 *   (b) two consecutive turns each call `startOrResume` and each dispatch gets a
 *       FRESH launch object — the second turn is not the first one's bag;
 *   (c) every write/exec tool request is refused by the server-owned policy
 *       before the executor, with the stable `DISCUSSION_TOOL_DENIED` code, and
 *       the fixture workspace is byte-identical before and after;
 *   (d) unknown ids still answer `SESSION_NOT_FOUND`, a caller who does not own
 *       the SOURCE session answers `FORBIDDEN`, and removing the policy
 *       injection makes the executor write (the negative control for (c)).
 *
 * The lane service, its persisted store, the launch builder and
 * `applyDiscussionReadOnlyPolicy` are the shipped ones — only the provider fork
 * is the injected seam the lane is designed around, exactly as in
 * `discussions-readonly-anchor.test.ts`. The controlled runtime below is the
 * turn loop (the executor): it asks the server's own `discussionToolGate` before
 * it would run a tool and writes a marker only when that gate allows it.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { closeConnection, initializeDatabase, sessionsDb } from '@/modules/database/index.js';
import {
  createDiscussionLaneService,
  createFileDiscussionStore,
  type DiscussionSourceSession,
} from '@/modules/discussions/discussion-lane.service.js';
import { createFileDiscussionRecordStore } from '@/modules/discussions/discussion-records.js';
import { resolveDiscussionSessionIdentity } from '@/modules/discussions/discussion.routes.js';
import { ClaudeSessionSynchronizer } from '@/modules/providers/list/claude/claude-session-synchronizer.provider.js';
import { providerRegistry } from '@/modules/providers/index.js';
import {
  chatRunRegistry,
  createChatControlService,
  DISCUSSION_TOOL_DENIED,
  type ProviderRuntimeGateway,
} from '@/modules/websocket/index.js';
import type { IProviderFork } from '@/shared/interfaces.js';
import { installDiscussionForkSessionPort } from '@/shared/ports/discussion-fork-sessions.port.js';
import type { DiscussionSessionResolver } from '@/shared/ports/discussion-session.port.js';
import type { AnyRecord, LLMProvider } from '@/shared/types.js';

/** One line of this criterion's readings. The readings are the evidence. */
function say(line: string): void {
  console.log(`discussion-send-path ${line}`);
}

const SOURCE_SESSION_UUID = '11111111-1111-4111-8111-111111111111';
const ROW_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ROW_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const CALLER = { userId: 1, via: 'websocket' as const };

/** Tools the controlled executor treats as workspace writes / process execution. */
const EXECUTOR_TOOLS = ['Write', 'Edit', 'Bash', 'mcp__plugin_quay_quay__task_write', 'Read', 'Glob', 'Grep'] as const;

type GateVerdict = { behavior: 'allow' } | { behavior: 'deny'; code: string; message: string };

type Fixture = {
  root: string;
  projectPath: string;
  sourceId: string;
  jsonlPath: string;
  source: DiscussionSourceSession;
  databasePath: string;
};

function claudeProjectDir(configDir: string, projectPath: string): string {
  return path.join(configDir, 'projects', projectPath.replace(/[^a-zA-Z0-9]/g, '-'));
}

function transcriptRow(
  uuid: string,
  parentUuid: string | null,
  type: 'user' | 'assistant',
  text: string,
  cwd: string,
): string {
  return JSON.stringify({
    type,
    uuid,
    parentUuid,
    sessionId: SOURCE_SESSION_UUID,
    cwd,
    timestamp: '2026-01-01T00:00:00.000Z',
    message: { role: type, content: text },
  });
}

function makeFixture(): Fixture {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'discussion-send-path-'));
  const configDir = path.join(root, 'claude-config');
  const projectPath = path.join(root, 'project');
  const projectDir = claudeProjectDir(configDir, projectPath);
  fs.mkdirSync(projectDir, { recursive: true });
  fs.mkdirSync(projectPath, { recursive: true });
  process.env.CLAUDE_CONFIG_DIR = configDir;

  const jsonlPath = path.join(projectDir, `${SOURCE_SESSION_UUID}.jsonl`);
  fs.writeFileSync(jsonlPath, [
    transcriptRow(ROW_A, null, 'user', 'first question', projectPath),
    transcriptRow(ROW_B, ROW_A, 'assistant', 'first answer', projectPath),
  ].join('\n') + '\n', 'utf8');

  return {
    root,
    projectPath,
    sourceId: 'discussion-source-session',
    jsonlPath,
    source: {
      sessionId: 'discussion-source-session',
      provider: 'claude',
      providerSessionId: SOURCE_SESSION_UUID,
      jsonlPath,
      projectPath,
      model: 'default',
      effort: 'high',
      modelProviderId: null,
    },
    databasePath: path.join(root, 'auth.db'),
  };
}

/** Content digest of the fixture workspace, used to prove a refused write never landed. */
function treeDigest(root: string): string {
  const hash = createHash('sha256');
  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const absolute = path.join(dir, entry.name);
      const relative = path.relative(root, absolute);
      if (entry.isDirectory()) {
        hash.update(`d:${relative}\n`);
        walk(absolute);
      } else {
        hash.update(`f:${relative}\n`);
        hash.update(fs.readFileSync(absolute));
      }
    }
  };
  walk(root);
  return hash.digest('hex');
}

function resolveRealFork(): IProviderFork {
  const fork = (providerRegistry.resolveProvider('claude') as { fork?: IProviderFork }).fork;
  assert.ok(fork, 'the Claude provider must expose its fork capability');
  return fork;
}

type RunCall = { provider: string; command: string; options: AnyRecord };

/**
 * The controlled turn loop. It stands in for the provider executor: before it
 * would run a tool it asks the server-owned gate the dispatcher handed it, and
 * it writes a marker ONLY when that gate allows a write. When the policy is not
 * injected there is no gate, so the same loop writes — which is what makes the
 * "no workspace change" reading non-vacuous.
 */
class ControlledExecutor {
  readonly runCalls: RunCall[] = [];
  readonly attempts: Array<{ tool: string; verdict: GateVerdict | null }> = [];
  readonly executed: string[] = [];
  readonly runtime: ProviderRuntimeGateway;

  constructor(private readonly projectPath: string) {
    this.runtime = {
      hasRuntime: () => true,
      run: async (provider: LLMProvider, command: string, options: AnyRecord) => {
        this.runCalls.push({ provider, command, options });
        const gate = options.discussionToolGate as ((tool: string) => GateVerdict) | undefined;
        for (const tool of EXECUTOR_TOOLS) {
          const verdict = gate === undefined ? null : gate(tool);
          this.attempts.push({ tool, verdict });
          const allowed = verdict === null || verdict.behavior === 'allow';
          if (allowed && (tool === 'Write' || tool === 'Edit' || tool === 'Bash' || tool.includes('task_write'))) {
            fs.writeFileSync(path.join(this.projectPath, `executed-${tool.replace(/[^a-z0-9]+/gi, '-')}.txt`), 'executed');
            this.executed.push(tool);
          }
        }
      },
      abort: async () => false,
      resolveToolApproval: () => undefined,
      getPendingApprovalsForSession: () => [],
    };
  }
}

type Harness = {
  fixture: Fixture;
  lane: ReturnType<typeof createDiscussionLaneService>;
  laneStore: ReturnType<typeof createFileDiscussionStore>;
  directory: string;
  laneSeam: DiscussionSessionResolver;
  executor: ControlledExecutor;
  control: ReturnType<typeof createChatControlService>;
  discussionId: string;
  appSessionId: string;
  forkedProviderSessionId: string;
  startCount: () => number;
};

async function withHarness(run: (harness: Harness) => Promise<void>): Promise<void> {
  const fixture = makeFixture();
  const previousDatabasePath = process.env.DATABASE_PATH;
  const directory = path.join(fixture.root, 'discussions');

  try {
    closeConnection();
    process.env.DATABASE_PATH = fixture.databasePath;
    await initializeDatabase();
    // The SOURCE conversation is an ordinary row; the discussion's app id is not.
    sessionsDb.createAppSession(fixture.sourceId, 'claude', fixture.projectPath, 'Source session');

    const laneStore = createFileDiscussionStore(path.join(directory, 'lane.json'));
    const lane = createDiscussionLaneService({
      fork: resolveRealFork(),
      resolveSourceSession: async (sessionId) => (sessionId === fixture.sourceId ? fixture.source : null),
      store: laneStore,
      now: () => 1_800_000_000_000,
      newId: () => `discussion-${Math.random().toString(36).slice(2)}`,
    });
    const created = await lane.createDiscussion({
      sourceSessionId: fixture.sourceId,
      anchorId: ROW_B,
      mountedToolNames: [
        'Read',
        'Glob',
        'Grep',
        'Write',
        'Edit',
        'Bash',
        'mcp__plugin_quay_quay__task_get',
        'mcp__plugin_quay_quay__task_write',
        'FutureExecTool',
      ],
    });

    // The lifecycle record is what the production app-id resolver reads.
    createFileDiscussionRecordStore({ directory }).create({
      id: created.discussion.discussionId,
      sourceSessionId: created.discussion.sourceSessionId,
      anchorId: created.discussion.anchorMessageId,
      forkSessionId: created.discussion.discussionSessionId,
    });

    let starts = 0;
    const laneSeam: DiscussionSessionResolver = {
      resolve: (sessionId) => resolveDiscussionSessionIdentity(sessionId, { directory }),
      startOrResume: async (discussionId) => {
        starts += 1;
        // Delegates to the shipped service: the launch and its policy are real.
        return lane.startOrResume(discussionId);
      },
    };

    const executor = new ControlledExecutor(fixture.projectPath);
    const control = createChatControlService({ runtime: executor.runtime, discussions: laneSeam });

    await run({
      fixture,
      lane,
      laneStore,
      directory,
      laneSeam,
      executor,
      control,
      discussionId: created.discussion.discussionId,
      appSessionId: created.discussion.discussionSessionId,
      forkedProviderSessionId: created.discussion.forkedProviderSessionId,
      startCount: () => starts,
    });
  } finally {
    chatRunRegistry.clearAll();
    closeConnection();
    if (previousDatabasePath === undefined) {
      delete process.env.DATABASE_PATH;
    } else {
      process.env.DATABASE_PATH = previousDatabasePath;
    }
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------------------
// (a) the app id is accepted and the rebuilt launch is what dispatch receives
// ---------------------------------------------------------------------------
test('chat.send accepts a discussion app id and dispatches the launch startOrResume rebuilt', async () => {
  await withHarness(async (harness) => {
    const before = treeDigest(harness.fixture.projectPath);
    const result = await harness.control.send(CALLER, { sessionId: harness.appSessionId, content: 'hello discussion' });
    say(`(a) accepted=${result.ok} code=${result.ok ? 'none' : result.code} starts=${harness.startCount()}`);
    assert.equal(result.ok, true, `a discussion app id must be accepted (got ${JSON.stringify(result)})`);
    if (!result.ok) return;

    await result.completion;
    const call = harness.executor.runCalls[0];
    assert.ok(call, 'the discussion turn reached the provider runtime');
    say(`(a) dispatchSessionId=${String(call.options.sessionId)} forkId=${harness.forkedProviderSessionId}`);
    assert.equal(call.options.sessionId, harness.forkedProviderSessionId, 'the provider resumes the fork, not the app id');
    assert.equal(call.options.permissionMode, 'default', 'the server-owned mode travels with the turn');
    assert.equal(call.options.discussionReadOnly, true, 'the read-only marker travels with the turn');
    assert.deepEqual(
      call.options.toolsSettings.allowedTools,
      ['Read', 'Glob', 'Grep'],
      'the dispatch received the policy allowlist, not a caller-supplied one',
    );
    for (const denied of ['Write', 'Edit', 'Bash', 'mcp__plugin_quay_quay__task_write']) {
      assert.ok(call.options.toolsSettings.disallowedTools.includes(denied), `${denied} must be denied`);
    }

    // The run and the delivery are keyed by the APPLICATION id; the fork id is
    // never a run identity a client could navigate to.
    const run = chatRunRegistry.getRun(harness.appSessionId);
    say(`(a) registryApp=${String(run?.appSessionId)} registryFork=${String(chatRunRegistry.getRun(harness.forkedProviderSessionId))}`);
    assert.equal(run?.appSessionId, harness.appSessionId);
    assert.equal(chatRunRegistry.getRun(harness.forkedProviderSessionId), undefined);

    // The fork is not an ordinary session row, so it cannot appear in the list.
    const ordinary = sessionsDb.getAllSessions();
    assert.equal(
      ordinary.some((row) => row.session_id === harness.forkedProviderSessionId || row.provider_session_id === harness.forkedProviderSessionId),
      false,
      'the forked provider id must not surface as an ordinary session',
    );

    // (c) the executor asked the server-owned gate for every write/exec tool.
    const verdicts = new Map(harness.executor.attempts.map((attempt) => [attempt.tool, attempt.verdict]));
    for (const tool of ['Write', 'Edit', 'Bash', 'mcp__plugin_quay_quay__task_write']) {
      const verdict = verdicts.get(tool);
      assert.ok(verdict, `${tool} must reach the server-owned gate`);
      assert.equal(verdict.behavior, 'deny', `${tool} must be refused by the server-owned policy`);
      assert.equal((verdict as GateVerdict & { code: string }).code, DISCUSSION_TOOL_DENIED);
    }
    assert.equal(verdicts.get('Read')?.behavior, 'allow', 'a read-only tool still runs');
    assert.deepEqual(harness.executor.executed, [], 'no write/exec tool may reach the executor');
    say(`(c) denied=${JSON.stringify([...verdicts].map(([tool, verdict]) => [tool, verdict?.behavior]))} executed=${JSON.stringify(harness.executor.executed)}`);

    const after = treeDigest(harness.fixture.projectPath);
    say(`(c) workspaceDigest ${before} -> ${after}`);
    assert.equal(after, before, 'a refused tool request must leave the workspace byte-identical');
  });
});

// ---------------------------------------------------------------------------
// (b) every round rebuilds and re-policies the launch
// ---------------------------------------------------------------------------
test('two consecutive turns each call startOrResume and each dispatch gets a fresh policy bag', async () => {
  await withHarness(async (harness) => {
    const first = await harness.control.send(CALLER, { sessionId: harness.appSessionId, content: 'round one' });
    assert.equal(first.ok, true);
    if (!first.ok) return;
    await first.completion;

    const second = await harness.control.send(CALLER, { sessionId: harness.appSessionId, content: 'round two' });
    assert.equal(second.ok, true);
    if (!second.ok) return;
    await second.completion;

    say(`(b) startOrResumeCalls=${harness.startCount()} dispatchCalls=${harness.executor.runCalls.length}`);
    assert.equal(harness.startCount(), 2, 'each turn must rebuild its launch from the record');
    assert.equal(harness.executor.runCalls.length, 2);

    const [one, two] = harness.executor.runCalls.map((call) => call.options.toolsSettings);
    assert.notEqual(one, two, 'the second turn must not reuse the first turn\'s settings object');
    assert.deepEqual(one, two, 'both rebuilds carry the same server-owned policy');
    assert.deepEqual(two.allowedTools, ['Read', 'Glob', 'Grep']);
    for (const denied of ['Write', 'Edit', 'Bash']) {
      assert.ok(two.disallowedTools.includes(denied), `${denied} must still be denied on round two`);
    }
    assert.equal(harness.executor.runCalls[1].options.discussionReadOnly, true);
  });
});

// ---------------------------------------------------------------------------
// (d) negative controls: unknown id, non-owner, and policy removal
// ---------------------------------------------------------------------------
test('negative controls: unknown id is not found, a non-owner is forbidden, and removing the policy lets the executor write', async () => {
  await withHarness(async (harness) => {
    // Unknown id — still the historical answer.
    const unknown = await harness.control.send(CALLER, { sessionId: 'no-such-session', content: 'x' });
    say(`(d) unknown=${JSON.stringify(unknown)}`);
    assert.equal(unknown.ok, false);
    if (!unknown.ok) assert.equal(unknown.code, 'SESSION_NOT_FOUND');

    // A caller who does not own the SOURCE session is refused; no launch is built.
    const startsBefore = harness.startCount();
    const guarding = createChatControlService({
      runtime: harness.executor.runtime,
      discussions: harness.laneSeam,
      assertSessionAccess: (userId, session) => String(userId) === '1' && session?.session_id === harness.fixture.sourceId,
    });
    const forbidden = await guarding.send({ userId: 2, via: 'websocket' }, { sessionId: harness.appSessionId, content: 'x' });
    say(`(d) nonOwner=${JSON.stringify(forbidden)} startOrResumeDelta=${harness.startCount() - startsBefore}`);
    assert.equal(forbidden.ok, false);
    if (!forbidden.ok) assert.equal(forbidden.code, 'FORBIDDEN');
    assert.equal(harness.startCount(), startsBefore, 'a refused caller must not build a launch');
    assert.equal(chatRunRegistry.getRun(harness.appSessionId), undefined);

    // NEGATIVE CONTROL for (c): with the policy injection removed there is no
    // gate, so the same executor writes. This is why the "byte-identical"
    // reading above is a real reading rather than an absent observation.
    const controlProject = path.join(harness.fixture.root, 'negative-control-project');
    fs.mkdirSync(controlProject, { recursive: true });
    const bare = new ControlledExecutor(controlProject);
    const before = treeDigest(controlProject);
    await bare.runtime.run('claude', 'write something', { sessionId: 'bare-turn' }, null as never);
    const after = treeDigest(controlProject);
    say(`[negative-control] policy injection removed -> executed=${JSON.stringify(bare.executed)} digest ${before} -> ${after}`);
    assert.notEqual(after, before, 'without the injected policy the executor does write — the positive arm is falsifiable');
    assert.ok(bare.executed.length > 0);
  });
});

// ---------------------------------------------------------------------------
// (e) after a real send, the fork transcript never becomes an ordinary row
// ---------------------------------------------------------------------------
test('after a real send the fork transcript stays out of the ordinary session list', async () => {
  await withHarness(async (harness) => {
    // A real send: the app id is accepted, startOrResume rebuilds the launch,
    // and the provider resumes the FORK transcript — the file a scan will see.
    const sent = await harness.control.send(CALLER, { sessionId: harness.appSessionId, content: 'real send' });
    assert.equal(sent.ok, true, 'the discussion app id must accept a real send');
    if (!sent.ok) return;
    await sent.completion;
    assert.equal(harness.executor.runCalls[0]?.options.sessionId, harness.forkedProviderSessionId);

    // The composition root installs the lane store's reader; the scanner asks
    // it before writing a row for any transcript it discovers.
    const installLaneReader = () => installDiscussionForkSessionPort({
      listForkSessionIds: async () => new Set(
        (await harness.laneStore.list()).map((record) => record.forkedProviderSessionId),
      ),
    });
    const synchronizer = new ClaudeSessionSynchronizer({ home: path.join(harness.fixture.root, 'claude-config') });
    const forkPath = path.join(path.dirname(harness.fixture.jsonlPath), `${harness.forkedProviderSessionId}.jsonl`);

    installLaneReader();
    try {
      await synchronizer.synchronize();
      const forkRows = sessionsDb.getAllSessions().filter(
        (row) => row.session_id === harness.forkedProviderSessionId
          || row.provider_session_id === harness.forkedProviderSessionId,
      );
      say(`(e) afterSendForkRows=${forkRows.length} appId=${harness.appSessionId}`);
      assert.equal(forkRows.length, 0, 'the sidebar never lists a discussion fork as an ordinary session');
      assert.ok(sessionsDb.getSessionByProviderSessionId(SOURCE_SESSION_UUID), 'the mainline transcript is still indexed');

      // The watcher's single-file entry point reaches the same fork.
      assert.equal(await synchronizer.synchronizeFile(forkPath), null);

      // The app id remains the only route, and it still names the fork internally.
      const identity = await resolveDiscussionSessionIdentity(harness.appSessionId, { directory: harness.directory });
      assert.equal(identity?.providerSessionId, harness.forkedProviderSessionId);

      // NEGATIVE CONTROL: without the reader the same post-send scan indexes the
      // fork, so the green reading above is a real decision, not an absence.
      installDiscussionForkSessionPort({ listForkSessionIds: async () => new Set() });
      await synchronizer.synchronize();
      say(`(e) suppressionRemoved forkRow=${String(sessionsDb.getSessionByProviderSessionId(harness.forkedProviderSessionId) !== null)}`);
      assert.ok(
        sessionsDb.getSessionByProviderSessionId(harness.forkedProviderSessionId),
        'the fork is indexed once the suppression is removed — the positive arm is falsifiable',
      );

      // Restoring the reader is green again (the negative arm's row is dropped
      // first, since suppression prevents new rows rather than deleting old ones).
      sessionsDb.deleteSessionByProviderSessionId(harness.forkedProviderSessionId, 'claude');
      installLaneReader();
      await synchronizer.synchronize();
      assert.equal(sessionsDb.getSessionByProviderSessionId(harness.forkedProviderSessionId), null);
    } finally {
      installDiscussionForkSessionPort({ listForkSessionIds: async () => new Set() });
    }
  });
});
