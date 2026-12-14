/**
 * Retired native ACP `session/fork` — the product branch path sends ZERO fork frames (AC-508).
 *
 * WHAT THIS PINS. The product branch path is `sessionsService.forkSessionById` → the provider's
 * `IProviderFork` facet → `AgyForkProvider` → AC-505's private-store copy. That chain may allocate
 * the target provider id with `session/new` and close it again, but it must never send
 * `session/fork`: agy's native fork is a split store (the child transcript keeps only the suffix
 * while the retained prefix, and any subagent/checkpoint records, stay in the parent/child private
 * SQLite), so loading the branch cannot rebuild the context.
 *
 * The retired verb survives only as an experiment-only record: `agy-edit-fork.service.ts` keeps it
 * measured and nothing in the product imports that file. `AgyAcpClient.forkSession` is marked
 * `@experiment-only` for the same reason. The legacy `session_edit_fork_sources` READ path is NOT
 * red here — it is retained on purpose and only asserted to still exist.
 *
 * FALSIFICATION. Re-importing `agy-edit-fork.service.ts` from any product module reds the static
 * arm; routing the product fork through `AgyAcpClient.forkSession` records one `session/fork` frame
 * and reds the runtime arm.
 *
 * Run directly:
 *   npx tsx --tsconfig server/tsconfig.json --test \
 *     server/modules/providers/tests/agy-fork-retired-acp-session-fork.test.ts
 */
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { closeConnection, getConnection, initializeDatabase, sessionsDb } from '@/modules/database/index.js';
import type { AgyAcpConnection } from '@/modules/providers/list/agy/acp/agy-acp-connection.js';
import type { AgyForkProvider } from '@/modules/providers/list/agy/sessions/agy-fork.provider.js';
import {
  createAgyPrivateStoreForkService,
  type AgyPrivateStoreForkRequest,
  type AgyPrivateStoreForkResult,
} from '@/modules/providers/list/agy/sessions/agy-private-store-fork.js';
import { sessionsService } from '@/modules/providers/services/sessions/sessions.service.js';
import { createHistoryEditFixture } from '@/modules/providers/tests/agy-session-history-edit.fixtures.js';
import type { IProviderFork } from '@/shared/interfaces.js';
import { installProviderRegistryPort, readProviderRegistryPort } from '@/shared/ports/provider-registry.port.js';

const REPO_ROOT = path.resolve(process.cwd());
const EDIT_FORK_SERVICE = 'server/modules/providers/list/agy/host/agy-edit-fork.service.ts';
const ACP_CLIENT = 'server/modules/providers/list/agy/acp/agy-acp-client.ts';

/** Every TypeScript file under a product root; tests are collected but filtered by the caller. */
function walkTs(root: string): string[] {
  const target = path.join(REPO_ROOT, root);
  if (!existsSync(target)) return [];
  return readdirSync(target, { withFileTypes: true }).flatMap((entry) => {
    const child = path.join(target, entry.name);
    if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : walkTs(path.relative(REPO_ROOT, child));
    return /\.(ts|tsx)$/.test(entry.name) ? [child] : [];
  });
}

/** Imports of a module by the literal specifier's tail, excluding the module itself and tests. */
function importersOf(specifier: RegExp): string[] {
  return [...walkTs('server'), ...walkTs('src')]
    .filter((file) => !file.endsWith(EDIT_FORK_SERVICE) && !file.includes(`${path.sep}tests${path.sep}`))
    .filter((file) => specifier.test(readFileSync(file, 'utf8')))
    .map((file) => path.relative(REPO_ROOT, file));
}

test('(AC-508 i/iii) no product module imports the retired fork service, and both experiment-only marks hold', () => {
  assert.deepEqual(
    importersOf(/(?:from\s*|import\()\s*['"][^'"]*agy-edit-fork\.service/),
    [],
    'no product module may import the experiment-only native fork service',
  );

  const serviceSource = readFileSync(path.join(REPO_ROOT, EDIT_FORK_SERVICE), 'utf8');
  assert.ok(serviceSource.includes('@experiment-only'), 'the retired fork service must stay marked experiment-only');
  assert.ok(serviceSource.includes('EXPERIMENT-ONLY (AC-507)'), 'the service must keep its retirement note');

  const clientSource = readFileSync(path.join(REPO_ROOT, ACP_CLIENT), 'utf8');
  const forkDoc = /\/\*\*[\s\S]*?async forkSession\(/.exec(clientSource)?.[0] ?? '';
  assert.ok(forkDoc.includes('@experiment-only'), 'AgyAcpClient.forkSession must stay marked experiment-only');

  // `session/fork` is a protocol literal only the experiment-only method may build: every product
  // file naming it is either the ACP client itself or an experiment-only record.
  const forkLiteralFiles = [...walkTs('server'), ...walkTs('src')]
    .filter((file) => !file.includes(`${path.sep}tests${path.sep}`))
    .filter((file) => readFileSync(file, 'utf8').includes("'session/fork'"))
    .map((file) => path.relative(REPO_ROOT, file));
  for (const file of forkLiteralFiles) {
    const source = readFileSync(path.join(REPO_ROOT, file), 'utf8');
    assert.ok(
      file === ACP_CLIENT || source.includes('@experiment-only'),
      `${file} may only name 'session/fork' from an experiment-only module`,
    );
    assert.equal(
      /(?:^|\n)\s*(?:await\s+)?(?!\*)[^\n]*\.forkSession\(/.test(source) && !source.includes('@experiment-only'),
      false,
      `${file} calls forkSession from a product path`,
    );
  }

  // The legacy read path is deliberately retained (AC-508 iv): removing it is not this criterion.
  assert.ok(
    existsSync(path.join(REPO_ROOT, 'server/modules/database/repositories/sessions/session-edit-fork-sources.db.ts')),
    'the legacy session_edit_fork_sources read path must be retained',
  );
});

/** A fake ACP connection that records every request method the allocator sends. */
function recordingConnection(targetId: string, methods: string[]): AgyAcpConnection {
  return {
    initialize: async () => ({ agentCapabilities: {} }),
    request: async (method: string) => {
      methods.push(method);
      return method === 'session/new' ? { sessionId: targetId } : {};
    },
    close: async () => undefined,
  } as unknown as AgyAcpConnection;
}

test('(AC-508 ii/v) the product fork path allocates with session/new and sends zero session/fork frames', async (t) => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'agy-retired-session-fork-'));
  const previousDatabasePath = process.env.DATABASE_PATH;
  t.after(async () => {
    closeConnection();
    if (previousDatabasePath === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = previousDatabasePath;
    await rm(home, { recursive: true, force: true });
  });

  const fixture = createHistoryEditFixture({ home, anchorStepIndex: 0, subagent: true });
  closeConnection();
  process.env.DATABASE_PATH = path.join(home, 'auth.db');
  await initializeDatabase();

  // The source app session the branch starts from: an agy row bound to the fixture transcript.
  sessionsDb.createAppSession('agy-fork-source', 'agy', home, 'Retired fork source');
  sessionsDb.assignProviderSessionId('agy-fork-source', fixture.conversationId);
  getConnection()
    .prepare('UPDATE sessions SET jsonl_path = ? WHERE session_id = ?')
    .run(fixture.paths.full, 'agy-fork-source');

  // The runtime arm measures the REAL product chain, with only the ACP transport faked so the
  // protocol frames are readable: AgyForkProvider → AC-505 private-store copy → target allocator.
  const methods: string[] = [];
  // The private-store copy is AC-505's real implementation; only the ACP transport is faked so the
  // allocator's protocol frames are readable.
  const privateStoreFork = createAgyPrivateStoreForkService({
    roots: fixture.roots,
    version: () => '1.5.30',
    createConnection: () => recordingConnection('agy-fork-target', methods),
    resolveProfileLaunch: () => ({ serviceProfileId: 'google', authMethod: 'oauth-personal', gateway: false, environment: {} }),
  });
  const forkToNewConversation = (request: AgyPrivateStoreForkRequest): Promise<AgyPrivateStoreForkResult> =>
    privateStoreFork.forkToNewConversation(request);
  const { AgyForkProvider: RealAgyForkProvider } = await import(
    '@/modules/providers/list/agy/sessions/agy-fork.provider.js'
  ) as { AgyForkProvider: new (deps: { forkToNewConversation: typeof forkToNewConversation }) => AgyForkProvider };
  const { providerRegistry } = await import('@/modules/providers/provider.registry.js');
  installProviderRegistryPort(providerRegistry);

  // The product chain reads its fork facet through the shared registry port, so that is the seam
  // the real provider instance is substituted at — not a parallel hand-built object. This test
  // boots the sessions service without the composition root, so it installs the port from the real
  // registry module itself (that module body is the installation).
  const agy = readProviderRegistryPort().resolveProvider('agy') as { fork?: IProviderFork };
  const realFork = agy.fork;
  Object.defineProperty(agy, 'fork', {
    value: new RealAgyForkProvider({ forkToNewConversation }),
    configurable: true,
    writable: true,
  });

  let result: { sessionId: string };
  try {
    result = await sessionsService.forkSessionById('agy-fork-source', { upToAnchorId: 'agy-assistant-0' });
  } finally {
    Object.defineProperty(agy, 'fork', { value: realFork, configurable: true, writable: true });
  }

  assert.equal(methods.filter((method) => method === 'session/fork').length, 0, 'the product branch must send no session/fork frame');
  assert.ok(methods.includes('session/new'), 'the target provider id is allocated with session/new');
  // `authenticate` is the standard ACP handshake before `session/new`; the fork verb is the one
  // that must be absent, and it is asserted separately above.
  assert.deepEqual(
    [...new Set(methods)].sort(),
    ['authenticate', 'session/close', 'session/new'],
    'session/new is the only session-creating verb used; no session/fork',
  );

  const forked = sessionsDb.getSessionById(result.sessionId);
  assert.equal(forked?.provider_session_id, 'agy-fork-target');
  assert.equal(
    forked?.jsonl_path,
    path.join(
      fixture.roots.cliRoot,
      'brain',
      'agy-fork-target',
      '.system_generated',
      'logs',
      'transcript_full.jsonl',
    ),
  );
  assert.equal(forked?.forked_from_session_id, 'agy-fork-source');
  assert.ok(existsSync(forked?.jsonl_path ?? ''), 'the branch transcript must be materialized on disk');
});
