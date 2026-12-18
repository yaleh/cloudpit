import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { closeConnection, initializeDatabase, projectsDb, sessionsDb } from '@/modules/database/index.js';
import { classifyEphemeralProjectPath } from '@/shared/utils.js';
import { providerRegistry } from '@/modules/providers/provider.registry.js';
import { ClaudeSessionSynchronizer } from '@/modules/providers/list/claude/claude-session-synchronizer.provider.js';
import { sessionSynchronizerService } from '@/modules/providers/services/sessions/session-synchronizer.service.js';
import { installDiscussionForkSessionPort } from '@/shared/ports/discussion-fork-sessions.port.js';

async function withIsolatedDatabase(run: () => Promise<void>): Promise<void> {
  const previousDatabasePath = process.env.DATABASE_PATH;
  const tempDirectory = await mkdtemp(path.join(os.tmpdir(), 'session-exclusions-db-'));
  closeConnection();
  process.env.DATABASE_PATH = path.join(tempDirectory, 'auth.db');
  await initializeDatabase();
  try {
    await run();
  } finally {
    closeConnection();
    if (previousDatabasePath === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = previousDatabasePath;
    await rm(tempDirectory, { recursive: true, force: true });
  }
}

/** Replaces the provider registry's scan with one that indexes the given paths as sessions. */
function stubScan(projectPaths: string[]): () => void {
  const original = providerRegistry.listProviders;
  providerRegistry.listProviders = (() => [{
    id: 'claude',
    sessionSynchronizer: {
      async synchronize() {
        projectPaths.forEach((projectPath, index) => {
          sessionsDb.createSession(
            `exclusion-${index}`,
            'claude',
            projectPath,
            'name',
            '2024-01-01 00:00:00',
            '2024-01-01 00:00:00',
          );
        });
        return projectPaths.length;
      },
      async synchronizeFile() {
        return null;
      },
    },
  }]) as unknown as typeof providerRegistry.listProviders;
  return () => {
    providerRegistry.listProviders = original;
  };
}

test('AC9: the default configuration indexes no /tmp or /var/tmp project; opt-out indexes them', async () => {
  // `shouldIgnoreEphemeralSessionIndex` deliberately disables the filter when the process HOME is
  // itself temporary (an isolated suite or throw-away instance): its temp projects are then the
  // fixture's subject matter, not a real user's. This criterion is about the REAL-home default, so
  // pin HOME to a stable non-ephemeral directory, not to a checkout that may itself be under /tmp
  // (goal-merge worktrees are), and restore the ambient value afterwards.
  const previousHome = process.env.HOME;
  const stableHome = process.env.CLOUDPIT_TEST_STABLE_HOME
    ?? path.join(os.homedir(), '.cache', 'cloudpit-test-home');
  assert.equal(classifyEphemeralProjectPath(stableHome), null, 'the test HOME must be non-ephemeral');
  process.env.HOME = stableHome;
  try {
    await withIsolatedDatabase(async () => {
      const previousSetting = process.env.SESSION_INDEX_IGNORE_EPHEMERAL_PATHS;
      const realProject = path.join(stableHome, 'session-exclusions-real-project');
      const restore = stubScan(['/tmp/session-exclusions-tmp', '/var/tmp/session-exclusions-var', realProject]);
      try {
        delete process.env.SESSION_INDEX_IGNORE_EPHEMERAL_PATHS;
        await sessionSynchronizerService.synchronizeSessions();

        assert.equal(projectsDb.getProjectPath('/tmp/session-exclusions-tmp'), null);
        assert.equal(projectsDb.getProjectPath('/var/tmp/session-exclusions-var'), null);
        assert.equal(sessionsDb.getSessionByProviderSessionId('exclusion-0'), null);
        assert.equal(sessionsDb.getSessionByProviderSessionId('exclusion-1'), null);
        assert.ok(projectsDb.getProjectPath(realProject), 'a real path is still indexed');

        process.env.SESSION_INDEX_IGNORE_EPHEMERAL_PATHS = 'false';
        await sessionSynchronizerService.synchronizeSessions();
        assert.ok(projectsDb.getProjectPath('/tmp/session-exclusions-tmp'));
        assert.ok(projectsDb.getProjectPath('/var/tmp/session-exclusions-var'));
        assert.ok(sessionsDb.getSessionByProviderSessionId('exclusion-0'));
      } finally {
        restore();
        if (previousSetting === undefined) delete process.env.SESSION_INDEX_IGNORE_EPHEMERAL_PATHS;
        else process.env.SESSION_INDEX_IGNORE_EPHEMERAL_PATHS = previousSetting;
      }
    });
  } finally {
    if (previousHome === undefined) delete process.env.HOME;
    else process.env.HOME = previousHome;
  }
});

/**
 * A Claude home whose project directory starts with ONE mainline transcript.
 *
 * The project path deliberately lives under the repository (not the throw-away
 * temp root), so the ephemeral-path exclusion is not what keeps these rows
 * honest. The fork transcript is written later by the caller: the discussion is
 * created (the lane record names the fork id) before its transcript lands.
 */
async function withClaudeHome(
  run: (fixture: {
    home: string;
    projectPath: string;
    transcriptDirectory: string;
    writeTranscript: (sessionId: string) => Promise<string>;
  }) => Promise<void>,
): Promise<void> {
  const home = await mkdtemp(path.join(os.tmpdir(), 'claude-discussion-fork-scan-'));
  const projectPath = path.join(process.cwd(), 'session-exclusions-discussion-fork-project');
  const transcriptDirectory = path.join(home, 'projects', projectPath.replaceAll('/', '-'));
  await mkdir(transcriptDirectory, { recursive: true });
  const writeTranscript = async (sessionId: string) => {
    const filePath = path.join(transcriptDirectory, `${sessionId}.jsonl`);
    await writeFile(
      filePath,
      JSON.stringify({
        sessionId,
        cwd: projectPath,
        type: 'user',
        message: { role: 'user', content: `transcript for ${sessionId}` },
      }),
      'utf8',
    );
    return filePath;
  };
  try {
    await run({ home, projectPath, transcriptDirectory, writeTranscript });
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}

test('a discussion fork that lands after a scan is never indexed as an ordinary session', async () => {
  await withIsolatedDatabase(async () => {
    await withClaudeHome(async ({ home, writeTranscript }) => {
      const synchronizer = new ClaudeSessionSynchronizer({ home });
      await writeTranscript('main-session-1');

      // The discussion exists before its fork transcript does: the composition
      // root has installed the lane's reader, which already names the fork.
      installDiscussionForkSessionPort({
        listForkSessionIds: async () => new Set(['discussion-fork-1']),
      });
      try {
        // The creation-time scan sees only the mainline.
        await synchronizer.synchronize();
        assert.ok(sessionsDb.getSessionByProviderSessionId('main-session-1'), 'the mainline is indexed');
        assert.equal(sessionsDb.getSessionByProviderSessionId('discussion-fork-1'), null);

        // A send appends to the fork, so the transcript appears only now; the
        // next scan must still leave it out of the ordinary session list.
        const forkPath = await writeTranscript('discussion-fork-1');
        await synchronizer.synchronize();
        assert.ok(sessionsDb.getSessionByProviderSessionId('main-session-1'), 'the mainline stays indexed');
        assert.equal(
          sessionsDb.getSessionByProviderSessionId('discussion-fork-1'),
          null,
          'a discussion fork is addressed by its app id, never by an ordinary sidebar row',
        );

        // The watcher's single-file path reaches the same fork and must decide
        // the same way, or a discussion reappears as an editable session.
        assert.equal(await synchronizer.synchronizeFile(forkPath), null);
        assert.equal(sessionsDb.getSessionByProviderSessionId('discussion-fork-1'), null);
      } finally {
        installDiscussionForkSessionPort({ listForkSessionIds: async () => new Set() });
      }
    });
  });
});

test('negative control: removing the fork-id suppression indexes the post-send fork', async () => {
  await withIsolatedDatabase(async () => {
    await withClaudeHome(async ({ home, writeTranscript }) => {
      const synchronizer = new ClaudeSessionSynchronizer({ home });
      await writeTranscript('main-session-1');

      // No suppression installed: the same post-send scan the positive arm runs.
      installDiscussionForkSessionPort({ listForkSessionIds: async () => new Set() });
      try {
        await synchronizer.synchronize();
        await writeTranscript('discussion-fork-1');
        await synchronizer.synchronize();
        assert.ok(
          sessionsDb.getSessionByProviderSessionId('discussion-fork-1'),
          'without the reader the fork becomes an ordinary session — the positive reading is falsifiable',
        );
      } finally {
        installDiscussionForkSessionPort({ listForkSessionIds: async () => new Set() });
      }
    });
  });
});
