/**
 * Failure-guard criterion for the 2026-11-16 server crashes.
 *
 * The server exited 1 twice, tearing down 16 resident session scopes and killing
 * in-flight turns, and left no stack trace: the last log line was truncated
 * mid-token. This file measures three things with REAL child processes, because
 * the failure mode only exists at the process boundary:
 *
 *  1. RED BASELINE — the pre-fix wiring (`isolateInitialSyncFailure: false`)
 *     really does exit 1 when the database is unopenable.
 *  2. GREEN — the fixed wiring (`startSessionsWatcherSafely`) keeps a process
 *     serving, AND the fatal path writes the full stack synchronously before
 *     exiting, ending on a complete line.
 *  3. INTERRUPT MARKER — a transcript whose last turn stopped mid-tool-call
 *     carries a machine-readable `turnInterrupted` reading, gated off while the
 *     session is running.
 *
 * Reproduce with ONE file (never the full suite from a session):
 *   bash scripts/with-memory-cap.sh npx tsx --tsconfig server/tsconfig.json \
 *     --test server/modules/providers/tests/sessions-watcher-failure-guard.test.ts
 */

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { closeConnection, initializeDatabase, sessionsDb } from '@/modules/database/index.js';
import { ClaudeSessionsProvider } from '@/modules/providers/list/claude/claude-sessions.provider.js';

/** Repository root, so a child resolves the same tsconfig paths this file does. */
const REPO_ROOT = path.resolve(import.meta.dirname, '../../../..');

const SQLITE_OPEN_FAILURE = 'unable to open database file';

/** A fresh temp directory, removed by the caller. */
async function tempDirectory(prefix: string): Promise<string> {
  return mkdtemp(path.join(os.tmpdir(), prefix));
}

/**
 * Runs a test's body against an isolated SQLite database, restoring the previous
 * `DATABASE_PATH` afterwards. Same shape `claude-sessions.test.ts` uses, so the
 * history reader is driven through its real store rather than a stub.
 */
async function withIsolatedDatabase(runTest: () => void | Promise<void>): Promise<void> {
  const previousDatabasePath = process.env.DATABASE_PATH;
  const directory = await tempDirectory('watcher-failure-guard-db-');

  closeConnection();
  process.env.DATABASE_PATH = path.join(directory, 'auth.db');
  await initializeDatabase();

  try {
    await runTest();
  } finally {
    closeConnection();
    if (previousDatabasePath === undefined) {
      delete process.env.DATABASE_PATH;
    } else {
      process.env.DATABASE_PATH = previousDatabasePath;
    }
    await rm(directory, { recursive: true, force: true });
  }
}

type ChildRun = {
  code: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
};

/**
 * Spawns `script` under the repo's tsx loader and waits for it to exit.
 *
 * The child is a real process for the same reason the bug was real: an
 * unhandled rejection's consequence (exit 1) only exists there.
 */
async function runChildToExit(
  script: string,
  env: Record<string, string>,
  timeoutMs = 30_000,
): Promise<ChildRun> {
  const child = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      TSX_TSCONFIG_PATH: 'server/tsconfig.json',
      CLOUDCLI_WATCHER_MODE: 'poll',
      ...env,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let stdout = '';
  let stderr = '';
  child.stdout?.setEncoding('utf8');
  child.stderr?.setEncoding('utf8');
  child.stdout?.on('data', (chunk: string) => {
    stdout += chunk;
  });
  child.stderr?.on('data', (chunk: string) => {
    stderr += chunk;
  });

  const timer = setTimeout(() => {
    child.kill('SIGKILL');
  }, timeoutMs);

  const result = await new Promise<ChildRun>((resolve) => {
    child.once('exit', (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal, stdout, stderr });
    });
  });

  return result;
}

/**
 * Spawns `script`, waits for its `READY <port>` line, makes one HTTP request,
 * then stops it. `served` is the reading AC2(b) asks for: the process did not
 * die from the injected failure and could still answer.
 */
async function runChildAndProbe(
  script: string,
  env: Record<string, string>,
  timeoutMs = 30_000,
): Promise<{ served: boolean; stdout: string; stderr: string }> {
  const child = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      TSX_TSCONFIG_PATH: 'server/tsconfig.json',
      CLOUDCLI_WATCHER_MODE: 'poll',
      ...env,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let stdout = '';
  let stderr = '';
  child.stdout?.setEncoding('utf8');
  child.stderr?.setEncoding('utf8');

  const ready = new Promise<number>((resolve, reject) => {
    let buffer = '';
    child.stdout?.on('data', (chunk: string) => {
      stdout += chunk;
      buffer += chunk;
      const match = /READY (\d+)/.exec(buffer);
      if (match) {
        resolve(Number(match[1]));
      }
    });
    child.stderr?.on('data', (chunk: string) => {
      stderr += chunk;
    });
    const timer = setTimeout(() => reject(new Error(`child never became ready; stderr:\n${stderr}`)), timeoutMs);
    child.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`child exited (${code}) before becoming ready; stderr:\n${stderr}`));
    });
  });

  let served = false;
  try {
    const port = await ready;
    const response = await fetch(`http://127.0.0.1:${port}/`);
    served = response.status === 200 && (await response.text()) === 'alive';
  } finally {
    child.kill('SIGTERM');
    await new Promise<void>((resolve) => {
      if (child.exitCode !== null || child.signalCode !== null) {
        resolve();
        return;
      }
      child.once('exit', () => resolve());
      setTimeout(() => {
        child.kill('SIGKILL');
        resolve();
      }, 5_000);
    });
  }

  return { served, stdout, stderr };
}

/** A child that reproduces the PRE-FIX wiring: the sync rejection escapes. */
const RED_SCRIPT = `
import { sessionSynchronizerService } from '@/modules/providers/services/sessions/session-synchronizer.service.js';
import { initializeSessionsWatcher } from '@/modules/providers/services/sessions/sessions-watcher.service.js';

const error = new Error(${JSON.stringify(SQLITE_OPEN_FAILURE)});
error.name = 'SqliteError';
sessionSynchronizerService.synchronizeSessions = async () => { throw error; };

await initializeSessionsWatcher({ isolateInitialSyncFailure: false });
console.log('RED_SHOULD_NOT_REACH');
`;

/** A child that mounts the fixed wiring and keeps an HTTP server answering. */
const GREEN_SCRIPT = `
import { createServer } from 'node:http';
import { sessionSynchronizerService } from '@/modules/providers/services/sessions/session-synchronizer.service.js';
import { startSessionsWatcherSafely } from '@/modules/providers/services/sessions/sessions-watcher.service.js';

const error = new Error(${JSON.stringify(SQLITE_OPEN_FAILURE)});
error.name = 'SqliteError';

const server = createServer((_request, response) => {
  response.writeHead(200);
  response.end('alive');
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));

// Arm 1: the initial-sync isolation (real start pass, synchronizer failing).
sessionSynchronizerService.synchronizeSessions = async () => { throw error; };
await startSessionsWatcherSafely();

// Arm 2: the outer guard (a start pass that rejects outside the inner try).
await startSessionsWatcherSafely(async () => { throw error; });

console.log('READY ' + server.address().port);
`;

/** A child whose error reaches the top level, to prove the fatal path is whole. */
const FATAL_SCRIPT = `
import { installProcessCrashGuard } from '@/shared/process-crash-guard.js';

installProcessCrashGuard();

const error = new Error(${JSON.stringify(SQLITE_OPEN_FAILURE)});
error.name = 'SqliteError';
setTimeout(() => { throw error; }, 10);
setInterval(() => {}, 1000);
`;

test('AC2(a): the pre-fix wiring exits 1 on a database-open failure (red baseline)', async () => {
  const home = await tempDirectory('watcher-failure-red-home-');
  try {
    const run = await runChildToExit(RED_SCRIPT, { HOME: home, DATABASE_PATH: path.join(home, 'auth.db') });

    assert.equal(run.code, 1, `the unguarded start must exit 1; stdout:\n${run.stdout}\nstderr:\n${run.stderr}`);
    assert.ok(
      !run.stdout.includes('RED_SHOULD_NOT_REACH'),
      'control must not pass through the unguarded start',
    );
    // The evidence the production log failed to leave: the error's name and
    // message, plus a stack frame.
    assert.match(run.stderr, /SqliteError/);
    assert.match(run.stderr, new RegExp(SQLITE_OPEN_FAILURE.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    assert.match(run.stderr, /^\s+at /m, 'the red baseline must show the escaping frame');
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test('AC2(b)+AC3: the fixed wiring survives the same failure, still serves, and reports a complete stack', async () => {
  const home = await tempDirectory('watcher-failure-green-home-');
  try {
    const run = await runChildAndProbe(GREEN_SCRIPT, {
      HOME: home,
      DATABASE_PATH: path.join(home, 'auth.db'),
    });

    assert.ok(run.served, `the guarded child must still answer a request; stderr:\n${run.stderr}`);

    const report = run.stderr;
    // Both guard arms report, and both say the process kept serving.
    assert.match(report, /^\[crash-guard\] initial-session-sync-failure name=SqliteError message=unable to open database file$/m);
    assert.match(report, /^\[crash-guard\] watcher-start-failure name=SqliteError message=unable to open database file$/m);
    assert.match(report, /^\[crash-guard\] initial-session-sync-failure served-through$/m);
    assert.match(report, /^\[crash-guard\] watcher-start-failure served-through$/m);

    // AC3: the full stack, not `console.error(error.message)`.
    assert.match(report, /^\s+at /m, 'at least one stack frame must be logged');

    // No truncated final token (`…for provider "claud` was the production
    // shape). Every guard line this criterion names must be newline-terminated.
    assert.ok(
      report.includes('[crash-guard] watcher-start-failure served-through\n'),
      'the last guard line must be complete and newline-terminated',
    );
    assert.ok(!report.endsWith('claud'), 'stderr must not end mid-token');
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test('AC3: the fatal path writes the whole stack synchronously and exits 1 on a complete line', async () => {
  const home = await tempDirectory('watcher-failure-fatal-home-');
  try {
    const run = await runChildToExit(FATAL_SCRIPT, { HOME: home, DATABASE_PATH: path.join(home, 'auth.db') });

    assert.equal(run.code, 1, `an unhandled error must fail closed with 1; stderr:\n${run.stderr}`);
    assert.match(run.stderr, /^\[crash-guard\] uncaughtException name=SqliteError message=unable to open database file$/m);
    assert.match(run.stderr, /^\s+at /m, 'the fatal path must print the stack');
    assert.ok(
      run.stderr.includes('[crash-guard] uncaughtException exit-code=1\n'),
      'the completion line must be complete and newline-terminated',
    );

    const lastLine = run.stderr.trimEnd().split('\n').at(-1) ?? '';
    assert.equal(lastLine, '[crash-guard] uncaughtException exit-code=1', 'the log must end on a complete line');
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

/** The app-facing id and the provider-native id of the crash-interrupted session. */
const INTERRUPTED_SESSION_ID = 'session-crashed-mid-tool-call';

/**
 * Writes the transcript a crash leaves behind: the assistant's final row is a
 * `tool_use`, and no `tool_result` row follows it.
 */
async function writeInterruptedTranscript(directory: string): Promise<string> {
  const transcriptPath = path.join(directory, `${INTERRUPTED_SESSION_ID}.jsonl`);
  const rows = [
    {
      type: 'user',
      uuid: 'row-user-1',
      sessionId: INTERRUPTED_SESSION_ID,
      timestamp: '2026-11-16T06:46:18.000Z',
      message: { role: 'user', content: 'run the build' },
    },
    {
      type: 'assistant',
      uuid: 'row-assistant-1',
      sessionId: INTERRUPTED_SESSION_ID,
      timestamp: '2026-11-16T06:46:19.371Z',
      message: {
        role: 'assistant',
        content: [
          { type: 'tool_use', id: 'toolu_interrupted_1', name: 'Bash', input: { command: 'npm run build' } },
        ],
      },
    },
  ];
  await writeFile(transcriptPath, `${rows.map((row) => JSON.stringify(row)).join('\n')}\n`, 'utf8');
  return transcriptPath;
}

test('AC4: a crash-interrupted turn reads back as a machine-readable turnInterrupted marker', async () => {
  const root = await tempDirectory('watcher-failure-interrupt-');
  try {
    const transcriptPath = await writeInterruptedTranscript(root);

    await withIsolatedDatabase(async () => {
      const now = new Date().toISOString();
      sessionsDb.createSession(
        INTERRUPTED_SESSION_ID,
        'claude',
        root,
        'Crashed mid-tool-call',
        now,
        now,
        transcriptPath,
      );

      // After a restart nothing is processing the session, which is exactly the
      // reading the marker is gated on.
      const history = await new ClaudeSessionsProvider().fetchHistory(INTERRUPTED_SESSION_ID, {
        providerSessionId: INTERRUPTED_SESSION_ID,
        running: false,
      });

      // Field name AND value, verbatim — this is the user-visible signal entry
      // point (`GET /api/providers/sessions/:sessionId/messages` carries it on
      // `data.turnInterrupted`).
      assert.deepEqual(history.turnInterrupted, {
        toolUseId: 'toolu_interrupted_1',
        reason: 'transcript-ended-mid-tool-call',
      });

      // Negative control: the SAME file while the turn is live must not be
      // labelled interrupted — a running tool is not a lost one.
      const live = await new ClaudeSessionsProvider().fetchHistory(INTERRUPTED_SESSION_ID, {
        providerSessionId: INTERRUPTED_SESSION_ID,
        running: true,
      });
      assert.equal(live.turnInterrupted, null);
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
