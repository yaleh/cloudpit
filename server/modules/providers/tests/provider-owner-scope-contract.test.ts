import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { register } from 'tsx/esm/api';

import type { ProviderOwnerArtifactScope, ProviderSessionArtifactScope } from '@/shared/interfaces.js';

/**
 * Owner and process scopes are different things at the type level, and the
 * authorization boundary is explicit at the provider boundary and fail-closed
 * for a provider nobody declared.
 *
 * The two spellings this criterion removes: `ownerUserId?: number` on one
 * scope type (an absent owner read as "process" AND as "refused"), and a
 * provider-name branch (`provider === 'dsh'`) choosing the owner SQL in the
 * persistence layer. The union makes the first unwritable; the declaration
 * table makes the second a data row.
 */

// AC-518's criterion is the literal bare command
// `npx tsx --test server/modules/providers/tests/provider-owner-scope-contract.test.ts`
// from the repo root, which passes no `--tsconfig`, so tsx resolves `@/`
// against the root tsconfig (`@/*` -> `src/*`). Registering the server config
// before any `@/` value import makes the file self-contained under both the
// bare criterion and the suite's `--tsconfig` form.
register({ tsconfig: fileURLToPath(new URL('../../../tsconfig.json', import.meta.url)) });

// Each provider synchronizer resolves `os.homedir()` when the registry module
// is first imported, so HOME must point at the fixture home BEFORE that import.
const fixtureHome = await mkdtemp(path.join(os.tmpdir(), 'provider-owner-scope-home-'));
const previousHome = process.env.HOME;
const previousUserProfile = process.env.USERPROFILE;
process.env.HOME = fixtureHome;
process.env.USERPROFILE = fixtureHome;

const { closeConnection, initializeDatabase, sessionsDb, userDb } = await import('@/modules/database/index.js');
const { providerRegistry } = await import('@/modules/providers/provider.registry.js');
const { sessionSynchronizerService } = await import(
  '@/modules/providers/services/sessions/session-synchronizer.service.js'
);
const { isOwnerScopedProvider, readProviderOwnerScope } = await import('@/shared/types/provider-owner-scope.js');

process.on('exit', () => {
  if (previousHome === undefined) delete process.env.HOME;
  else process.env.HOME = previousHome;
  if (previousUserProfile === undefined) delete process.env.USERPROFILE;
  else process.env.USERPROFILE = previousUserProfile;
});

async function withIsolatedDatabase(runTest: () => Promise<void>): Promise<void> {
  const previousDatabasePath = process.env.DATABASE_PATH;
  const tempDirectory = await mkdtemp(path.join(os.tmpdir(), 'provider-owner-scope-db-'));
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

function ownerProfilePath(ownerUserId: number): string {
  return path.join(fixtureHome, '.config', 'cloudpit', 'dsh', 'users', String(ownerUserId), 'profile.json');
}

function ownerSessionsRoot(ownerUserId: number): string {
  return path.join(fixtureHome, '.local', 'share', 'cloudpit', 'dsh', 'users', String(ownerUserId), 'sessions');
}

async function createOwner(ownerUserId: number, username: string): Promise<void> {
  const owner = userDb.createUser(username, 'test-hash');
  assert.equal(Number(owner.id), ownerUserId, `the fixture owner must be user ${ownerUserId}`);
  await mkdir(path.dirname(ownerProfilePath(ownerUserId)), { recursive: true });
  await writeFile(ownerProfilePath(ownerUserId), '{}\n', 'utf8');
}

async function writeJournal(ownerUserId: number, sessionId: string): Promise<string> {
  const cwd = '/tmp/provider-owner-scope-workspace';
  const directory = path.join(ownerSessionsRoot(ownerUserId), `--${cwd.replaceAll('/', '-')}--`, sessionId);
  await mkdir(directory, { recursive: true });
  const journalPath = path.join(directory, 'session.v4.jsonl');
  const createdAt = Date.UTC(2026, 11, 12, 4, 19, 48);
  const rows = [
    { type: 'session', version: 4, id: sessionId, createdAt, cwd, isSeeded: false, delegationDepth: 0 },
    { type: 'turn/start', seq: 0, time: createdAt + 100, data: { turn: 0 } },
  ];
  await writeFile(journalPath, `${rows.map((row) => JSON.stringify(row)).join('\n')}\n`, 'utf8');
  return journalPath;
}

test('a process scope is unrepresentable where an owner scope is required', async () => {
  const ownerOnly = (scope: ProviderOwnerArtifactScope): string => scope.rootPath;
  const processScope: ProviderSessionArtifactScope = { kind: 'process', rootPath: '/tmp/process' };
  // Compile-time arm: the union's process member is not assignable to the owner
  // member, so "index this as an owner" cannot be handed a process scope.
  // @ts-expect-error a process scope cannot be passed where an owner scope is required
  assert.equal(ownerOnly(processScope), '/tmp/process');

  await withIsolatedDatabase(async () => {
    await createOwner(1, 'owner-scope-1');
    const journal = await writeJournal(1, 'owner-scope-runtime-1');
    const dsh = providerRegistry.resolveProvider('dsh').sessionSynchronizer.artifacts;
    assert.ok(dsh, 'DSH states an owner-scoped artifact strategy');

    // Runtime arm: the strategy refuses a process scope and an invalid owner
    // rather than falling back to a process-global scan.
    assert.equal(await dsh.synchronizeArtifactFile({ kind: 'process', rootPath: path.dirname(journal) }, journal), null);
    assert.equal(await dsh.synchronizeArtifactFile({ kind: 'owner', rootPath: path.dirname(journal), ownerUserId: 0 }, journal), null);
    // @ts-expect-error the strategy takes a scope, not a bare owner id
    assert.equal(await dsh.synchronizeArtifactFile(1, journal), null);
    // The authorized owner still indexes it.
    assert.equal(
      await dsh.synchronizeArtifactFile({ kind: 'owner', rootPath: path.dirname(journal), ownerUserId: 1 }, journal),
      'owner-scope-runtime-1',
    );
  });
});

test('an unknown provider does not silently read as process scope', () => {
  assert.equal(readProviderOwnerScope('not-a-registered-provider'), 'required');
  assert.equal(isOwnerScopedProvider('not-a-registered-provider'), true);
  assert.equal(isOwnerScopedProvider('dsh'), true);
  // `debug` is mounted by the registry under its own id (outside the
  // `LLMProvider` union) whenever `DEBUG_AGENT` is set; its creation path
  // carries no application user, so it must declare process scope explicitly —
  // an undeclared id would fail closed and refuse every debug session.
  for (const providerId of ['claude', 'codex', 'cursor', 'opencode', 'agy', 'codebuddy', 'debug'] as const) {
    assert.equal(readProviderOwnerScope(providerId), 'none', `${providerId} declares process scope`);
  }

  // Every mounted strategy agrees with the one declaration the shared services
  // read; a strategy cannot quietly claim the other scope.
  for (const provider of providerRegistry.listProviders()) {
    const artifacts = provider.sessionSynchronizer.artifacts;
    if (!artifacts) continue;
    assert.equal(
      artifacts.ownerScope,
      readProviderOwnerScope(provider.id),
      `${provider.id}'s strategy owner scope agrees with the declaration`,
    );
  }
});

test('the DB layer decides the owner filter from a boolean, and the SQL stays explicit', () => {
  const sessionsDirectory = fileURLToPath(new URL('../../database/repositories/sessions/', import.meta.url));
  for (const file of ['session-binding.db.ts', 'sessions.db.ts']) {
    const text = readFileSync(path.join(sessionsDirectory, file), 'utf8');
    assert.equal(
      text.includes("provider === 'dsh'"),
      false,
      `${file} must not branch on the provider name to decide whether an owner filter applies`,
    );
    assert.match(text, /owner_user_id IS NULL/, `${file} keeps the owner-filter SQL text explicit`);
  }
});

test('DSH owner isolation negative control: one owner never sees another owner\'s session', async () => {
  await withIsolatedDatabase(async () => {
    await createOwner(1, 'owner-isolation-1');
    await createOwner(2, 'owner-isolation-2');
    const owner1Journal = await writeJournal(1, 'owner-isolation-session-1');
    const owner2Journal = await writeJournal(2, 'owner-isolation-session-2');

    const result = await sessionSynchronizerService.synchronizeSessions();
    assert.deepEqual(result.failures, []);
    assert.equal(sessionsDb.getSessionByProviderSessionId('owner-isolation-session-1', 'dsh', 1)?.jsonl_path, owner1Journal);
    assert.equal(sessionsDb.getSessionByProviderSessionId('owner-isolation-session-2', 'dsh', 2)?.jsonl_path, owner2Journal);

    // Negative control: neither owner's row is visible through the other's id.
    assert.equal(sessionsDb.getSessionByProviderSessionId('owner-isolation-session-1', 'dsh', 2), null);
    assert.equal(sessionsDb.getSessionByProviderSessionId('owner-isolation-session-2', 'dsh', 1), null);

    // Explicit file sync is an authorization boundary, not a hint.
    assert.deepEqual(await sessionSynchronizerService.synchronizeProviderFile('dsh', owner1Journal, 2), {
      provider: 'dsh', indexed: false, sessionId: null,
    });
    assert.deepEqual(await sessionSynchronizerService.synchronizeProviderFile('dsh', owner1Journal), {
      provider: 'dsh', indexed: false, sessionId: null,
    });
    assert.deepEqual(await sessionSynchronizerService.synchronizeProviderFile('dsh', owner1Journal, 1), {
      provider: 'dsh', indexed: true, sessionId: 'owner-isolation-session-1',
    });
  });
});
