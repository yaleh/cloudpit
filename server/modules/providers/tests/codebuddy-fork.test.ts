/**
 * codebuddy — the fork path: measured argv, file evidence, anchor cut, sidecar.
 *
 * The resident ACP `session/fork` is method-not-found, but the CLI's per-run
 * `codebuddy -r <source> --fork-session --session-id <new>` WITHOUT `-p` was
 * measured (proposal §3, 2026-12-13) to write a real new transcript that ACP
 * `session/load` replays. This criterion drives that verb against the committed
 * fake, then pins what the provider must add on top:
 *
 *   (a) the argv carries no `-p`; success is the copied FILE containing the
 *       source history to the cut row — not exit code, not stdout, not
 *       `session/load` (all three are measured non-evidence);
 *   (b) the copy is cut at the assistant anchor (inclusive), so the next turn
 *       disappears, and the cut file replays only its prefix through ACP;
 *   (c) the source transcript and its sidecar are byte-identical afterwards;
 *   (d) `<source>/tool-results/` is copied to `<new>/tool-results/` and the new
 *       transcript's absolute links are rewritten (no sidecar ⇒ no empty dir);
 *   (e) `sessionsService.forkSessionById` stores the new provider id and path
 *       and leaves the source app row untouched.
 *
 * Run directly:
 *   npx tsx --tsconfig server/tsconfig.json --test \
 *     server/modules/providers/tests/codebuddy-fork.test.ts
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { access, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  closeConnection,
  getConnection,
  initializeDatabase,
  sessionsDb,
} from '@/modules/database/index.js';
import { CodebuddyForkProvider } from '@/modules/providers/list/codebuddy/sessions/codebuddy-fork.provider.js';
import {
  codebuddyProjectSlug,
  resolveCodebuddyProjectsRoot,
} from '@/modules/providers/list/codebuddy/sessions/codebuddy-sessions.js';
import { providerRegistry } from '@/modules/providers/provider.registry.js';
import { sessionsService } from '@/modules/providers/services/sessions/sessions.service.js';
import type { IProviderFork } from '@/shared/interfaces.js';

import {
  createFakeCodebuddySandbox,
  spawnFakeCodebuddyAcp,
  type FakeCodebuddySandbox,
} from './helpers/fake-codebuddy-executable.js';

type Json = Record<string, unknown>;

const SOURCE_ID = 'cb-fork-source';
const sha256 = (bytes: Buffer | string): string => createHash('sha256').update(bytes).digest('hex');
const exists = async (filePath: string): Promise<boolean> =>
  access(filePath).then(() => true).catch(() => false);

type ForkSandbox = {
  sandbox: FakeCodebuddySandbox;
  projectPath: string;
  sourcePath: string;
  sourceSha: string;
  dispose: () => Promise<void>;
};

/** Seeds the measured two-turn transcript (with an optional tool-results sidecar). */
const sourceRows = (sidecarDirectory: string | null): Json[] => {
  const rows: Json[] = [
    { type: 'message', id: 'u1', role: 'user', timestamp: '2026-12-13T00:00:00.000Z', content: [{ type: 'input_text', text: 'first question' }] },
    { type: 'reasoning', timestamp: '2026-12-13T00:00:01.000Z', rawContent: [{ type: 'reasoning_text', text: 'thinking one' }] },
    { type: 'function_call', callId: 'c1', name: 'Bash', arguments: '{"command":"ls"}', timestamp: '2026-12-13T00:00:02.000Z' },
    {
      type: 'function_call_result', callId: 'c1', name: 'Bash', status: 'completed',
      output: { type: 'text', text: 'ok' }, timestamp: '2026-12-13T00:00:03.000Z',
      providerData: {
        toolResult: {
          content: 'ok',
          ...(sidecarDirectory
            ? { rawResponse: { exitCode: 0, persistedOutputPath: path.join(sidecarDirectory, 'tool-1.txt') } }
            : {}),
        },
      },
    },
    { type: 'message', id: 'n1', role: 'assistant', timestamp: '2026-12-13T00:00:04.000Z', content: [{ type: 'text', text: 'Let me check.' }] },
    { type: 'message', id: 'a1', role: 'assistant', timestamp: '2026-12-13T00:00:05.000Z', content: [{ type: 'text', text: 'first answer' }] },
    { type: 'message', id: 'u2', role: 'user', timestamp: '2026-12-13T00:00:06.000Z', content: [{ type: 'input_text', text: 'second question' }] },
    { type: 'message', id: 'a2', role: 'assistant', timestamp: '2026-12-13T00:00:07.000Z', content: [{ type: 'text', text: 'second answer' }] },
  ];
  return rows;
};

const createForkSandbox = async (
  extraEnv: NodeJS.ProcessEnv = {},
  options: { withSidecar?: boolean } = {},
): Promise<ForkSandbox> => {
  const sandbox = await createFakeCodebuddySandbox({ authenticated: true, env: extraEnv });
  const projectPath = path.join(sandbox.dir, 'project');
  await mkdir(projectPath, { recursive: true });
  const slugDirectory = path.join(
    resolveCodebuddyProjectsRoot(sandbox.homeDir),
    codebuddyProjectSlug(projectPath),
  );
  await mkdir(slugDirectory, { recursive: true });
  const sidecarDirectory = path.join(slugDirectory, SOURCE_ID, 'tool-results');
  if (options.withSidecar) {
    await mkdir(sidecarDirectory, { recursive: true });
    await writeFile(path.join(sidecarDirectory, 'tool-1.txt'), 'SIDE-CAR-BYTES');
  }
  const sourcePath = path.join(slugDirectory, `${SOURCE_ID}.jsonl`);
  const content = `${sourceRows(options.withSidecar ? sidecarDirectory : null)
    .map((row) => JSON.stringify(row)).join('\n')}\n`;
  await writeFile(sourcePath, content, 'utf8');
  return {
    sandbox,
    projectPath,
    sourcePath,
    sourceSha: sha256(content),
    dispose: () => rm(sandbox.dir, { recursive: true, force: true }),
  };
};

const readForkRows = async (filePath: string): Promise<Json[]> =>
  (await readFile(filePath, 'utf8'))
    .split('\n')
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line) as Json);

const withDatabase = async <T>(run: () => Promise<T> | T): Promise<T> => {
  const previous = process.env.DATABASE_PATH;
  const directory = await mkdtemp(path.join(os.tmpdir(), 'codebuddy-fork-db-'));
  closeConnection();
  process.env.DATABASE_PATH = path.join(directory, 'auth.db');
  await writeFile(process.env.DATABASE_PATH, '');
  await initializeDatabase();
  try {
    return await run();
  } finally {
    closeConnection();
    if (previous === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = previous;
    await rm(directory, { recursive: true, force: true });
  }
};

const forkOptions = (forkSandbox: ForkSandbox, extraEnv: NodeJS.ProcessEnv = {}) => ({
  command: forkSandbox.sandbox.executable,
  env: { ...forkSandbox.sandbox.env, ...extraEnv },
  timeoutMs: 10_000,
});

test('(a) the measured no-p argv writes the copy; file evidence, not exit/stdout/load', async () => {
  const readings = path.join(await mkdtemp(path.join(os.tmpdir(), 'cb-fork-readings-')), 'readings.jsonl');
  const forkSandbox = await createForkSandbox({ FAKE_CODEBUDDY_READINGS: readings });
  try {
    const provider = new CodebuddyForkProvider(forkOptions(forkSandbox));
    const forked = await provider.forkSession({
      providerSessionId: SOURCE_ID,
      jsonlPath: forkSandbox.sourcePath,
      projectPath: forkSandbox.projectPath,
    });

    const forkedPath = path.join(path.dirname(forkSandbox.sourcePath), `${forked.providerSessionId}.jsonl`);
    assert.equal(forked.jsonlPath, forkedPath, 'the return names the file the CLI wrote');
    const rows = await readForkRows(forkedPath);
    const ids = rows.map((row) => row.id).filter(Boolean);
    assert.deepEqual(ids, ['u1', 'n1', 'a1', 'u2', 'a2'], 'the full source history is copied');
    assert.ok(
      rows.some((row) => row.type === 'session-meta' && row.sessionId === forked.providerSessionId),
      'the CLI’s own session-meta names the new id',
    );

    const forkReading = (await readFile(readings, 'utf8'))
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as Json)
      .find((entry) => entry.kind === 'fork');
    assert.ok(forkReading, 'the fake recorded the verb it received');
    assert.deepEqual(forkReading.argv, [
      '-r', SOURCE_ID, '--fork-session', '--session-id', forked.providerSessionId,
    ], 'exactly the measured argv, and no -p');

    assert.equal(sha256(await readFile(forkSandbox.sourcePath)), forkSandbox.sourceSha, 'the source is byte-identical');
  } finally {
    await forkSandbox.dispose();
  }
});

test('(b) the anchor cut keeps through the answer and drops the next turn; ACP replays only the prefix', async () => {
  const forkSandbox = await createForkSandbox();
  try {
    const provider = new CodebuddyForkProvider(forkOptions(forkSandbox));
    const forked = await provider.forkSession({
      providerSessionId: SOURCE_ID,
      jsonlPath: forkSandbox.sourcePath,
      projectPath: forkSandbox.projectPath,
      upToAnchorId: 'a1',
    });
    const rows = await readForkRows(forked.jsonlPath);
    const ids = rows.map((row) => row.id).filter(Boolean);
    assert.deepEqual(ids, ['u1', 'n1', 'a1'], 'the anchor answer is the last kept row');
    assert.ok(
      !rows.some((row) => row.id === 'u2' || row.id === 'a2'),
      'the next turn and everything after it are gone',
    );

    const transport = spawnFakeCodebuddyAcp(forkSandbox.sandbox);
    try {
      await transport.request('session/load', {
        sessionId: forked.providerSessionId,
        cwd: forkSandbox.projectPath,
        mcpServers: [],
      });
      await transport.waitForUpdate(
        (update) => (update?._meta as Json)?.['codebuddy.ai/historyReplay'] === 'end',
        5_000,
      );
      const replayed = transport.updates
        .filter((update) => update?.sessionUpdate === 'agent_message_chunk')
        .map((update) => String((update?.content as Json)?.text ?? ''));
      assert.ok(replayed.includes('first answer'), 'the kept answer replays');
      assert.ok(!replayed.includes('second answer'), 'the discarded turn does not replay');
      assert.ok(!replayed.includes('second question'), 'the discarded prompt does not replay');
    } finally {
      await transport.stop();
    }

    assert.equal(sha256(await readFile(forkSandbox.sourcePath)), forkSandbox.sourceSha, 'the source is byte-identical');
  } finally {
    await forkSandbox.dispose();
  }
});

test('(c) exit-0 with no file, and exit-0 with an empty file, are both FORK_FAILED', async () => {
  const forkSandbox = await createForkSandbox();
  try {
    for (const [flag, label] of [
      ['FAKE_CODEBUDDY_FORK_NO_FILE', 'no file'],
      ['FAKE_CODEBUDDY_FORK_EMPTY_FILE', 'empty file'],
    ] as const) {
      const provider = new CodebuddyForkProvider(forkOptions(forkSandbox, { [flag]: '1' }));
      await assert.rejects(
        () => provider.forkSession({
          providerSessionId: SOURCE_ID,
          jsonlPath: forkSandbox.sourcePath,
          projectPath: forkSandbox.projectPath,
        }),
        /FORK_FAILED|wrote no transcript|missing/i,
        `${label} must fail even though the CLI exits 0`,
      );
    }
  } finally {
    await forkSandbox.dispose();
  }
});

test('(d) a timed-out fork is terminated as a process group (TERM then KILL)', async () => {
  const pidFile = path.join(await mkdtemp(path.join(os.tmpdir(), 'cb-fork-pid-')), 'pid');
  const forkSandbox = await createForkSandbox({
    FAKE_CODEBUDDY_FORK_STALL: '1',
    FAKE_CODEBUDDY_FORK_PID_FILE: pidFile,
  });
  try {
    const provider = new CodebuddyForkProvider({
      ...forkOptions(forkSandbox),
      timeoutMs: 500,
      graceMs: 200,
      killMs: 500,
    });
    await assert.rejects(
      () => provider.forkSession({
        providerSessionId: SOURCE_ID,
        jsonlPath: forkSandbox.sourcePath,
        projectPath: forkSandbox.projectPath,
      }),
      /did not finish within 500ms/,
    );
    const pid = Number.parseInt(await readFile(pidFile, 'utf8'), 10);
    assert.ok(Number.isInteger(pid) && pid > 0, 'the stalled fork named its pid');
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.throws(() => process.kill(pid, 0), /ESRCH/, 'the process group was stopped');
  } finally {
    await forkSandbox.dispose();
  }
});

test('(e) tool-results are copied and rewritten; no sidecar means no empty directory', async () => {
  const withSidecar = await createForkSandbox({}, { withSidecar: true });
  try {
    const sidecarRoot = path.join(path.dirname(withSidecar.sourcePath), SOURCE_ID, 'tool-results');
    const sourceSidecarSha = sha256(await readFile(path.join(sidecarRoot, 'tool-1.txt')));
    const provider = new CodebuddyForkProvider(forkOptions(withSidecar));
    const forked = await provider.forkSession({
      providerSessionId: SOURCE_ID,
      jsonlPath: withSidecar.sourcePath,
      projectPath: withSidecar.projectPath,
    });

    const forkSidecarRoot = path.join(path.dirname(forked.jsonlPath), forked.providerSessionId, 'tool-results');
    assert.equal(
      sha256(await readFile(path.join(forkSidecarRoot, 'tool-1.txt'))),
      sourceSidecarSha,
      'the sidecar bytes travel with the fork',
    );
    const copiedRows = await readFile(forked.jsonlPath, 'utf8');
    assert.ok(copiedRows.includes(forkSidecarRoot), 'the absolute link points at the fork’s sidecar');
    assert.ok(!copiedRows.includes(sidecarRoot), 'no link still points into the source session');
    // The source sidecar is untouched, byte for byte.
    assert.equal(sha256(await readFile(path.join(sidecarRoot, 'tool-1.txt'))), sourceSidecarSha);
    assert.equal(sha256(await readFile(withSidecar.sourcePath)), withSidecar.sourceSha);
  } finally {
    await withSidecar.dispose();
  }

  const withoutSidecar = await createForkSandbox();
  try {
    const provider = new CodebuddyForkProvider(forkOptions(withoutSidecar));
    const forked = await provider.forkSession({
      providerSessionId: SOURCE_ID,
      jsonlPath: withoutSidecar.sourcePath,
      projectPath: withoutSidecar.projectPath,
    });
    assert.equal(
      await exists(path.join(path.dirname(forked.jsonlPath), forked.providerSessionId, 'tool-results')),
      false,
      'a session with no sidecar must not gain an empty one',
    );
  } finally {
    await withoutSidecar.dispose();
  }
});

test('(f) sessionsService stores the new provider id/path and leaves the source row untouched', async () => {
  const forkSandbox = await createForkSandbox();
  try {
    await withDatabase(async () => {
      const appSessionId = 'cb-fork-app-session';
      sessionsDb.createAppSession(appSessionId, 'codebuddy', forkSandbox.projectPath, 'Fork source');
      sessionsDb.assignProviderSessionId(appSessionId, SOURCE_ID);
      getConnection()
        .prepare('UPDATE sessions SET jsonl_path = ? WHERE session_id = ?')
        .run(forkSandbox.sourcePath, appSessionId);

      const codebuddy = providerRegistry.resolveProvider('codebuddy') as { fork?: IProviderFork };
      const realFork = codebuddy.fork;
      Object.defineProperty(codebuddy, 'fork', {
        value: new CodebuddyForkProvider(forkOptions(forkSandbox)),
        configurable: true,
        writable: true,
      });
      try {
        const result = await sessionsService.forkSessionById(appSessionId, { upToAnchorId: 'a1' });
        const forkedRow = sessionsDb.getSessionById(result.sessionId);
        assert.ok(forkedRow);
        const forkedPath = path.join(
          path.dirname(forkSandbox.sourcePath),
          `${forkedRow?.provider_session_id}.jsonl`,
        );
        assert.equal(forkedRow?.provider_session_id, path.basename(forkedPath, '.jsonl'));
        assert.equal(forkedRow?.jsonl_path, forkedPath);
        assert.equal(forkedRow?.forked_from_session_id, appSessionId);
        assert.deepEqual(
          (await readForkRows(forkedPath)).map((row) => row.id).filter(Boolean),
          ['u1', 'n1', 'a1'],
        );

        const sourceRow = sessionsDb.getSessionById(appSessionId);
        assert.equal(sourceRow?.provider_session_id, SOURCE_ID);
        assert.equal(sourceRow?.jsonl_path, forkSandbox.sourcePath);
        assert.equal(sha256(await readFile(forkSandbox.sourcePath)), forkSandbox.sourceSha);
      } finally {
        Object.defineProperty(codebuddy, 'fork', { value: realFork, configurable: true, writable: true });
      }
    });
  } finally {
    await forkSandbox.dispose();
  }
});
