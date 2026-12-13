/**
 * The agy host driver's composition of the shared lifecycle core.
 *
 * This is the provider-side half of the contract in
 * `provider-host-lifecycle-contract.test.ts`: the generic skeleton is proven
 * there with fake adapters, and here we prove that `AgyHostDriver` actually
 * extends it, keeps its public facade, and no longer carries its own copy of
 * the four duplicated lifecycle helpers.
 *
 * The source-reading arm is deliberate: the duplication this task removed was
 * visible only as three local implementations of the same private helpers
 * (`requireSession`, `pendingLaunchForHost`, `removeTurnLease`), so a future
 * patch that reintroduces one must red this file rather than quietly restore
 * the clone group.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { AcpResidentHostDriverCore } from '@/modules/providers/shared/base/acp-resident-host-driver-core.js';
import { AppError } from '@/shared/utils.js';

process.env.JWT_SECRET ??= 'agy-host-lifecycle-core-test-secret';

// Dynamic import: the agy modules resolve environment at load time, the same
// ordering the sibling agy criteria use.
const { AgyHostDriver } = await import('@/modules/providers/list/agy/host/agy-host-driver.provider.js');

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');

const DRIVER_FILES = [
  'server/modules/providers/list/agy/host/agy-host-driver.provider.ts',
  'server/modules/providers/list/codebuddy/host/codebuddy-host-driver.ts',
  'server/modules/providers/list/dsh/acp/driver.ts',
];

test('agy host driver extends the shared lifecycle core and keeps its facade', () => {
  const driver = new AgyHostDriver();
  assert.ok(driver instanceof AcpResidentHostDriverCore, 'AgyHostDriver must inherit the shared core');
  assert.equal(driver.multiplexedHost, false);
  for (const verb of [
    'startHost', 'bind', 'submit', 'run', 'interrupt', 'reconfigure',
    'unbind', 'closeHost', 'startResidentSession', 'readSession',
  ]) {
    assert.equal(typeof (driver as unknown as Record<string, unknown>)[verb], 'function', `facade keeps ${verb}`);
  }
});

test('the shared guards carry agy\'s own codes and sentences', async () => {
  const driver = new AgyHostDriver();
  assert.throws(
    () => driver.readSession('no-such-session'),
    (error: unknown) => error instanceof AppError
      && error.code === 'AGY_SESSION_NOT_BOUND'
      && /No agy resident session is bound/.test(error.message),
  );
  assert.equal(await driver.interrupt({ hostId: 'no-host' } as never, 'no-such-session'), false);
  await assert.rejects(
    driver.startResidentSession('no-host-manager', { options: {}, context: {} as never }),
    (error: unknown) => error instanceof AppError && error.code === 'AGY_HOST_PORT_MISSING',
  );
});

test('the three host drivers declare the core and no local lifecycle clones', () => {
  for (const relative of DRIVER_FILES) {
    const source = readFileSync(path.join(REPO_ROOT, relative), 'utf8');
    assert.match(source, /acp-resident-host-driver-core/, `${relative} must import the shared core`);
    assert.equal(/\brequireSession\b/.test(source), false, `${relative} must not declare requireSession`);
    assert.equal(source.includes('pendingLaunchForHost'), false, `${relative} must not declare pendingLaunchForHost`);
    assert.equal(source.includes('removeTurnLease'), false, `${relative} must not declare removeTurnLease`);
  }
});
