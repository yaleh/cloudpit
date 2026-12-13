/**
 * codebuddy provider M1 — read facets.
 *
 * Pins the read-only surface this milestone mounts: registration into the
 * provider registry (and the union), the file-based auth reader (never starting
 * the CLI), the runtime model catalog, user-scope MCP, the transcript/history
 * reader with the measured slug rule, and the projects-directory synchronizer
 * that excludes `memory/` and `tool-results/`.
 *
 * Everything runs against throwaway HOME / DATABASE_PATH directories, so the
 * suite needs no real `codebuddy` install and never touches `~/.codebuddy`.
 *
 * Run directly:
 *   npx tsx --tsconfig server/tsconfig.json --test \
 *     server/modules/providers/tests/codebuddy-read-facets.test.ts
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  closeConnection,
  getConnection,
  initializeDatabase,
  sessionTurnSupersessionsDb,
  sessionsDb,
} from '@/modules/database/index.js';
import {
  CODEBUDDY_AUTH_FILE_NAME,
  CodebuddyProviderAuth,
  readCodebuddyExpiryMs,
  resolveCodebuddyAuthDirectory,
} from '@/modules/providers/list/codebuddy/codebuddy-auth.provider.js';
import { CodebuddyMcpProvider } from '@/modules/providers/list/codebuddy/codebuddy-mcp.provider.js';
import {
  CODEBUDDY_DEFAULT_MODEL,
  CodebuddyProviderModels,
} from '@/modules/providers/list/codebuddy/codebuddy-models.provider.js';
import { CodebuddyProvider } from '@/modules/providers/list/codebuddy/codebuddy.provider.js';
import {
  CodebuddySessionSynchronizer,
  CodebuddySessionsProvider,
  codebuddyProjectSlug,
  listCodebuddyTranscripts,
  normalizeCodebuddyProjectSlug,
  normalizeCodebuddyTranscriptRow,
  readCodebuddySessionTitle,
  readCodebuddyTranscriptMessage,
  readCodebuddyTranscriptRows,
  resolveCodebuddyProjectsRoot,
} from '@/modules/providers/list/codebuddy/sessions/codebuddy-sessions.js';
import { providerRegistry } from '@/modules/providers/provider.registry.js';
import { providerCapabilitiesService } from '@/modules/providers/services/provider-capabilities.service.js';

const TEST_DIRECTORY = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE_PATH = path.join(TEST_DIRECTORY, 'fixtures', 'codebuddy-transcript-rows.jsonl');
const CODEBUDDY_DIRECTORY = path.join(TEST_DIRECTORY, '..', 'list', 'codebuddy');
const FIXTURE_SESSION_ID = 'cb-fixture-session';
const FIXTURE_PROJECT = '/tmp/cbperm';

type Json = Record<string, unknown>;

type Sandbox = {
  dir: string;
  home: string;
  dispose: () => Promise<void>;
};

const createSandbox = async (): Promise<Sandbox> => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'codebuddy-read-facets-'));
  const home = path.join(dir, 'home');
  await mkdir(home, { recursive: true });
  return { dir, home, dispose: () => rm(dir, { recursive: true, force: true }) };
};

const withDatabase = async <T>(run: (sandbox: Sandbox) => Promise<T> | T): Promise<T> => {
  const previousDatabasePath = process.env.DATABASE_PATH;
  const sandbox = await createSandbox();
  closeConnection();
  process.env.DATABASE_PATH = path.join(sandbox.dir, 'auth.db');
  await writeFile(process.env.DATABASE_PATH, '');
  await initializeDatabase();

  try {
    return await run(sandbox);
  } finally {
    closeConnection();
    if (previousDatabasePath === undefined) {
      delete process.env.DATABASE_PATH;
    } else {
      process.env.DATABASE_PATH = previousDatabasePath;
    }
    await sandbox.dispose();
  }
};

const FIXED_NOW = new Date('2026-12-10T00:00:00.000Z');
const FUTURE_MS = FIXED_NOW.getTime() + 60 * 60 * 1000;
const PAST_MS = FIXED_NOW.getTime() - 60 * 60 * 1000;

const writeCredential = async (
  home: string,
  payload: { accessToken?: string; expiresAt?: number; nickname?: string; raw?: unknown },
): Promise<string> => {
  const directory = resolveCodebuddyAuthDirectory(home);
  await mkdir(directory, { recursive: true });
  const filePath = path.join(directory, CODEBUDDY_AUTH_FILE_NAME);
  const body = payload.raw ?? {
    account: { nickname: payload.nickname ?? 'Fixture User' },
    auth: {
      accessToken: payload.accessToken ?? 'fixture-access-token',
      expiresAt: payload.expiresAt ?? FUTURE_MS,
      tokenType: 'Bearer',
    },
  };
  await writeFile(filePath, `${JSON.stringify(body)}\n`, 'utf8');
  return filePath;
};

type SpawnCall = { command: string; args?: readonly string[] };

const createSpawnRecorder = (): { calls: SpawnCall[]; spawn: (command: string, args?: readonly string[]) => unknown } => {
  const calls: SpawnCall[] = [];
  return {
    calls,
    spawn: (command, args) => {
      calls.push({ command, args });
      return null;
    },
  };
};

const copyFixture = async (destination: string): Promise<void> => {
  await mkdir(path.dirname(destination), { recursive: true });
  await writeFile(destination, readFileSync(FIXTURE_PATH, 'utf8'));
};

const collectTypeScriptFiles = async (root: string): Promise<string[]> => {
  const entries = await readdir(root, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const fullPath = path.join(root, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await collectTypeScriptFiles(fullPath)));
    } else if (entry.isFile() && entry.name.endsWith('.ts')) {
      files.push(fullPath);
    }
  }
  return files;
};

test('the registry mounts codebuddy with the read facets and the measured fork, no rename', () => {
  const provider = providerRegistry.resolveProvider('codebuddy');
  assert.equal(provider.id, 'codebuddy');
  assert.ok(provider.auth);
  assert.ok(provider.models);
  assert.ok(provider.mcp);
  assert.ok(provider.skills);
  assert.ok(provider.commands, 'the ACP-advertised command facet is mounted');
  assert.ok(provider.sessions);
  assert.ok(provider.sessionSynchronizer);
  assert.ok(provider.shell);
  assert.equal(provider.shell?.displayName, 'CodeBuddy');
  // Fork is the measured per-run CLI branch, not ACP `session/fork` (-32601);
  // rename stays absent because there is no title write-back reading.
  assert.ok(provider.fork, 'the no-p CLI fork facet is mounted');
  assert.equal(typeof provider.fork?.forkSession, 'function');
  assert.equal(provider.rename, undefined);

  // Registered and enumerable.
  assert.ok(providerRegistry.listProviders().some((entry) => entry.id === 'codebuddy'));
  assert.ok(
    providerCapabilitiesService
      .listAllProviderCapabilities()
      .some((row) => row.provider === 'codebuddy'),
    'the capabilities list must include codebuddy so it is enumerable',
  );
  assert.equal(providerCapabilitiesService.getProviderCapabilities('codebuddy').supportsCustomModels, false);
});

test('auth with no credential file: installed follows the executable, authenticated is false', async () => {
  const sandbox = await createSandbox();
  try {
    const installed = new CodebuddyProviderAuth({
      checkInstalled: (command) => command === 'codebuddy',
      homeDir: () => sandbox.home,
      now: () => FIXED_NOW,
    });
    const installedStatus = await installed.getStatus();
    assert.equal(installedStatus.installed, true);
    assert.equal(installedStatus.provider, 'codebuddy');
    assert.equal(installedStatus.authenticated, false);
    assert.ok(installedStatus.error);

    const notInstalled = new CodebuddyProviderAuth({
      checkInstalled: () => false,
      homeDir: () => sandbox.home,
      now: () => FIXED_NOW,
    });
    const notInstalledStatus = await notInstalled.getStatus();
    assert.equal(notInstalledStatus.installed, false);
    assert.equal(notInstalledStatus.authenticated, false);
  } finally {
    await sandbox.dispose();
  }
});

test('an empty accessToken is judged unauthenticated even when the file exists', async () => {
  const sandbox = await createSandbox();
  try {
    await writeCredential(sandbox.home, { accessToken: '' });
    const auth = new CodebuddyProviderAuth({
      checkInstalled: () => true,
      homeDir: () => sandbox.home,
      now: () => FIXED_NOW,
    });
    const status = await auth.getStatus();
    assert.equal(status.authenticated, false);
  } finally {
    await sandbox.dispose();
  }
});

test('a valid unexpired token reports oauth and account.nickname; an expired one is signed out', async () => {
  const sandbox = await createSandbox();
  try {
    await writeCredential(sandbox.home, {
      accessToken: 'fixture-access-token',
      expiresAt: FUTURE_MS,
      nickname: 'Fixture Nickname',
    });
    const valid = new CodebuddyProviderAuth({
      checkInstalled: () => true,
      homeDir: () => sandbox.home,
      now: () => FIXED_NOW,
    });
    const validStatus = await valid.getStatus();
    assert.equal(validStatus.authenticated, true);
    assert.equal(validStatus.method, 'oauth');
    assert.equal(validStatus.email, 'Fixture Nickname');

    await writeCredential(sandbox.home, { expiresAt: PAST_MS });
    const expired = new CodebuddyProviderAuth({
      checkInstalled: () => true,
      homeDir: () => sandbox.home,
      now: () => FIXED_NOW,
    });
    assert.equal((await expired.getStatus()).authenticated, false);
  } finally {
    await sandbox.dispose();
  }
});

test('the expiry reader accepts epoch milliseconds, epoch seconds and ISO strings', () => {
  assert.equal(readCodebuddyExpiryMs(FUTURE_MS), FUTURE_MS);
  assert.equal(readCodebuddyExpiryMs(Math.floor(FUTURE_MS / 1000)), FUTURE_MS);
  assert.equal(readCodebuddyExpiryMs('2026-12-10T01:00:00.000Z'), FUTURE_MS);
  assert.equal(readCodebuddyExpiryMs(undefined), null);
  assert.equal(readCodebuddyExpiryMs('not a date'), null);
});

test('the read facets never spawn a process', async () => {
  const sandbox = await createSandbox();
  try {
    const recorder = createSpawnRecorder();
    const provider = new CodebuddyProvider({
      spawn: recorder.spawn,
      auth: {
        checkInstalled: () => true,
        homeDir: () => sandbox.home,
        now: () => FIXED_NOW,
      },
    });

    // Exercise every read facet the milestone mounts. None of them may reach
    // the spawn seam: auth is file-based by measurement, the model catalog is
    // runtime data, and history reads a file.
    await provider.auth.getStatus();
    await provider.models.getSupportedModels();
    provider.sessions.normalizeMessage({ type: 'message', role: 'user', content: [{ type: 'input_text', text: 'hi' }] }, 's');

    assert.equal(recorder.calls.length, 0, 'no codebuddy process may be started by the read facets');
    assert.ok(
      recorder.calls.every((call) => call.command !== 'codebuddy'),
      'no recorded call may name codebuddy',
    );

    // The stronger reading: no READ-FACET module even imports a process API.
    // M2's resident ACP driver (`acp/`, `host/`) is the one legitimate spawn
    // path; this criterion owns the read-only facets, so it scans those and
    // leaves the resident subtrees to the resident criterion.
    //
    // The edit path's rewind service (`sessions/codebuddy-rewind.service.ts`) is
    // a second, deliberate process owner: the measured conversation rewind lives
    // on the stream-json control plane, not on the resident ACP process, so the
    // service that drives it is not a read facet. It is covered by
    // `codebuddy-rewind-transport.test.ts` (protocol, refusal and process stop)
    // rather than by this scan, which would otherwise prohibit the only transport
    // the feature has.
    const residentSubtrees = new Set(['acp', 'host']);
    const processOwners = new Set([
      path.join('sessions', 'codebuddy-rewind.service.ts'),
      // The fork's measured verb is a short-lived PER-RUN CLI process
      // (`-r … --fork-session --session-id …`, no `-p`), not the resident ACP
      // surface. It is covered by `codebuddy-fork.test.ts` (argv, file
      // evidence, timeout kill), so this read-facet scan leaves it alone.
      path.join('sessions', 'codebuddy-fork.provider.ts'),
    ]);
    for (const file of await collectTypeScriptFiles(CODEBUDDY_DIRECTORY)) {
      const relative = path.relative(CODEBUDDY_DIRECTORY, file);
      if (residentSubtrees.has(relative.split(path.sep)[0]) || processOwners.has(relative)) {
        continue;
      }
      const source = await readFile(file, 'utf8');
      assert.ok(
        !/node:child_process|child_process/.test(source),
        `${relative} must not import a process-spawn API`,
      );
      assert.ok(
        !/\.spawn\s*\(/.test(source),
        `${relative} must not call spawn()`,
      );
    }
  } finally {
    await sandbox.dispose();
  }
});

test('the slug rule strips the leading hyphen and directory discovery excludes memory and tool-results', async () => {
  const sandbox = await createSandbox();
  try {
    assert.equal(codebuddyProjectSlug('/tmp/cbperm'), 'tmp-cbperm');
    assert.equal(normalizeCodebuddyProjectSlug('-tmp-cbperm'), 'tmp-cbperm');
    assert.equal(normalizeCodebuddyProjectSlug('tmp-cbperm'), 'tmp-cbperm');

    const projectsRoot = resolveCodebuddyProjectsRoot(sandbox.home);
    const slugDirectory = path.join(projectsRoot, codebuddyProjectSlug(FIXTURE_PROJECT));
    const transcriptPath = path.join(slugDirectory, `${FIXTURE_SESSION_ID}.jsonl`);
    await copyFixture(transcriptPath);

    // Artifact directories that must never be indexed as sessions.
    const memoryDirectory = path.join(slugDirectory, 'memory');
    await mkdir(memoryDirectory, { recursive: true });
    await writeFile(path.join(memoryDirectory, 'MEMORY.md'), '- [A](a.md) — memory\n');
    await writeFile(path.join(memoryDirectory, 'leak.jsonl'), '{"type":"message","role":"user","content":[]}\n');
    const toolResultsDirectory = path.join(slugDirectory, FIXTURE_SESSION_ID, 'tool-results');
    await mkdir(toolResultsDirectory, { recursive: true });
    await writeFile(path.join(toolResultsDirectory, 'leak.jsonl'), '{"type":"message","role":"user","content":[]}\n');

    const transcripts = await listCodebuddyTranscripts(projectsRoot);
    assert.equal(transcripts.length, 1);
    assert.equal(transcripts[0].slug, 'tmp-cbperm');
    assert.equal(transcripts[0].sessionId, FIXTURE_SESSION_ID);
    assert.ok(
      !transcripts.some((entry) => entry.filePath.includes(`${path.sep}memory${path.sep}`)
        || entry.filePath.includes(`${path.sep}tool-results${path.sep}`)),
      'memory and tool-results artifacts are not transcripts',
    );
  } finally {
    await sandbox.dispose();
  }
});

test('transcript rows parse to prose, and ai-title is the session title', async () => {
  const rows = await readCodebuddyTranscriptRows(FIXTURE_PATH);
  assert.ok(rows.length >= 11);

  const userRow = rows.find((row) => row.type === 'message' && row.role === 'user');
  assert.ok(userRow);
  const userProse = readCodebuddyTranscriptMessage(userRow);
  assert.equal(userProse?.role, 'user');
  assert.equal(userProse?.text, 'Run the sleep command and reply');

  const assistantRow = rows.find((row) => row.type === 'message' && row.role === 'assistant');
  assert.ok(assistantRow);
  assert.equal(readCodebuddyTranscriptMessage(assistantRow)?.text, 'done');

  // Non-message rows are not prose.
  assert.equal(readCodebuddyTranscriptMessage(rows.find((row) => row.type === 'reasoning')), null);
  assert.equal(readCodebuddyTranscriptMessage(rows.find((row) => row.type === 'function_call')), null);

  assert.equal(readCodebuddySessionTitle(rows as Json[]), 'Run sleep command and reply');
  // The measured row vocabulary covers all eleven types.
  const types = new Set(rows.map((row) => String(row.type)));
  for (const type of [
    'session-meta', 'message', 'file-history-snapshot', 'ai-title', 'reasoning',
    'model-usage', 'summary', 'function_call', 'function_call_result', 'context-usage', 'turn-metrics',
  ]) {
    assert.ok(types.has(type), `fixture must carry the measured ${type} row`);
  }
});

test('the synchronizer indexes a transcript with its ai-title and cwd, excluding artifacts', async () => {
  await withDatabase(async (sandbox) => {
    const projectsRoot = resolveCodebuddyProjectsRoot(sandbox.home);
    const slugDirectory = path.join(projectsRoot, codebuddyProjectSlug(FIXTURE_PROJECT));
    await copyFixture(path.join(slugDirectory, `${FIXTURE_SESSION_ID}.jsonl`));
    const memoryDirectory = path.join(slugDirectory, 'memory');
    await mkdir(memoryDirectory, { recursive: true });
    await writeFile(path.join(memoryDirectory, 'MEMORY.md'), '- [A](a.md) — memory\n');

    const synchronizer = new CodebuddySessionSynchronizer({ projectsRoot });
    const processed = await synchronizer.synchronize();
    assert.equal(processed, 1, 'only the transcript counts; memory/ is not a session');

    const row = sessionsDb.getSessionByProviderSessionId(FIXTURE_SESSION_ID);
    assert.ok(row);
    assert.equal(row.provider, 'codebuddy');
    assert.equal(row.custom_name, 'Run sleep command and reply');
    assert.equal(row.project_path, FIXTURE_PROJECT);
    assert.equal(
      row.jsonl_path,
      path.join(slugDirectory, `${FIXTURE_SESSION_ID}.jsonl`),
    );
  });
});

/**
 * Two complete turns (each with reasoning, a tool call and mid-turn narration)
 * plus, optionally, a third turn that aborts with the measured incomplete marker.
 * The narration rows are deliberately text so the anchor rule has to pick the
 * LAST text row of each turn rather than the first assistant prose it sees.
 */
const forkAnchorTranscript = (withAbortedTurn: boolean): Json[] => {
  const rows: Json[] = [
    { type: 'message', id: 'm-u1', role: 'user', timestamp: '2026-12-10T01:00:00.000Z', content: [{ type: 'input_text', text: 'first question' }] },
    { type: 'reasoning', timestamp: '2026-12-10T01:00:01.000Z', rawContent: [{ type: 'reasoning_text', text: 'thinking one' }] },
    { type: 'message', id: 'm-n1', role: 'assistant', timestamp: '2026-12-10T01:00:02.000Z', content: [{ type: 'text', text: 'Let me check.' }] },
    { type: 'function_call', callId: 'm-c1', name: 'Bash', arguments: '{"command":"ls"}', timestamp: '2026-12-10T01:00:03.000Z' },
    { type: 'function_call_result', callId: 'm-c1', name: 'Bash', status: 'completed', output: { type: 'text', text: 'ok' }, providerData: { toolResult: { content: 'ok' } }, timestamp: '2026-12-10T01:00:04.000Z' },
    { type: 'message', id: 'm-a1', role: 'assistant', timestamp: '2026-12-10T01:00:05.000Z', content: [{ type: 'text', text: 'first answer' }] },
    { type: 'message', id: 'm-u2', role: 'user', timestamp: '2026-12-10T01:00:06.000Z', content: [{ type: 'input_text', text: 'second question' }] },
    { type: 'message', id: 'm-n2', role: 'assistant', timestamp: '2026-12-10T01:00:07.000Z', content: [{ type: 'text', text: 'Working on it.' }] },
    { type: 'message', id: 'm-a2', role: 'assistant', timestamp: '2026-12-10T01:00:08.000Z', content: [{ type: 'text', text: 'second answer' }] },
  ];
  if (withAbortedTurn) {
    rows.push(
      { type: 'message', id: 'm-u3', role: 'user', timestamp: '2026-12-10T01:00:09.000Z', content: [{ type: 'input_text', text: 'third question' }] },
      { type: 'message', id: 'm-n3', role: 'assistant', timestamp: '2026-12-10T01:00:10.000Z', content: [{ type: 'text', text: 'Starting.' }] },
      {
        type: 'message', id: 'm-inc', role: 'assistant', status: 'incomplete', timestamp: '2026-12-10T01:00:11.000Z',
        content: [{ type: 'text', text: 'Interrupted by user' }],
        providerData: { skipRun: true, error: { message: 'Interrupted by user' } },
      },
    );
  }
  return rows;
};

const writeForkAnchorTranscript = async (
  sandbox: Sandbox,
  sessionId: string,
  rows: Json[],
): Promise<void> => {
  const projectsRoot = resolveCodebuddyProjectsRoot(sandbox.home);
  const transcriptPath = path.join(projectsRoot, codebuddyProjectSlug(FIXTURE_PROJECT), `${sessionId}.jsonl`);
  await mkdir(path.dirname(transcriptPath), { recursive: true });
  await writeFile(transcriptPath, `${rows.map((row) => JSON.stringify(row)).join('\n')}\n`, 'utf8');
  await new CodebuddySessionSynchronizer({ projectsRoot }).synchronize();
};

test('fork anchors are each turn’s final assistant text row — never narration, user, reasoning or tools', async () => {
  await withDatabase(async (sandbox) => {
    const sessionId = 'cb-fork-anchor-session';
    await writeForkAnchorTranscript(sandbox, sessionId, forkAnchorTranscript(false));
    const provider = new CodebuddySessionsProvider();

    const idle = await provider.fetchHistory(sessionId);
    const anchored = idle.messages.filter((message) => message.forkAnchorId);
    assert.deepEqual(
      anchored.map((message) => [message.role, message.content, message.forkAnchorId]),
      [['assistant', 'first answer', 'm-a1'], ['assistant', 'second answer', 'm-a2']],
      'one anchor per turn, on its final answer',
    );
    for (const content of ['Let me check.', 'Working on it.']) {
      const narration = idle.messages.find((message) => message.content === content);
      assert.ok(narration, `narration ${content} is present`);
      assert.equal(narration.forkAnchorId, undefined, 'mid-turn narration is not a branch point');
    }
    assert.equal(
      idle.messages.some((message) => message.role === 'user' && message.forkAnchorId),
      false,
      'user rows keep only their edit anchor',
    );

    // While the session is running the final turn has no anchor yet; the
    // completed turn's anchor is untouched.
    const running = await provider.fetchHistory(sessionId, { running: true });
    assert.deepEqual(
      running.messages.filter((message) => message.forkAnchorId).map((message) => message.forkAnchorId),
      ['m-a1'],
    );
  });
});

test('an incomplete abort marker is not an answer and does not earn a fork anchor', async () => {
  await withDatabase(async (sandbox) => {
    const sessionId = 'cb-fork-anchor-incomplete-session';
    await writeForkAnchorTranscript(sandbox, sessionId, forkAnchorTranscript(true));

    const history = await new CodebuddySessionsProvider().fetchHistory(sessionId);
    assert.deepEqual(
      history.messages.filter((message) => message.forkAnchorId).map((message) => message.forkAnchorId),
      ['m-a1', 'm-a2'],
      'the completed turns keep their anchors; the aborted turn contributes none',
    );
    const marker = history.messages.find((message) => message.content === 'Interrupted by user');
    assert.ok(marker, 'the incomplete marker still renders as the interruption reading');
    assert.equal(marker.interrupted, true);
    assert.equal(marker.forkAnchorId, undefined, 'a terminal marker is not an answer to branch from');
    const narration = history.messages.find((message) => message.content === 'Starting.');
    assert.ok(narration);
    assert.equal(narration.forkAnchorId, undefined, 'narration before an abort is not promoted to an anchor');
  });
});

test('fetchHistory normalizes prose and attaches a tool result to its call', async () => {
  await withDatabase(async (sandbox) => {
    const projectsRoot = resolveCodebuddyProjectsRoot(sandbox.home);
    const transcriptPath = path.join(
      projectsRoot,
      codebuddyProjectSlug(FIXTURE_PROJECT),
      `${FIXTURE_SESSION_ID}.jsonl`,
    );
    await copyFixture(transcriptPath);
    await new CodebuddySessionSynchronizer({ projectsRoot }).synchronize();

    const history = await new CodebuddySessionsProvider().fetchHistory(FIXTURE_SESSION_ID);
    assert.ok(history.messages.length > 0);
    assert.ok(history.messages.some((message) => message.kind === 'text' && message.role === 'user'
      && message.content === 'Run the sleep command and reply'));
    assert.ok(history.messages.some((message) => message.kind === 'text' && message.role === 'assistant'
      && message.content === 'done'));

    const toolUse = history.messages.find((message) => message.kind === 'tool_use');
    assert.ok(toolUse);
    assert.equal(toolUse.toolName, 'Bash');
    assert.deepEqual(toolUse.toolInput, { command: 'sleep 1 && echo done' });
    assert.ok(toolUse.toolResult?.content?.includes('done'), 'the tool result attaches to its call');
  });
});

/**
 * A two-turn transcript with an unfinished middle, shaped for the CodeBuddy
 * reader. `replacement` is the next user turn an explicit edit produced.
 */
const SUPERSESSION_SESSION_ID = 'cb-supersession-session';

const supersessionTranscript = (replacement: string | null): Json[] => {
  const rows: Json[] = [
    {
      type: 'message', id: 's-u1', role: 'user', timestamp: '2026-12-10T00:00:00.000Z',
      content: [{ type: 'input_text', text: 'the prompt that will be replaced' }],
    },
    {
      type: 'message', id: 's-m1', role: 'assistant', timestamp: '2026-12-10T00:00:01.000Z',
      content: [{ type: 'text', text: 'a half-finished answer' }],
    },
  ];
  if (replacement !== null) {
    rows.push({
      type: 'message', id: 's-u2', role: 'user', timestamp: '2026-12-10T00:00:02.000Z',
      content: [{ type: 'input_text', text: replacement }],
    });
  }
  return rows;
};

const writeSupersessionTranscript = async (sandbox: Sandbox, rows: Json[]): Promise<void> => {
  const projectsRoot = resolveCodebuddyProjectsRoot(sandbox.home);
  const transcriptPath = path.join(
    projectsRoot,
    codebuddyProjectSlug(FIXTURE_PROJECT),
    `${SUPERSESSION_SESSION_ID}.jsonl`,
  );
  await mkdir(path.dirname(transcriptPath), { recursive: true });
  await writeFile(transcriptPath, `${rows.map((row) => JSON.stringify(row)).join('\n')}\n`, 'utf8');
  await new CodebuddySessionSynchronizer({ projectsRoot }).synchronize();
};

const textMessages = (messages: readonly { kind: string; content?: unknown }[]): unknown[] =>
  messages.filter((message) => message.kind === 'text').map((message) => message.content);

test('the supersession repository is exported, idempotent, and a second initialize is a no-op', async () => {
  await withDatabase(async () => {
    // Every startup runs initializeDatabase(); a second run over an existing
    // table must not throw.
    await initializeDatabase();

    sessionTurnSupersessionsDb.record({ sessionId: 'sess-a', supersededUserRowId: 'row-1' });
    sessionTurnSupersessionsDb.record({ sessionId: 'sess-a', supersededUserRowId: 'row-1' });
    const rows = sessionTurnSupersessionsDb.listBySession('sess-a');
    assert.equal(rows.length, 1, 'one prompt replaced once is one row');
    assert.equal(rows[0].session_id, 'sess-a');
    assert.equal(rows[0].superseded_user_row_id, 'row-1');
    assert.ok(rows[0].created_at);
    assert.deepEqual(sessionTurnSupersessionsDb.listBySession('sess-b'), []);

    sessionTurnSupersessionsDb.deleteBySession('sess-a');
    assert.deepEqual(sessionTurnSupersessionsDb.listBySession('sess-a'), []);
  });
});

test('an explicit supersession hides the replaced prompt and its interrupted turn; the replacement stays', async () => {
  await withDatabase(async (sandbox) => {
    await writeSupersessionTranscript(sandbox, supersessionTranscript('the replacement prompt'));
    sessionTurnSupersessionsDb.record({
      sessionId: SUPERSESSION_SESSION_ID,
      supersededUserRowId: 's-u1',
    });

    const history = await new CodebuddySessionsProvider().fetchHistory(SUPERSESSION_SESSION_ID);
    assert.deepEqual(textMessages(history.messages), ['the replacement prompt']);
    assert.equal(history.total, 1);
  });
});

test('without an explicit record the same transcript keeps both turns', async () => {
  await withDatabase(async (sandbox) => {
    await writeSupersessionTranscript(sandbox, supersessionTranscript('the replacement prompt'));

    const history = await new CodebuddySessionsProvider().fetchHistory(SUPERSESSION_SESSION_ID);
    assert.deepEqual(textMessages(history.messages), [
      'the prompt that will be replaced',
      'a half-finished answer',
      'the replacement prompt',
    ]);
    assert.equal(history.total, 3);
  });
});

test('a record without a following user turn hides nothing (the replacement never started)', async () => {
  await withDatabase(async (sandbox) => {
    await writeSupersessionTranscript(sandbox, supersessionTranscript(null));
    sessionTurnSupersessionsDb.record({
      sessionId: SUPERSESSION_SESSION_ID,
      supersededUserRowId: 's-u1',
    });

    const history = await new CodebuddySessionsProvider().fetchHistory(SUPERSESSION_SESSION_ID);
    assert.deepEqual(textMessages(history.messages), [
      'the prompt that will be replaced',
      'a half-finished answer',
    ]);
  });
});

test('the projection is record-driven, not text-driven: different replacement text still hides', async () => {
  await withDatabase(async (sandbox) => {
    await writeSupersessionTranscript(
      sandbox,
      supersessionTranscript('completely unrelated wording, nothing in common'),
    );
    sessionTurnSupersessionsDb.record({
      sessionId: SUPERSESSION_SESSION_ID,
      supersededUserRowId: 's-u1',
    });

    const history = await new CodebuddySessionsProvider().fetchHistory(SUPERSESSION_SESSION_ID);
    assert.deepEqual(textMessages(history.messages), [
      'completely unrelated wording, nothing in common',
    ]);
  });
});

test('a missing table, a stale record or an unknown session never fails the history fetch', async () => {
  await withDatabase(async (sandbox) => {
    await writeSupersessionTranscript(sandbox, supersessionTranscript('the replacement prompt'));
    sessionTurnSupersessionsDb.record({
      sessionId: SUPERSESSION_SESSION_ID,
      supersededUserRowId: 'no-such-row',
    });

    const provider = new CodebuddySessionsProvider();
    const stale = await provider.fetchHistory(SUPERSESSION_SESSION_ID);
    assert.equal(textMessages(stale.messages).length, 3, 'a stale record hides nothing');

    const unknown = await provider.fetchHistory('cb-unknown-session');
    assert.deepEqual(unknown.messages, []);
    assert.equal(unknown.total, 0);

    getConnection().exec('DROP TABLE session_turn_supersessions');
    const noTable = await provider.fetchHistory(SUPERSESSION_SESSION_ID);
    assert.equal(textMessages(noTable.messages).length, 3, 'no table means no projection');
  });
});

/**
 * A turn aborted as a plain-text `status:"incomplete"` assistant row.
 *
 * Measured on a real transcript (2026-12-13): the aborted reply has no tool
 * call at all — it is one assistant `message` with `status:"incomplete"`,
 * `providerData.skipRun:true` and `providerData.error.message:"Interrupted by
 * user"`. Its `parentId` names the row before it, so the user prompt it
 * belongs to is reachable by walking the chain (here, one hop).
 */
const INCOMPLETE_SESSION_ID = 'cb-incomplete-session';

const incompleteTranscript = (): Json[] => [
  {
    type: 'message', id: 'inc-u1', role: 'user', timestamp: '2026-12-10T00:00:00.000Z',
    content: [{ type: 'input_text', text: 'the prompt that was interrupted' }],
  },
  {
    type: 'message', id: 'inc-m1', parentId: 'inc-u1', role: 'assistant', status: 'incomplete',
    timestamp: '2026-12-10T00:00:01.000Z',
    content: [{ type: 'output_text', text: 'Interrupted by user' }],
    providerData: { skipRun: true, error: { message: 'Interrupted by user' } },
  },
  {
    type: 'message', id: 'inc-u2', role: 'user', timestamp: '2026-12-10T00:00:02.000Z',
    content: [{ type: 'input_text', text: 'the replacement prompt' }],
  },
];

const writeIncompleteTranscript = async (sandbox: Sandbox): Promise<void> => {
  const projectsRoot = resolveCodebuddyProjectsRoot(sandbox.home);
  const transcriptPath = path.join(
    projectsRoot,
    codebuddyProjectSlug(FIXTURE_PROJECT),
    `${INCOMPLETE_SESSION_ID}.jsonl`,
  );
  await mkdir(path.dirname(transcriptPath), { recursive: true });
  await writeFile(
    transcriptPath,
    `${incompleteTranscript().map((row) => JSON.stringify(row)).join('\n')}\n`,
    'utf8',
  );
  await new CodebuddySessionSynchronizer({ projectsRoot }).synchronize();
};

test('an aborted turn normalizes to an interruption marker addressed from the previous user prompt', () => {
  const rows = incompleteTranscript();
  const interruptedRow = rows.find((row) => row.id === 'inc-m1');
  assert.ok(interruptedRow);

  const [marker] = normalizeCodebuddyTranscriptRow(interruptedRow, INCOMPLETE_SESSION_ID, { rows });
  assert.ok(marker);
  assert.equal(marker.kind, 'text');
  assert.equal(marker.role, 'assistant');
  assert.equal(marker.interrupted, true, 'the row is a terminal marker, not an answer');
  assert.equal(marker.interruptedBy, 'user');
  assert.equal(marker.editAnchorId, 'inc-u1', 'the parentId chain names the user prompt');
  assert.equal(marker.editAnchorContent, 'the prompt that was interrupted');

  // The fallback: a hand-written row without `parentId` still resolves the
  // nearest preceding user row in file order.
  const withoutParent = { ...interruptedRow, parentId: undefined };
  const [fallback] = normalizeCodebuddyTranscriptRow(withoutParent, INCOMPLETE_SESSION_ID, {
    rows: [rows[0], withoutParent, rows[2]],
  });
  assert.equal(fallback.interrupted, true);
  assert.equal(fallback.editAnchorId, 'inc-u1');

  // An ordinary assistant row is never a marker.
  const ordinary = {
    type: 'message', id: 'inc-a', role: 'assistant',
    content: [{ type: 'output_text', text: 'done' }],
  };
  const [plain] = normalizeCodebuddyTranscriptRow(ordinary, INCOMPLETE_SESSION_ID, { rows });
  assert.equal(plain.interrupted, undefined);
  assert.equal(plain.editAnchorId, undefined);
});

test('fetchHistory surfaces the incomplete-turn reading and withholds it while running', async () => {
  await withDatabase(async (sandbox) => {
    await writeIncompleteTranscript(sandbox);
    const provider = new CodebuddySessionsProvider();

    const history = await provider.fetchHistory(INCOMPLETE_SESSION_ID);
    assert.equal(history.turnInterrupted?.reason, 'turn-ended-incomplete');
    assert.equal(history.turnInterrupted?.editAnchorId, 'inc-u1');
    const marker = history.messages.find((message) => message.interrupted);
    assert.ok(marker, 'the marker row is the durable trace the read returns');
    assert.equal(marker.editAnchorId, 'inc-u1');

    // A live run withholds the reading: the turn is still being written, so it
    // is not an interruption yet.
    const running = await provider.fetchHistory(INCOMPLETE_SESSION_ID, { running: true });
    assert.equal(running.turnInterrupted, null);
  });
});

/**
 * The persisted tool rows share the live frame's identity.
 *
 * Measured on a real transcript (2026-12-11): every `function_call` /
 * `function_call_result` pair carries one `callId` (`chatcmpl-tool-…`, unique
 * per call), and `codebuddy-acp-normalize.ts` addresses the live frame with
 * that same token (`id = toolCallId`). Before this criterion the history reader
 * left `id` to `createNormalizedMessage`, i.e. a fresh `tool_use_<uuid>` per
 * read — so a live row and its persisted row were never the same id and
 * `computeMerged`'s exact-id dedupe could not recognise them.
 */
test('history tool rows are addressed by callId, stably, and use/result differ', () => {
  const rows = readFileSync(FIXTURE_PATH, 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as Json);
  const callRow = rows.find((row) => row.type === 'function_call');
  const resultRow = rows.find((row) => row.type === 'function_call_result');
  assert.ok(callRow && resultRow, 'the fixture carries a measured call/result pair');
  const callId = String(callRow.callId);
  assert.equal(resultRow.callId, callId, 'the measured pair shares one callId');

  const [toolUse] = normalizeCodebuddyTranscriptRow(callRow, FIXTURE_SESSION_ID);
  const [toolResult] = normalizeCodebuddyTranscriptRow(resultRow, FIXTURE_SESSION_ID);
  assert.ok(toolUse && toolResult);

  // The persisted id IS the live frame's id, so `serverIds.has(liveRow.id)`
  // matches: `id === toolId === callId` on both surfaces.
  assert.equal(toolUse.kind, 'tool_use');
  assert.equal(toolUse.id, callId, 'the persisted tool_use id is the live id (toolCallId/callId)');
  assert.equal(toolUse.toolId, callId);

  assert.equal(toolResult.kind, 'tool_result');
  assert.equal(toolResult.toolId, callId, 'the result still names its call by toolId');
  // Distinct ids: sharing one folds the call and its terminal half into one row
  // and loses `Output`. The suffix is still a stable function of callId.
  assert.notEqual(toolResult.id, toolUse.id, 'tool_use and tool_result must not share an id');
  assert.equal(toolResult.id, `${callId}:result`, 'the result id is a stable callId derivation');
  assert.equal(toolUse.content, undefined, 'a call row carries no prose');
  assert.equal(toolResult.content, 'Stdout: done', 'the measured result content is unchanged');

  // Re-normalizing is deterministic (no uuid minted per call); this is what
  // makes a row read in two different pages the same row.
  assert.equal(normalizeCodebuddyTranscriptRow(callRow, FIXTURE_SESSION_ID)[0].id, toolUse.id);
  assert.equal(normalizeCodebuddyTranscriptRow(resultRow, FIXTURE_SESSION_ID)[0].id, toolResult.id);
});

test('the same callId reads as one id across two different page windows', async () => {
  await withDatabase(async (sandbox) => {
    const projectsRoot = resolveCodebuddyProjectsRoot(sandbox.home);
    const transcriptPath = path.join(
      projectsRoot,
      codebuddyProjectSlug(FIXTURE_PROJECT),
      `${FIXTURE_SESSION_ID}.jsonl`,
    );
    await copyFixture(transcriptPath);
    await new CodebuddySessionSynchronizer({ projectsRoot }).synchronize();

    const provider = new CodebuddySessionsProvider();
    // The fixture's transcript is [user, thinking, tool_use, assistant]: the
    // tool call is the third row, and these two tail windows each include it
    // from a different side (offset 0 starts after the thinking row; offset 1
    // reaches back over it and the user row).
    const headWindow = await provider.fetchHistory(FIXTURE_SESSION_ID, { limit: 2, offset: 0 });
    const deepWindow = await provider.fetchHistory(FIXTURE_SESSION_ID, { limit: 3, offset: 1 });
    assert.equal(headWindow.total, deepWindow.total);

    const headToolUse = headWindow.messages.find((message) => message.kind === 'tool_use');
    const deepToolUse = deepWindow.messages.find((message) => message.kind === 'tool_use');
    assert.ok(headToolUse && deepToolUse, 'both windows read the tool call');
    assert.equal(headToolUse.id, deepToolUse.id, 'one callId is one id across page windows');
    assert.equal(headToolUse.id, 'chatcmpl-tool-fixture-1');
    assert.equal(headToolUse.toolId, deepToolUse.toolId);

    // The prose rows keep their own identity: the user row is the edit/fork
    // address, so its id and anchor are the transcript's own `m-1` in any page
    // window (and the change here did not touch that path).
    for (const window of [headWindow, deepWindow]) {
      const userRow = window.messages.find((message) => message.kind === 'text' && message.role === 'user');
      if (!userRow) {
        continue;
      }
      assert.equal(userRow.id, 'm-1');
      assert.equal(userRow.transcriptAnchorId, 'm-1');
    }
    assert.ok(
      headWindow.messages.concat(deepWindow.messages).some((message) => message.id === 'm-1'),
      'at least one window carries the measured user row unchanged',
    );
  });
});

test('MCP mounts user, project and local scopes and writes the CLI-shaped config files', async () => {
  const sandbox = await createSandbox();
  try {
    const mcp = new CodebuddyMcpProvider(() => sandbox.home);
    // All three measured scopes are modeled; an empty workspace simply reads
    // empty project/local maps instead of being refused.
    assert.deepEqual(await mcp.listServersForScope('project', { workspacePath: sandbox.dir }), []);
    assert.deepEqual(await mcp.listServersForScope('local', { workspacePath: sandbox.dir }), []);

    const written = await mcp.upsertServer({
      name: 'probe',
      scope: 'user',
      transport: 'stdio',
      command: 'node',
      args: ['/opt/probe.js'],
    });
    assert.equal(written.name, 'probe');

    const configPath = path.join(sandbox.home, '.codebuddy', '.mcp.json');
    const onDisk = JSON.parse(await readFile(configPath, 'utf8')) as Json;
    const servers = onDisk.mcpServers as Record<string, Json>;
    assert.equal(servers.probe.command, 'node');
    assert.deepEqual(servers.probe.args, ['/opt/probe.js']);
    // The measured CLI writes a non-standard `print:true` flag on every entry.
    assert.equal(servers.probe.print, true);
    assert.equal(servers.probe.type, 'stdio');

    const userServers = await mcp.listServersForScope('user');
    assert.equal(userServers.length, 1);
    assert.equal(userServers[0].provider, 'codebuddy');
    assert.equal(userServers[0].transport, 'stdio');
  } finally {
    await sandbox.dispose();
  }
});

test('the model catalog is runtime data from session/new, with one default fallback row', async () => {
  const models = new CodebuddyProviderModels();
  const empty = await models.getSupportedModels();
  // M6: an empty runtime catalog offers ONE selectable row — the measured
  // default — so the session gateway can accept the model the composer already
  // shows before the first turn has asked the runtime. It is not a static
  // catalog: exactly one measured value, replaced whole by the first reply.
  assert.equal(empty.OPTIONS.length, 1);
  assert.equal(empty.OPTIONS[0].value, CODEBUDDY_DEFAULT_MODEL);
  assert.equal(empty.DEFAULT, CODEBUDDY_DEFAULT_MODEL);
  assert.equal(empty.DEFAULT, 'hy4std');

  models.recordAvailableModels({
    currentModelId: 'hy4std',
    availableModels: [
      { modelId: 'hy4std', name: 'Hy4', _meta: { supportsImages: true, maxInputTokens: 960000, effortOptions: ['high'] } },
      { modelId: 'glm-5.4', name: 'GLM 5.4', _meta: { supportsImages: true, maxInputTokens: 1000000, effortOptions: ['low', 'high', 'max'] } },
    ],
  });

  const live = await models.getSupportedModels();
  assert.equal(live.OPTIONS.length, 2);
  assert.equal(live.OPTIONS[0].value, 'hy4std');
  assert.equal(live.OPTIONS[0].contextWindow, 960000);
  assert.deepEqual(live.OPTIONS[1].effort?.values.map((value) => value.value), ['low', 'high', 'max']);
  assert.deepEqual(await models.getCurrentActiveModel(), { model: 'hy4std' });

  models.clear();
  const cleared = await models.getSupportedModels();
  assert.equal(cleared.OPTIONS.length, 1);
  assert.equal(cleared.OPTIONS[0].value, CODEBUDDY_DEFAULT_MODEL);
});

test('no codebuddy module exposes a user-defined model write path', async () => {
  const files = await collectTypeScriptFiles(CODEBUDDY_DIRECTORY);
  assert.ok(files.length > 0);
  for (const file of files) {
    const source = await readFile(file, 'utf8');
    assert.ok(
      !/customModels|addCustomModel/.test(source),
      `${path.relative(CODEBUDDY_DIRECTORY, file)} must not carry a user-defined model path`,
    );
  }
});
