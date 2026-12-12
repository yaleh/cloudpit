/**
 * Criterion for the unified session-address contract (gap-unified-session-address-surface).
 *
 * Three providers used to answer with three different addressing stories: Claude
 * published a process-registry `peerName`, agy a disk-verified conversation id,
 * and Codex had no published address at all because a resumable thread is not a
 * delivery channel. This file holds the ONE shape they now share and the
 * fail-closed arms that shape depends on:
 *
 * - every available address is `{ value, available, reason, kind, lifetime }`,
 *   and the same object is what the host listing publishes;
 * - no live host, a forged/expired provider id, or a thread no listener owns
 *   all answer `available: false, value: null` with a stable reason;
 * - a provider that mounts no facet answers the same unavailable object rather
 *   than inventing a string.
 *
 * The strategies are the shipped factories from each provider module (not
 * reimplementations), driven here with the facts the host listing would hand
 * them: a temporary brain tree for agy, a deliverability reader for Codex, and
 * the binding context for Claude.
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import test from 'node:test';

import express from 'express';

import {
  createAgySessionAddressStrategy,
} from '@/modules/providers/list/agy/agy.provider.js';
import {
  createClaudeSessionAddressStrategy,
} from '@/modules/providers/list/claude/claude.provider.js';
import {
  createCodexSessionAddressStrategy,
} from '@/modules/providers/list/codex/codex.provider.js';
import {
  createProviderSessionAddressResolver,
  createSessionHostsRouter,
} from '@/modules/session-hosts/index.js';
import type { SessionHostManager, SessionHostStateReading } from '@/modules/session-hosts/index.js';
import type {
  LLMProvider,
  ProcessHost,
  SessionAddress,
  SessionAddressContext,
  SessionBinding,
} from '@/shared/types.js';

const APP_SESSION_ID = 'app-session-unified-address';
const PEER_NAME = 'resident@claude-host';
const THREAD_ID = 'thread-9bf49b76';
const CONVERSATION_ID = 'abc';

const ADDRESS_KEYS = ['available', 'kind', 'lifetime', 'reason', 'value'];

const DELIVERABLE_THREADS = new Set([THREAD_ID]);

/**
 * One available sample per provider, so the "same shape" legs iterate data
 * instead of branching on a provider id (the shared code must not either).
 */
const SAMPLES: Record<'claude' | 'codex' | 'agy', {
  providerSessionId: string | null;
  peerName: string | null;
  expected: SessionAddress;
}> = {
  claude: {
    providerSessionId: null,
    peerName: PEER_NAME,
    expected: {
      value: PEER_NAME,
      available: true,
      reason: null,
      kind: 'process-peer-name',
      lifetime: 'process',
    },
  },
  codex: {
    providerSessionId: THREAD_ID,
    peerName: null,
    expected: {
      value: THREAD_ID,
      available: true,
      reason: null,
      kind: 'queue-thread',
      lifetime: 'thread',
    },
  },
  agy: {
    providerSessionId: CONVERSATION_ID,
    peerName: null,
    // agy needs a real brain directory, so its available arm lives in its own
    // case; this sample is the unavailable reading of the same shape.
    expected: {
      value: null,
      available: false,
      reason: 'conversation-not-found',
      kind: 'conversation-id',
      lifetime: 'conversation',
    },
  },
};

function context(
  providerSessionId: string | null,
  peerName: string | null,
  hostLive = true,
): SessionAddressContext {
  return { appSessionId: APP_SESSION_ID, providerSessionId, peerName, hostLive };
}

/** The shipped strategies, each with its own injected reading. */
function makeResolver(brainRoot = path.join(os.tmpdir(), 'no-such-brain')) {
  return createProviderSessionAddressResolver({
    claude: createClaudeSessionAddressStrategy(),
    codex: createCodexSessionAddressStrategy({
      isThreadDeliverable: (threadId) => DELIVERABLE_THREADS.has(threadId),
    }),
    agy: createAgySessionAddressStrategy(() => brainRoot),
  });
}

/** One session row, which is where the provider id survives a host that has not announced one. */
function makeReading(provider: LLMProvider, providerSessionId: string | null): SessionHostStateReading {
  return { appSessionId: APP_SESSION_ID, provider, mode: 'resident', providerSessionId };
}

/** One binding of the shape the manager keeps. */
function makeBinding(providerSessionId: string | null, peerName: string | null): SessionBinding {
  return {
    appSessionId: APP_SESSION_ID,
    providerSessionId,
    state: 'idle',
    leases: [],
    lastActivityAt: 0,
    peerName,
    detachReason: null,
  };
}

/** A live host serving exactly the one binding above. */
function makeHost(provider: LLMProvider, binding: SessionBinding, state: 'idle' | 'closed' = 'idle'): ProcessHost {
  return {
    hostId: 'host-unified-address',
    provider,
    mode: 'resident',
    state,
    pid: 4242,
    startedAt: 0,
    closeReason: null,
    closeDetail: null,
    bindings: new Map([[APP_SESSION_ID, binding]]),
  } as unknown as ProcessHost;
}

/** The one read the listing makes of a manager. */
function makeManager(host: ProcessHost): SessionHostManager {
  return { snapshot: () => [host] } as unknown as SessionHostManager;
}

type BindingWire = {
  appSessionId: string;
  providerSessionId: string | null;
  peerName: string | null;
  address: SessionAddress;
  sendAddress: string | null;
};

type ListingWire = {
  data: { hosts: Array<{ bindings: BindingWire[] }> };
};

/** Mounts the real router and reads the listing back over HTTP. */
async function readListing(
  host: ProcessHost,
  reading: SessionHostStateReading,
  resolveSessionAddress: ReturnType<typeof makeResolver> | null = makeResolver(),
): Promise<BindingWire> {
  const app = express();
  app.use('/', createSessionHostsRouter({
    sessionHostManager: makeManager(host),
    listSessions: () => [reading],
    ...(resolveSessionAddress ? { resolveSessionAddress } : {}),
  }));

  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const { port } = server.address() as AddressInfo;
    const response = await fetch(`http://127.0.0.1:${port}/`);
    assert.equal(response.status, 200, 'the listing must answer 200');
    const body = (await response.json()) as ListingWire;
    const binding = body.data.hosts[0]?.bindings[0];
    assert.ok(binding, 'the listing must carry the host and its binding');
    return binding;
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

test('Claude, Codex and agy answer the SAME address shape', () => {
  const resolve = makeResolver();

  for (const [provider, sample] of Object.entries(SAMPLES) as Array<[
    'claude' | 'codex' | 'agy',
    (typeof SAMPLES)['claude'],
  ]>) {
    const address = resolve(provider, context(sample.providerSessionId, sample.peerName));
    assert.deepEqual(Object.keys(address).sort(), ADDRESS_KEYS, `${provider} must publish the one shape`);
    assert.deepEqual(address, sample.expected, `${provider} sample`);
  }
});

test('agy publishes the conversation id only while brain/<id>/ exists', () => {
  const home = mkdtempSync(path.join(os.tmpdir(), 'agy-unified-address-'));
  const brainRoot = path.join(home, 'brain');
  mkdirSync(path.join(brainRoot, CONVERSATION_ID), { recursive: true });

  try {
    const resolve = makeResolver(brainRoot);
    const available = resolve('agy', context(CONVERSATION_ID, null));
    assert.deepEqual(available, {
      value: CONVERSATION_ID,
      available: true,
      reason: null,
      kind: 'conversation-id',
      lifetime: 'conversation',
    });

    const forged = resolve('agy', context('forged-conversation', null));
    assert.deepEqual(forged, {
      value: null,
      available: false,
      reason: 'conversation-not-found',
      kind: 'conversation-id',
      lifetime: 'conversation',
    });
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('Codex publishes a thread only when a live driver says it is deliverable', () => {
  const resolve = makeResolver();
  assert.equal(resolve('codex', context(THREAD_ID, null)).available, true);

  const unknown = resolve('codex', context('thread-not-hosted', null));
  assert.deepEqual(unknown, {
    value: null,
    available: false,
    reason: 'thread-not-deliverable',
    kind: 'queue-thread',
    lifetime: 'thread',
  });

  // A thread the driver does not own is refused even when the id looks valid.
  const foreign = resolve('codex', context('thread-other-daemon', null));
  assert.equal(foreign.available, false);
  assert.equal(foreign.value, null);
});

test('no live host and a missing provider id are unavailable for every provider', () => {
  const resolve = makeResolver();

  for (const [provider, sample] of Object.entries(SAMPLES) as Array<[
    'claude' | 'codex' | 'agy',
    (typeof SAMPLES)['claude'],
  ]>) {
    const deadHost = resolve(provider, context(sample.providerSessionId, sample.peerName, false));
    assert.deepEqual(deadHost, {
      value: null,
      available: false,
      reason: 'host-not-running',
      kind: sample.expected.kind,
      lifetime: sample.expected.lifetime,
    }, `${provider}: a dead host must not publish an address`);
  }

  assert.equal(resolve('claude', context(null, null)).reason, 'process-peer-name-missing');
  assert.equal(resolve('codex', context(null, null)).reason, 'no-provider-session');
  assert.equal(resolve('agy', context(null, null)).reason, 'no-provider-session');
});

test('a provider with no address facet answers the same unavailable object', () => {
  const resolve = makeResolver();
  assert.deepEqual(resolve('codebuddy' as LLMProvider, context('whatever', null, true)), {
    value: null,
    available: false,
    reason: 'provider-has-no-address',
    kind: 'none',
    lifetime: 'none',
  });
});

test('the listing publishes the unified object and a one-release string fallback', async () => {
  const home = mkdtempSync(path.join(os.tmpdir(), 'agy-unified-listing-'));
  const brainRoot = path.join(home, 'brain');
  mkdirSync(path.join(brainRoot, CONVERSATION_ID), { recursive: true });

  try {
    const binding = await readListing(
      makeHost('agy', makeBinding(null, PEER_NAME)),
      makeReading('agy', CONVERSATION_ID),
      makeResolver(brainRoot),
    );

    assert.deepEqual(Object.keys(binding.address).sort(), ADDRESS_KEYS);
    assert.equal(binding.address.value, CONVERSATION_ID);
    assert.equal(binding.address.available, true);
    assert.equal(binding.sendAddress, CONVERSATION_ID, 'the compatibility string is address.value');
    assert.equal(binding.peerName, PEER_NAME, 'peerName is untouched by the unified field');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('a closed host publishes no available address', async () => {
  const binding = await readListing(
    makeHost('claude', makeBinding(null, PEER_NAME), 'closed'),
    makeReading('claude', PEER_NAME),
  );

  assert.equal(binding.address.available, false);
  assert.equal(binding.address.reason, 'host-not-running');
  assert.equal(binding.address.value, null);
  assert.equal(binding.sendAddress, null);
});

test('no resolver mounted => the same unavailable shape, never an invented string', async () => {
  const binding = await readListing(
    makeHost('agy', makeBinding(null, PEER_NAME)),
    makeReading('agy', CONVERSATION_ID),
    null,
  );
  assert.equal(binding.address.available, false);
  assert.equal(binding.address.value, null);
  assert.equal(binding.address.reason, 'provider-has-no-address');
  assert.equal(binding.sendAddress, null);
  assert.equal(binding.peerName, PEER_NAME);
});
