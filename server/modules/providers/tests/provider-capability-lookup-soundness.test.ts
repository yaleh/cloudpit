/**
 * Criterion: a provider capability read is honest for runtime providers.
 *
 * The static matrix is a `Record<LLMProvider, …>`, so a union id always has a
 * row. A provider outside the union — the runtime-registered debug agent — has
 * none, and the read used to claim a total `ProviderCapabilities` anyway.
 * `switchSessionLifecycleMode` then dereferenced `.lifecycleModes` on that
 * missing row: a debug-provider session answered a TypeError (500) instead of
 * the documented `LIFECYCLE_MODE_NOT_SUPPORTED` (409), and a runtime-declared
 * provider was never consulted at all.
 *
 * The arms below pin the four consequences:
 *
 *   (a) the static read is absent for an id nothing declared, and a union id
 *       still reads its own row;
 *   (b) a debug-provider mode change answers the coded 409 — never a TypeError
 *       — and does not write the row;
 *   (c) a registered union provider still accepts a mode it declares;
 *   (d) a runtime provider that DID declare its modes through the registry is
 *       honoured through the resolver (its static row stays absent).
 *
 * The AC-517 criterion runs this file with the literal bare command
 * `npx tsx --test server/modules/providers/tests/provider-capability-lookup-soundness.test.ts`
 * from the repo root, which passes no `--tsconfig`; tsx would then resolve `@/`
 * against the root tsconfig (`src/*`) and module evaluation would die with
 * `ERR_MODULE_NOT_FOUND`. Registering `server/tsconfig.json` before the `@/`
 * value imports keeps the bare command green. Type-only imports are erased, so
 * they stay static.
 */
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { register } from 'tsx/esm/api';

import type { HostMode, LLMProvider } from '@/shared/types.js';

register({ tsconfig: fileURLToPath(new URL('../../../tsconfig.json', import.meta.url)) });

process.env.JWT_SECRET ??= 'provider-capability-lookup-soundness-test-secret';
delete process.env.VITE_IS_PLATFORM;

const { closeConnection, initializeDatabase, sessionsDb } = await import('@/modules/database/index.js');
const { providerCapabilitiesService } = await import(
  '@/modules/providers/services/provider-capabilities.service.js'
);
const { sessionsService } = await import('@/modules/providers/services/sessions/sessions.service.js');
const { AppError } = await import('@/shared/utils.js');

/** A provider id no union row exists for, seeded exactly as the debug agent stores one. */
const RUNTIME_PROVIDER_ID = 'debug';
/** The id arm (d) declares through the registry; distinct so arm (b) stays undeclared. */
const DECLARED_RUNTIME_ID = 'runtime-capability-probe';

/** One throwaway database, opened the way the server opens its own. */
async function withIsolatedDatabase(run: () => Promise<void>): Promise<void> {
  const previousDatabasePath = process.env.DATABASE_PATH;
  const directory = await mkdtemp(path.join(tmpdir(), 'provider-capability-soundness-'));
  closeConnection();
  process.env.DATABASE_PATH = path.join(directory, 'auth.db');
  await initializeDatabase();
  try {
    await run();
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

function seedSession(sessionId: string, provider: string, directory: string): void {
  const now = new Date().toISOString();
  sessionsDb.createSession(
    sessionId,
    provider,
    path.join(directory, 'workspace', sessionId),
    `Capability ${sessionId}`,
    now,
    now,
    null,
  );
}

/** Runs the switch and returns the thrown value, so the test can judge its shape. */
function switchMode(provider: string, sessionId: string, mode: HostMode): unknown {
  try {
    sessionsService.switchSessionLifecycleMode(provider as LLMProvider, sessionId, mode);
    return null;
  } catch (failure) {
    return failure;
  }
}

test('(a) an id nothing declared reads as absent, and a union id still reads its row', () => {
  // Precondition: this process really has no declaration for the runtime id, so
  // the absent read below is "nothing declared", not "a declaration that says
  // nothing". The registry is module-scope and this arm runs first.
  assert.equal(
    providerCapabilitiesService.getRuntimeProviderCapabilities(RUNTIME_PROVIDER_ID),
    undefined,
    'no construction path declared the runtime id in this process',
  );

  // The honest read: the static table has no row, and the type says so instead
  // of claiming a total `ProviderCapabilities`.
  const runtimeRow = providerCapabilitiesService.getProviderCapabilities(RUNTIME_PROVIDER_ID);
  assert.equal(runtimeRow, undefined, 'a runtime id must read as absent, never as an invented row');
  assert.deepEqual(
    providerCapabilitiesService.resolveLifecycleModes(RUNTIME_PROVIDER_ID),
    [],
    'a provider nothing declared implements no lifecycle mode',
  );
  assert.equal(
    providerCapabilitiesService.resolveDefaultLifecycleMode(RUNTIME_PROVIDER_ID),
    'per-run',
    'a provider nothing declared keeps the row default',
  );

  // Positive control: the union overload still answers its own row, so the
  // absence above is a property of the id, not of every read.
  const claude = providerCapabilitiesService.getProviderCapabilities('claude');
  assert.equal(claude.provider, 'claude', 'a union id must still read its own row');
  assert.deepEqual(
    [...claude.lifecycleModes].sort(),
    ['per-run', 'resident'],
    'the union row carries the modes the positive control switches into',
  );
  console.log(
    `[capability] static: runtime=${String(runtimeRow)} claudeModes=${claude.lifecycleModes.join(',')}`,
  );
});

test('(b) a debug-provider mode change answers the coded 409 and does not write the row', async () => {
  await withIsolatedDatabase(async () => {
    const sessionId = 'capability-runtime-provider';
    seedSession(sessionId, RUNTIME_PROVIDER_ID, process.env.DATABASE_PATH ? path.dirname(process.env.DATABASE_PATH) : tmpdir());

    const failure = switchMode(RUNTIME_PROVIDER_ID, sessionId, 'resident');

    // The shape is the point: before the fix the missing row was dereferenced
    // and the answer was a TypeError, which the route translated to a 500.
    assert.ok(failure instanceof AppError, `must be a coded AppError, got ${String(failure)}`);
    assert.equal(
      failure.code,
      'LIFECYCLE_MODE_NOT_SUPPORTED',
      `must name the missing capability, got ${failure.code}`,
    );
    assert.equal(failure.statusCode, 409, 'an unsupported mode is a 409, not a 500');
    assert.match(failure.message, /does not implement "resident"/, 'the message must be readable');
    assert.equal(
      sessionsDb.getSessionLifecycleMode(sessionId),
      'per-run',
      'a refused write must not have stored anything',
    );
    console.log(
      `[capability] runtime refusal: code=${failure.code} status=${failure.statusCode} stored=${sessionsDb.getSessionLifecycleMode(sessionId)}`,
    );
  });
});

test('(c) a registered union provider still accepts a mode it declares', async () => {
  await withIsolatedDatabase(async () => {
    const sessionId = 'capability-union-provider';
    seedSession(sessionId, 'claude', path.join(tmpdir(), 'capability-union-workspace'));

    const failure = switchMode('claude', sessionId, 'resident');
    assert.equal(failure, null, `a declared mode must be accepted, got ${String(failure)}`);
    assert.equal(
      sessionsDb.getSessionLifecycleMode(sessionId),
      'resident',
      'the positive control must really write the row',
    );
    console.log(`[capability] union switch: stored=${sessionsDb.getSessionLifecycleMode(sessionId)}`);
  });
});

test('(d) a runtime provider that declared its modes is honoured through the resolver', async () => {
  await withIsolatedDatabase(async () => {
    providerCapabilitiesService.declareRuntimeProviderCapabilities({
      provider: DECLARED_RUNTIME_ID,
      lifecycleModes: ['per-run', 'resident'],
      multiplexedHost: false,
    });

    // The static table is still silent for this id; the declaration is the only
    // source of its lifecycle facts, and the resolver reads it.
    assert.equal(
      providerCapabilitiesService.getProviderCapabilities(DECLARED_RUNTIME_ID),
      undefined,
      'a runtime declaration must not appear in the union table',
    );
    assert.deepEqual(
      providerCapabilitiesService.resolveLifecycleModes(DECLARED_RUNTIME_ID),
      ['per-run', 'resident'],
      'the resolver must read the runtime declaration',
    );

    const sessionId = 'capability-declared-runtime';
    seedSession(sessionId, DECLARED_RUNTIME_ID, path.join(tmpdir(), 'capability-declared-workspace'));
    const failure = switchMode(DECLARED_RUNTIME_ID, sessionId, 'resident');

    assert.equal(failure, null, `a runtime-declared mode must be honoured, got ${String(failure)}`);
    assert.equal(
      sessionsDb.getSessionLifecycleMode(sessionId),
      'resident',
      'the honoured switch must write the row',
    );
    console.log(
      `[capability] runtime declaration: modes=${providerCapabilitiesService.resolveLifecycleModes(DECLARED_RUNTIME_ID).join(',')} stored=${sessionsDb.getSessionLifecycleMode(sessionId)}`,
    );
  });
});
