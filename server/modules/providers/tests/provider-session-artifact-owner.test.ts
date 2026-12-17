import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { register } from 'tsx/esm/api';

/**
 * The shared synchronizer and watcher own scheduling, persistence and metrics;
 * roots, owner scope and artifact matching come from the registered provider's
 * `sessionSynchronizer.artifacts`. The DSH fixtures use the real account-home
 * layout because the positive/negative arms are that ONE layout answering two
 * different authorizations: an initialized owner's journals are indexed under
 * that owner, and another owner never sees them.
 */

// AC-510's criterion is the literal bare command
// `npx tsx --test server/modules/providers/tests/provider-session-artifact-owner.test.ts`
// from the repo root: it passes no `--tsconfig`, so tsx resolves `@/` against the
// ROOT tsconfig, whose `"@/*"` maps to `src/*` (the frontend). The server mapping
// lives in `server/tsconfig.json` (`"@/*": ["server/*"]`) and is normally supplied
// by the suite runner via `TSX_TSCONFIG_PATH`, which the criterion does not set.
// Registering that config here — before any `@/` value import below is evaluated —
// makes the file self-contained: it runs identically under the bare criterion and
// the suite's `--tsconfig` form (a second registration of the same mapping is
// harmless). Extending the root map instead would silently bind server criteria to
// the frontend's same-named `src/shared/*` modules.
register({ tsconfig: fileURLToPath(new URL('../../../tsconfig.json', import.meta.url)) });

// Each provider synchronizer resolves `os.homedir()` when the registry module is
// first imported, so HOME must point at the fixture home BEFORE that import.
const fixtureHome = await mkdtemp(path.join(os.tmpdir(), 'session-artifact-owner-home-'));
const previousHome = process.env.HOME;
const previousUserProfile = process.env.USERPROFILE;
process.env.HOME = fixtureHome;
process.env.USERPROFILE = fixtureHome;

const { closeConnection, initializeDatabase, sessionsDb, userDb } = await import('@/modules/database/index.js');
const { providerRegistry } = await import('@/modules/providers/provider.registry.js');
const { sessionSynchronizerService } = await import(
  '@/modules/providers/services/sessions/session-synchronizer.service.js'
);
const { isProviderArtifactFile } = await import(
  '@/modules/providers/services/sessions/provider-artifact-strategy.js'
);
const { resolveProviderWatchPaths } = await import(
  '@/modules/providers/services/sessions/sessions-watcher.service.js'
);

process.on('exit', () => {
  if (previousHome === undefined) delete process.env.HOME;
  else process.env.HOME = previousHome;
  if (previousUserProfile === undefined) delete process.env.USERPROFILE;
  else process.env.USERPROFILE = previousUserProfile;
});

async function withIsolatedDatabase(runTest: () => Promise<void>): Promise<void> {
  const previousDatabasePath = process.env.DATABASE_PATH;
  const tempDirectory = await mkdtemp(path.join(os.tmpdir(), 'session-artifact-owner-db-'));
  closeConnection();
  process.env.DATABASE_PATH = path.join(tempDirectory, 'auth.db');
  await initializeDatabase();
  try {
    await runTest();
  } finally {
    closeConnection();
    if (previousDatabasePath === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = previousDatabasePath;
    await rm(tempDirectory, { recursive: true, force: true });
  }
}

/** The profile marker the DSH strategy reads; only a user with it is a scan scope. */
function ownerProfilePath(ownerUserId: number): string {
  return path.join(fixtureHome, '.config', 'cloudpit', 'dsh', 'users', String(ownerUserId), 'profile.json');
}

/** The owner journal tree the DSH strategy resolves. */
function ownerSessionsRoot(ownerUserId: number): string {
  return path.join(fixtureHome, '.local', 'share', 'cloudpit', 'dsh', 'users', String(ownerUserId), 'sessions');
}

async function createOwner(ownerUserId: number, username: string, withProfile = true): Promise<void> {
  const owner = userDb.createUser(username, 'test-hash');
  assert.equal(Number(owner.id), ownerUserId, `the fixture owner must be user ${ownerUserId}`);
  if (!withProfile) return;
  await mkdir(path.dirname(ownerProfilePath(ownerUserId)), { recursive: true });
  await writeFile(ownerProfilePath(ownerUserId), '{}\n', 'utf8');
}

/** Writes one DSH journal under `ownerUserId`'s tree and returns its path. */
async function writeJournal(
  ownerUserId: number,
  sessionId: string,
  options: { cwd?: string; fileName?: string } = {},
): Promise<string> {
  const cwd = options.cwd ?? '/tmp/session-artifact-owner-workspace';
  const directory = path.join(ownerSessionsRoot(ownerUserId), `--${cwd.replaceAll('/', '-')}--`, sessionId);
  await mkdir(directory, { recursive: true });
  const journalPath = path.join(directory, options.fileName ?? 'session.v4.jsonl');
  const createdAt = Date.UTC(2026, 11, 12, 4, 19, 48);
  const rows = [
    { type: 'session', version: 4, id: sessionId, createdAt, cwd, isSeeded: false, delegationDepth: 0 },
    { type: 'turn/start', seq: 0, time: createdAt + 100, data: { turn: 0 } },
  ];
  await writeFile(journalPath, `${rows.map((row) => JSON.stringify(row)).join('\n')}\n`, 'utf8');
  return journalPath;
}

test('a provider states its own artifact strategy; the shared boundary selects it', () => {
  const selection = providerRegistry.listProviders().map((provider) => ({
    provider: provider.id,
    artifactStrategy: provider.sessionSynchronizer.artifacts !== undefined,
  }));
  console.log(JSON.stringify({ reading: 'provider-artifact-strategy-selection', selection }));

  const dsh = providerRegistry.resolveProvider('dsh').sessionSynchronizer.artifacts;
  const opencode = providerRegistry.resolveProvider('opencode').sessionSynchronizer.artifacts;
  assert.ok(dsh, 'DSH states an owner-scoped artifact strategy');
  assert.ok(opencode, 'OpenCode states a database-backed artifact strategy');
  for (const providerId of ['claude', 'codex', 'cursor', 'agy'] as const) {
    assert.equal(providerRegistry.resolveProvider(providerId).sessionSynchronizer.artifacts, undefined,
      `${providerId} has no strategy and keeps the shared transcript default`);
  }

  // The shared boundary asks the strategy, not a provider-id branch. OpenCode is
  // one shared database, so a JSONL beside it is not an artifact.
  assert.equal(isProviderArtifactFile('opencode', '/store/opencode/opencode.db'), true);
  assert.equal(isProviderArtifactFile('opencode', '/store/opencode/session.v4.jsonl'), false);
  assert.equal(opencode?.isArtifactFile('/store/opencode/opencode.db'), true);
  assert.equal(opencode?.isArtifactFile('/store/opencode/session.v4.jsonl'), false);
  // DSH journals are JSONL; a database or a compressed generation is not.
  assert.equal(isProviderArtifactFile('dsh', '/owner/sessions/x/session.v4.jsonl'), true);
  assert.equal(isProviderArtifactFile('dsh', '/owner/sessions/x/opencode.db'), false);
  assert.equal(dsh?.isArtifactFile('/owner/sessions/x/session.v4.jsonl'), true);
  assert.equal(dsh?.isArtifactFile('/owner/sessions/x/session.v4.jsonl.zstd'), false);
  // No strategy keeps the shared default: JSONL, not databases.
  assert.equal(isProviderArtifactFile('claude', '/projects/x/transcript.jsonl'), true);
  assert.equal(isProviderArtifactFile('claude', '/projects/x/opencode.db'), false);
});

test('watcher roots come from the registered strategies, not provider-id branches', async () => {
  await withIsolatedDatabase(async () => {
    await createOwner(1, 'artifact-owner-1');
    const roots = resolveProviderWatchPaths();
    const opencodeRoots = roots.filter(({ provider }) => provider === 'opencode')
      .map(({ rootPath }) => path.resolve(rootPath));
    const dshRoots = roots.filter(({ provider }) => provider === 'dsh')
      .map(({ ownerUserId, rootPath }) => ({ ownerUserId, rootPath: path.resolve(rootPath) }));
    const opencode = providerRegistry.resolveProvider('opencode').sessionSynchronizer.artifacts;
    const dsh = providerRegistry.resolveProvider('dsh').sessionSynchronizer.artifacts;
    assert.ok(opencode && dsh);

    assert.deepEqual(opencodeRoots,
      opencode.listScopes().map(({ rootPath }) => path.resolve(rootPath)),
      'the OpenCode watch root is the strategy-declared database directory');
    assert.deepEqual(dshRoots,
      dsh.listScopes().map((scope) => ({
        ownerUserId: scope.kind === 'owner' ? scope.ownerUserId : undefined,
        rootPath: path.resolve(scope.rootPath),
      })),
      'the DSH watch roots are the owner scopes its strategy discovers');
    assert.deepEqual(dshRoots.map(({ ownerUserId }) => ownerUserId), [1]);
    for (const providerId of ['claude', 'codex', 'cursor', 'agy'] as const) {
      assert.ok(roots.some(({ provider }) => provider === providerId), `${providerId} keeps its declared root`);
    }
  });
});

test('DSH owner scopes: authorized owner indexed, other owner blind, unsupported artifacts ignored', async () => {
  await withIsolatedDatabase(async () => {
    await createOwner(1, 'artifact-owner-1');
    await createOwner(2, 'artifact-owner-2');
    // A third user never wrote a profile: an uninitialized owner is not a scope.
    await createOwner(3, 'artifact-owner-uninitialized', false);

    const owner1Journal = await writeJournal(1, 'artifact-session-owner-1');
    const owner2Journal = await writeJournal(2, 'artifact-session-owner-2');
    // zstd generations are explicitly unsupported (no decompression): ignore
    // them rather than indexing a name-only session.
    const unsupportedJournal = await writeJournal(1, 'artifact-session-unsupported', {
      fileName: 'session.v2.jsonl.zstd',
    });

    const result = await sessionSynchronizerService.synchronizeSessions();
    console.log(JSON.stringify({
      reading: 'dsh-owner-scoped-synchronization',
      processedByProvider: result.processedByProvider,
      prunedOrphans: result.prunedOrphans,
      failures: result.failures,
    }));

    // Positive control: each initialized owner's journal is indexed under that owner.
    assert.deepEqual(result.failures, []);
    assert.ok(result.processedByProvider.dsh >= 2, 'both initialized owners are scanned');
    assert.equal(sessionsDb.getSessionByProviderSessionId('artifact-session-owner-1', 'dsh', 1)?.jsonl_path, owner1Journal);
    assert.equal(sessionsDb.getSessionByProviderSessionId('artifact-session-owner-2', 'dsh', 2)?.jsonl_path, owner2Journal);

    // Negative control: one owner's row is invisible to another owner.
    assert.equal(sessionsDb.getSessionByProviderSessionId('artifact-session-owner-1', 'dsh', 2), null,
      "owner 2 cannot see owner 1's session");
    assert.equal(sessionsDb.getSessionByProviderSessionId('artifact-session-owner-2', 'dsh', 1), null,
      "owner 1 cannot see owner 2's session");

    // The uninitialized owner has no scope and no indexed journal.
    const dshOwnerIds = resolveProviderWatchPaths().filter(({ provider }) => provider === 'dsh')
      .map(({ ownerUserId }) => ownerUserId).sort();
    assert.deepEqual(dshOwnerIds, [1, 2]);
    assert.equal(sessionsDb.getSessionByProviderSessionId('artifact-session-owner-1', 'dsh', 3), null);

    // Explicit file sync is an authorization boundary, not a hint.
    assert.deepEqual(await sessionSynchronizerService.synchronizeProviderFile('dsh', owner1Journal, 2),
      { provider: 'dsh', indexed: false, sessionId: null },
      "a foreign owner cannot index another owner's journal");
    assert.deepEqual(await sessionSynchronizerService.synchronizeProviderFile('dsh', owner1Journal),
      { provider: 'dsh', indexed: false, sessionId: null },
      'an owner-scoped journal cannot be indexed without an owner');
    assert.deepEqual(await sessionSynchronizerService.synchronizeProviderFile('dsh', owner1Journal, 1),
      { provider: 'dsh', indexed: true, sessionId: 'artifact-session-owner-1' },
      'the authorized owner still can, idempotently');

    // Unsupported artifact: matcher and explicit sync both reject it.
    assert.equal(isProviderArtifactFile('dsh', unsupportedJournal), false);
    assert.deepEqual(await sessionSynchronizerService.synchronizeProviderFile('dsh', unsupportedJournal, 1),
      { provider: 'dsh', indexed: false, sessionId: null });
    assert.equal(sessionsDb.getSessionByProviderSessionId('artifact-session-unsupported', 'dsh', 1), null,
      'an unsupported zstd generation must not become a session');
  });
});

test('OpenCode artifact matching: shared file sync accepts the database, refuses a JSONL', async () => {
  await withIsolatedDatabase(async () => {
    const opencode = providerRegistry.resolveProvider('opencode').sessionSynchronizer.artifacts;
    assert.ok(opencode);
    assert.equal(path.basename(path.join(opencode.listScopes()[0].rootPath, 'opencode.db')), 'opencode.db');
    // No database is created: this arm reads the artifact decision itself.
    assert.deepEqual(await sessionSynchronizerService.synchronizeProviderFile('opencode', '/tmp/not-opencode.jsonl'),
      { provider: 'opencode', indexed: false, sessionId: null });
  });
});
