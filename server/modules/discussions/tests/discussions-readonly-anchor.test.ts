/**
 * Discussion lane — acceptance criterion for
 * `modules/discussions/{discussion-read-only-policy,discussion-lane.service}.ts`.
 *
 * The readings are taken over the REAL lane service and the REAL
 * `ClaudeForkProvider` (the SDK's `forkSession`), against a fixture transcript
 * under a private `CLAUDE_CONFIG_DIR`. Nothing is stubbed except the two seams
 * the skeleton deliberately injects: the source-session lookup and the store.
 *
 * The criterion covers the four facts the task's DoD names:
 *
 *   (a) the read-only policy is on the FIRST launch and on a later round, and it
 *       survives a cold start (a second service instance reading the first one's
 *       persisted record);
 *   (b) write/exec tools — including a writable MCP tool and a tool name this
 *       build has never heard of — are DENIED (the policy is closed-world), while
 *       Read/Glob/Grep and explicitly read-only MCP tools are allowed;
 *   (c) the forked prefix stops at the anchor even while the source transcript
 *       keeps growing after the fork;
 *   (d) the assertions are falsifiable: stripping the policy from a real launch
 *       bag, or branching from the NEXT message after the anchor, makes the same
 *       assertion helpers throw. Both arms print their reading so the negative
 *       control is on the record rather than merely passing.
 *
 * AC2's "记录两臂输出" is the two `console.log('[negative-control] …')` lines in
 * (d); the criterion itself is AC1 (`exit 0`, `tests>0`, `fail=0`).
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  applyDiscussionReadOnlyPolicy,
  discussionToolVerdict,
  DISCUSSION_READ_ONLY_TOOLS,
  type DiscussionReadOnlyTurnOptions,
} from '@/modules/discussions/discussion-read-only-policy.js';
import {
  authorizeDiscussionTool,
  createDiscussionLaneService,
  createFileDiscussionStore,
  createMemoryDiscussionStore,
  type DiscussionRecord,
  type DiscussionSourceSession,
  type DiscussionStore,
} from '@/modules/discussions/discussion-lane.service.js';
import { providerRegistry } from '@/modules/providers/index.js';
import type { IProviderFork } from '@/shared/interfaces.js';
import { isRecord } from '@/shared/utils.js';

// ---------------------------------------------------------------------------
// Fixture: a real Claude transcript under a private config dir
// ---------------------------------------------------------------------------

const SOURCE_SESSION_UUID = '11111111-1111-4111-8111-111111111111';
const ROW_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ROW_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const ROW_C = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const ROW_D = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const ROW_E = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';

type Fixture = {
  root: string;
  configDir: string;
  projectPath: string;
  sourceId: string;
  jsonlPath: string;
  source: DiscussionSourceSession;
};

function claudeProjectDir(configDir: string, projectPath: string): string {
  // The SDK's own project-folder encoding: every non-alphanumeric becomes '-'.
  const encoded = projectPath.replace(/[^a-zA-Z0-9]/g, '-');
  return path.join(configDir, 'projects', encoded);
}

function transcriptRow(uuid: string, parentUuid: string | null, type: 'user' | 'assistant', text: string): string {
  return JSON.stringify({
    type,
    uuid,
    parentUuid,
    sessionId: SOURCE_SESSION_UUID,
    timestamp: '2026-01-01T00:00:00.000Z',
    message: { role: type, content: text },
  });
}

function makeFixture(): Fixture {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'discussion-lane-'));
  const configDir = path.join(root, 'claude-config');
  const projectPath = path.join(root, 'project');
  const projectDir = claudeProjectDir(configDir, projectPath);
  fs.mkdirSync(projectDir, { recursive: true });
  fs.mkdirSync(projectPath, { recursive: true });
  // The SDK reads this per call (the memo key is the env value), so setting it
  // here — after the module's imports evaluated — is enough for forkSession.
  process.env.CLAUDE_CONFIG_DIR = configDir;

  const jsonlPath = path.join(projectDir, `${SOURCE_SESSION_UUID}.jsonl`);
  fs.writeFileSync(
    jsonlPath,
    [
      transcriptRow(ROW_A, null, 'user', 'first question'),
      transcriptRow(ROW_B, ROW_A, 'assistant', 'first answer'),
      transcriptRow(ROW_C, ROW_B, 'user', 'second question'),
      transcriptRow(ROW_D, ROW_C, 'assistant', 'second answer'),
    ].join('\n') + '\n',
    'utf8',
  );

  return {
    root,
    configDir,
    projectPath,
    sourceId: 'source-session',
    jsonlPath,
    source: {
      sessionId: 'source-session',
      provider: 'claude',
      providerSessionId: SOURCE_SESSION_UUID,
      jsonlPath,
      projectPath,
      model: 'default',
      effort: 'high',
      modelProviderId: null,
    },
  };
}

function cleanup(fixture: Fixture): void {
  fs.rmSync(fixture.root, { recursive: true, force: true });
}

function readJsonLines(filePath: string): Array<Record<string, unknown>> {
  const rows: Array<Record<string, unknown>> = [];
  for (const line of fs.readFileSync(filePath, 'utf8').split('\n')) {
    if (line.trim() === '') continue;
    const parsed: unknown = JSON.parse(line);
    assert.ok(isRecord(parsed), 'every forked transcript line must be a JSON object');
    rows.push(parsed);
  }
  return rows;
}

/** Source message uuids the fork copied, in order (the fork remaps `uuid` but keeps `forkedFrom`). */
function copiedSourceMessageIds(rows: Array<Record<string, unknown>>): string[] {
  const ids: string[] = [];
  for (const row of rows) {
    if (row.type !== 'user' && row.type !== 'assistant') continue;
    const forkedFrom = isRecord(row.forkedFrom) ? row.forkedFrom : null;
    assert.ok(forkedFrom && typeof forkedFrom.messageUuid === 'string', 'a copied message must carry forkedFrom.messageUuid');
    ids.push(forkedFrom.messageUuid as string);
  }
  return ids;
}

/** (c)'s invariant: the branch contains exactly the source prefix through the anchor. */
function assertPrefixStopsAtAnchor(rows: Array<Record<string, unknown>>, expectedSourceMessageIds: readonly string[]): void {
  assert.deepEqual(
    copiedSourceMessageIds(rows),
    [...expectedSourceMessageIds],
    'the discussion transcript must be exactly the source prefix through the anchor',
  );
}

/** (b)'s reading: a launch bag is read-only iff the closed-world policy is present. */
function assertLaunchIsReadOnly(launch: DiscussionReadOnlyTurnOptions): void {
  assert.equal(launch.permissionMode, 'default', 'a discussion turn may never run in bypassPermissions');
  assert.equal(launch.discussionReadOnly, true);
  assert.equal(launch.toolsSettings.skipPermissions, false);
  assert.deepEqual(
    [...launch.toolsSettings.allowedTools].sort(),
    [...DISCUSSION_READ_ONLY_TOOLS].sort(),
    'the auto-approve list is exactly the read-only set',
  );
  for (const denied of ['Write', 'Edit', 'MultiEdit', 'Bash', 'Agent', 'Task', 'Workflow']) {
    assert.ok(launch.toolsSettings.disallowedTools.includes(denied), `${denied} must be denied at the tool layer`);
    assert.equal(discussionToolVerdict(denied), 'deny');
  }
  for (const allowed of ['Read', 'Glob', 'Grep']) {
    assert.equal(discussionToolVerdict(allowed), 'allow');
  }
}

function resolveRealFork(): IProviderFork {
  const fork = (providerRegistry.resolveProvider('claude') as { fork?: IProviderFork }).fork;
  assert.ok(fork, 'the Claude provider must expose its fork capability');
  return fork;
}

function makeService(options: {
  fixture: Fixture;
  store?: DiscussionStore;
  idPrefix: string;
}): ReturnType<typeof createDiscussionLaneService> {
  let counter = 0;
  return createDiscussionLaneService({
    fork: resolveRealFork(),
    resolveSourceSession: async (sessionId) => (sessionId === options.fixture.sourceId ? options.fixture.source : null),
    store: options.store,
    now: () => 1_800_000_000_000,
    newId: () => `${options.idPrefix}-${++counter}`,
  });
}

// ---------------------------------------------------------------------------
// (a) + (b): first launch, later round, and cold-start resume all carry the policy
// ---------------------------------------------------------------------------

test('the read-only policy is applied on the first turn, a later round, and after a cold restart', async () => {
  const fixture = makeFixture();
  try {
    const storePath = path.join(fixture.root, 'store', 'discussions.json');
    const firstService = makeService({ fixture, store: createFileDiscussionStore(storePath), idPrefix: 'first' });

    const created = await firstService.createDiscussion({
      sourceSessionId: fixture.sourceId,
      anchorId: ROW_B,
      title: 'Read-only branch',
      mountedToolNames: [
        'Read',
        'Glob',
        'Grep',
        'mcp__plugin_quay_quay__task_get',
        'mcp__plugin_quay_quay__task_write',
        'mcp__future_alias__exec',
        'FutureExecTool',
      ],
    });

    // (a) first launch
    assertLaunchIsReadOnly(created.launch);
    assert.equal(created.launch.providerSessionId, created.discussion.forkedProviderSessionId);
    assert.equal(created.launch.sessionId, created.discussion.discussionSessionId);

    // (b) writable MCP and unknown tools are denied; the read-only MCP tool is not.
    assert.ok(created.launch.toolsSettings.disallowedTools.includes('mcp__plugin_quay_quay__task_write'));
    assert.ok(created.launch.toolsSettings.disallowedTools.includes('mcp__future_alias__exec'));
    assert.ok(created.launch.toolsSettings.disallowedTools.includes('FutureExecTool'));
    assert.ok(!created.launch.toolsSettings.disallowedTools.includes('mcp__plugin_quay_quay__task_get'));
    assert.equal(discussionToolVerdict('mcp__plugin_quay_quay__task_get'), 'allow');
    assert.equal(discussionToolVerdict('mcp__plugin_quay_quay__task_write'), 'deny');

    // The record carries no tool/permission field a permissive caller could set.
    assert.ok(!('permissionMode' in created.discussion), 'the stored record must not carry a permission mode');
    assert.ok(!('toolsSettings' in created.discussion), 'the stored record must not carry tool settings');

    // (a) a later round in the SAME process
    const later = await firstService.startOrResume(created.discussion.discussionId);
    assert.equal(later.resumed, false, 'the first startOrResume is the discussion first turn');
    assertLaunchIsReadOnly(later.launch);

    const roundThree = await firstService.startOrResume(created.discussion.discussionId);
    assert.equal(roundThree.resumed, true, 'the second startOrResume is a resume');
    assertLaunchIsReadOnly(roundThree.launch);

    // (a) a cold start: a NEW service + NEW store instance over the same file.
    const restarted = makeService({ fixture, store: createFileDiscussionStore(storePath), idPrefix: 'restart' });
    const afterRestart = await restarted.startOrResume(created.discussion.discussionId);
    assert.equal(afterRestart.resumed, true, 'the persisted firstTurnStarted must survive the restart');
    assertLaunchIsReadOnly(afterRestart.launch);
    assert.deepEqual(
      afterRestart.launch.toolsSettings,
      later.launch.toolsSettings,
      'the resumed policy must be identical to the one the first turn ran under',
    );
    assert.equal(
      afterRestart.launch.providerSessionId,
      created.discussion.forkedProviderSessionId,
      'the resumed turn must resume the forked provider session',
    );
  } finally {
    cleanup(fixture);
  }
});

test('applying the policy twice is idempotent and a second provider cannot add an allow', () => {
  const once = applyDiscussionReadOnlyPolicy({
    sessionId: 's',
    mountedToolNames: ['Read', 'Write', 'mcp__x__task_write', 'mcp__x__task_get'],
  });
  const twice = applyDiscussionReadOnlyPolicy(once);
  assert.deepEqual(twice.toolsSettings, once.toolsSettings, 'the policy must be idempotent');
  assert.ok(!twice.toolsSettings.allowedTools.includes('Write'));
  assert.deepEqual(twice.toolsSettings.allowedTools, [...DISCUSSION_READ_ONLY_TOOLS]);
});

// ---------------------------------------------------------------------------
// (c): the prefix stops at the anchor while the source keeps growing
// ---------------------------------------------------------------------------

test('the forked prefix stops at the anchor and does not absorb later source messages', async () => {
  const fixture = makeFixture();
  try {
    const service = makeService({ fixture, store: createMemoryDiscussionStore(), idPrefix: 'd' });
    const created = await service.createDiscussion({ sourceSessionId: fixture.sourceId, anchorId: ROW_B });

    const forkedPath = created.discussion.forkedJsonlPath;
    assert.ok(fs.existsSync(forkedPath), 'the fork must have written a transcript');
    assertPrefixStopsAtAnchor(readJsonLines(forkedPath), [ROW_A, ROW_B]);

    // The main line keeps writing after the branch was taken.
    fs.appendFileSync(
      fixture.jsonlPath,
      transcriptRow(ROW_E, ROW_D, 'user', 'a message written after the discussion was forked') + '\n',
      'utf8',
    );
    assertPrefixStopsAtAnchor(
      readJsonLines(forkedPath),
      [ROW_A, ROW_B],
    );
    const sourceIds = readJsonLines(fixture.jsonlPath).filter((row) => row.type === 'user' || row.type === 'assistant');
    assert.equal(sourceIds.length, 5, 'the main line really did grow, so the reading above is not vacuous');

    // And a branch taken at C sees exactly one more message than the B branch.
    const nextAnchor = await service.createDiscussion({ sourceSessionId: fixture.sourceId, anchorId: ROW_C });
    assertPrefixStopsAtAnchor(readJsonLines(nextAnchor.discussion.forkedJsonlPath), [ROW_A, ROW_B, ROW_C]);
  } finally {
    cleanup(fixture);
  }
});

// ---------------------------------------------------------------------------
// (c) validation: unknown source / unknown anchor are refused before any fork
// ---------------------------------------------------------------------------

test('an unknown source session or anchor message is refused before anything is forked', async () => {
  const fixture = makeFixture();
  try {
    const service = makeService({ fixture, store: createMemoryDiscussionStore(), idPrefix: 'v' });

    await assert.rejects(
      service.createDiscussion({ sourceSessionId: 'no-such-session', anchorId: ROW_B }),
      (error: unknown) => isRecord(error) && error.code === 'DISCUSSION_SOURCE_NOT_FOUND',
    );
    await assert.rejects(
      service.createDiscussion({ sourceSessionId: fixture.sourceId, anchorId: 'ffffffff-ffff-4fff-8fff-ffffffffffff' }),
      (error: unknown) => isRecord(error) && error.code === 'DISCUSSION_ANCHOR_NOT_FOUND',
    );
  } finally {
    cleanup(fixture);
  }
});

// ---------------------------------------------------------------------------
// (e) controlled runtime: a write/exec tool request is refused BEFORE the executor
// ---------------------------------------------------------------------------

/**
 * A controlled provider/runtime standing in for the real turn loop.
 *
 * It feeds the discussion a user message and then the model's tool requests.
 * Every request passes through {@link authorizeDiscussionTool} FIRST; only an
 * `allow` reaches the executor. The executor is the workspace write/exec port
 * reduced to a counter, which is what makes "zero calls" a reading rather than
 * an absence of evidence.
 */
test('a user message enters the discussion; write/exec tools are refused before the executor, read tools run', async () => {
  const fixture = makeFixture();
  try {
    const service = makeService({ fixture, store: createMemoryDiscussionStore(), idPrefix: 'tools' });
    const created = await service.createDiscussion({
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
      ],
    });
    const launch = created.launch;

    // The user's own turn is NOT a tool call: it enters the forked transcript
    // even though the workspace is read-only. The discussion keeps working.
    fs.appendFileSync(
      created.discussion.forkedJsonlPath,
      transcriptRow(ROW_C, ROW_B, 'user', 'a follow-up question typed in the discussion') + '\n',
      'utf8',
    );
    const discussionRows = readJsonLines(created.discussion.forkedJsonlPath);
    assert.equal(discussionRows.at(-1)?.type, 'user');
    assert.equal(discussionRows.at(-1)?.message !== undefined, true, 'the user message is in the discussion transcript');

    /** What the workspace write/exec port would have executed. */
    const executed: string[] = [];
    /** One controlled runtime turn: the model asks for a tool, the policy answers first. */
    const requestTool = (toolName: string) => {
      const verdict = authorizeDiscussionTool(launch, toolName);
      if (verdict === 'deny') return verdict;
      executed.push(toolName);
      return verdict;
    };

    // The model requests real workspace mutations and execution. All are refused
    // by the server-owned policy, so the executor is never reached.
    assert.equal(requestTool('Write'), 'deny');
    assert.equal(requestTool('Edit'), 'deny');
    assert.equal(requestTool('Bash'), 'deny');
    assert.equal(requestTool('mcp__plugin_quay_quay__task_write'), 'deny');
    assert.deepEqual(executed, [], 'no write/exec port call may follow a denied tool request');

    // An allowed READ-ONLY tool still runs.
    assert.equal(requestTool('Read'), 'allow');
    assert.equal(requestTool('mcp__plugin_quay_quay__task_get'), 'allow');
    assert.deepEqual(executed, ['Read', 'mcp__plugin_quay_quay__task_get']);

    // Fail-closed: a launch that lost the marker denies even a read-only tool.
    const stripped = { ...launch, discussionReadOnly: false } as unknown as typeof launch;
    assert.equal(authorizeDiscussionTool(stripped, 'Read'), 'deny');
  } finally {
    cleanup(fixture);
  }
});

// ---------------------------------------------------------------------------
// (d) negative controls — the assertions above are falsifiable
// ---------------------------------------------------------------------------

test('negative control: stripping the policy makes the read-only assertion fail', async () => {
  const fixture = makeFixture();
  try {
    const service = makeService({ fixture, store: createMemoryDiscussionStore(), idPrefix: 'n' });
    const created = await service.createDiscussion({ sourceSessionId: fixture.sourceId, anchorId: ROW_B });

    const stripped = {
      ...created.launch,
      permissionMode: 'bypassPermissions',
      toolsSettings: { allowedTools: ['Write'], disallowedTools: [], skipPermissions: true },
      discussionReadOnly: false,
    } as unknown as DiscussionReadOnlyTurnOptions;

    let armMessage = '';
    assert.throws(() => assertLaunchIsReadOnly(stripped), (error: unknown) => {
      armMessage = error instanceof Error ? error.message : String(error);
      return true;
    });
    console.log(`[negative-control] policy removed -> assertLaunchIsReadOnly threw: ${armMessage}`);
  } finally {
    cleanup(fixture);
  }
});

test('negative control: moving the anchor one message forward makes the prefix assertion fail', async () => {
  const fixture = makeFixture();
  try {
    const service = makeService({ fixture, store: createMemoryDiscussionStore(), idPrefix: 'm' });
    const offset = await service.createDiscussion({ sourceSessionId: fixture.sourceId, anchorId: ROW_C });
    const offsetRows = readJsonLines(offset.discussion.forkedJsonlPath);

    let armMessage = '';
    assert.throws(() => assertPrefixStopsAtAnchor(offsetRows, [ROW_A, ROW_B]), (error: unknown) => {
      armMessage = error instanceof Error ? error.message : String(error);
      return true;
    });
    console.log(`[negative-control] anchor moved to the next message -> assertPrefixStopsAtAnchor threw: ${armMessage}`);
  } finally {
    cleanup(fixture);
  }
});

// ---------------------------------------------------------------------------
// Type-level: the record a restart reads is exactly the record the lane wrote
// ---------------------------------------------------------------------------

test('the stored record names the source, the anchor and the fork (the restart input)', async () => {
  const fixture = makeFixture();
  try {
    const store = createMemoryDiscussionStore();
    const service = makeService({ fixture, store, idPrefix: 'r' });
    const created: DiscussionRecord = (await service.createDiscussion({
      sourceSessionId: fixture.sourceId,
      anchorId: ROW_B,
    })).discussion;

    const stored = await store.get(created.discussionId);
    assert.ok(stored);
    assert.equal(stored.sourceSessionId, fixture.sourceId);
    assert.equal(stored.anchorMessageId, ROW_B);
    assert.equal(stored.anchorRowIndex, 1);
    assert.equal(stored.provider, 'claude');
    assert.notEqual(stored.forkedProviderSessionId, SOURCE_SESSION_UUID);
    assert.ok(stored.forkedJsonlPath.endsWith(`${stored.forkedProviderSessionId}.jsonl`));
  } finally {
    cleanup(fixture);
  }
});
