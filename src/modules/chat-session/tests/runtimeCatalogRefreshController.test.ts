/**
 * Criterion for the runtime-catalog re-read guards (方案 5/6). The rules are
 * asserted without React: descriptor eligibility, one in-flight read per
 * provider, one read per burst, one catalog-ready read per session, and the
 * provider-switch command's "only a CHANGE" rule.
 *
 * Run: npx vitest run src/modules/chat-session/tests/runtimeCatalogRefreshController.test.ts
 */
import assert from 'node:assert/strict';

import { beforeEach, test } from 'vitest';

import {
  createRuntimeCatalogRefreshController,
  RUNTIME_CATALOG_REFRESH_THROTTLE_MS,
  type RuntimeCatalogRefreshReason,
} from '@/modules/chat-session/utils/session/freshness/runtimeCatalogRefreshController';
import type { Clock, LLMProvider } from '@/shared/types';

type Call = { provider: LLMProvider; reason: RuntimeCatalogRefreshReason };

let now = 0;
let calls: Call[] = [];
let pending: Array<() => void> = [];

const fakeClock: Clock = {
  setTimeout: () => 0,
  clearTimeout: () => undefined,
  setInterval: () => 0,
  clearInterval: () => undefined,
  now: () => now,
};

/** Lets the controller's deferred read start and its `.finally` clear the guard. */
const flush = async (): Promise<void> => {
  for (let index = 0; index < 5; index += 1) {
    await Promise.resolve();
  }
};

/** Holds the read in flight so a burst can be asserted before it settles. */
const holdRefresh = (provider: LLMProvider, reason: RuntimeCatalogRefreshReason): Promise<void> => {
  calls.push({ provider, reason });
  return new Promise<void>((resolve) => pending.push(resolve));
};

const settle = (): void => {
  const resolvers = pending;
  pending = [];
  resolvers.forEach((resolve) => resolve());
};

const reasonCalls = (reason: RuntimeCatalogRefreshReason): Call[] =>
  calls.filter((call) => call.reason === reason);

/** Returns a controller whose reads complete on a microtask, for the simple arms. */
const settledController = () => createRuntimeCatalogRefreshController({
  clock: fakeClock,
  refresh: (provider, reason) => {
    calls.push({ provider, reason });
    return Promise.resolve();
  },
});

beforeEach(() => {
  now = 0;
  calls = [];
  pending = [];
});

test('8 focus events in one burst issue exactly one request', async () => {
  const controller = createRuntimeCatalogRefreshController({ clock: fakeClock, refresh: holdRefresh });
  for (let index = 0; index < 8; index += 1) {
    controller.request('codebuddy', 'focus');
  }
  await flush();
  assert.equal(reasonCalls('focus').length, 1, 'the in-flight guard collapses the burst to one read');
  settle();
  await flush();

  // After the read settles but still inside the throttle window, another burst
  // is refused too; advancing the clock past the window allows one more.
  for (let index = 0; index < 8; index += 1) {
    controller.request('codebuddy', 'focus');
  }
  await flush();
  assert.equal(reasonCalls('focus').length, 1, 'the throttle holds after the read settles');
  now += RUNTIME_CATALOG_REFRESH_THROTTLE_MS;
  assert.equal(controller.request('codebuddy', 'focus'), true);
  await flush();
  assert.equal(reasonCalls('focus').length, 2, 'a later window may read again');
});

test('eligibility, provider-switch, picker-open and catalog-ready guards', async () => {
  const controller = settledController();
  assert.equal(controller.request('claude', 'provider-switch'), false, 'claude has no runtime catalog');
  assert.equal(controller.request('agy', 'catalog-ready', 'session-1'), false,
    'agy does not refresh on session ready');
  controller.observeProvider('codebuddy');
  assert.equal(controller.providerChanged('codebuddy'), false, 'observation arms the switch without a read');
  assert.equal(controller.providerChanged('codebuddy'), false, 'no change, no read');
  assert.equal(controller.providerChanged('agy'), true, 'a switch into another runtime provider reads');
  await flush();
  assert.equal(reasonCalls('provider-switch').length, 1);
  await flush();

  // All other event reasons share the same per-provider throttle.
  assert.equal(controller.request('codebuddy', 'picker-open'), true);
  assert.equal(controller.request('codebuddy', 'focus'), false);
  assert.equal(controller.request('codebuddy', 'provider-switch'), false);
  await flush();
  assert.equal(reasonCalls('picker-open').length, 1);
  now += RUNTIME_CATALOG_REFRESH_THROTTLE_MS;

  assert.equal(controller.request('codebuddy', 'catalog-ready', 'session-1'), true);
  assert.equal(controller.request('codebuddy', 'catalog-ready', 'session-1'), false,
    'one catalog-ready read per established session');
  await flush();
  assert.equal(reasonCalls('catalog-ready').length, 1);
  controller.resetSession();
  assert.equal(controller.request('codebuddy', 'catalog-ready', 'session-1'), true,
    'a re-established session reads again after reset');
  await flush();

  // A manual click is always responsive (bypasses the throttle, not the guard).
  assert.equal(controller.request('codebuddy', 'user-refresh'), true);
  await flush();
  assert.equal(reasonCalls('user-refresh').length, 1);

  controller.dispose();
  assert.equal(controller.request('agy', 'focus'), false, 'a disposed controller refuses reads');
});
