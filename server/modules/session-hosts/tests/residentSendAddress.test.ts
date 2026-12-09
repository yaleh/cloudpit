/**
 * Criterion for the listing's per-binding `sendAddress` (gap-agy-resident-address-copy).
 *
 * The resident address field used to read `peerName` only, which is a name a
 * process registers inside itself — Claude's CLI registry has one, agy has no
 * such registry at all, so an agy resident session's address field was always
 * empty. agy *does* have an address: its `send_message` verb takes the
 * conversation id, and the measured fact that agy still owns that conversation
 * is the `brain/<conversation-id>/` directory on disk.
 *
 * This file holds the projection, not the provider's internals: a host listing
 * over a manager the test hands it, with the resolver built over a temporary
 * brain root. The two arms are the same host before and after the directory is
 * removed — so the null below is a reading of the disk, not of a fixture that
 * never had one — and `peerName` is carried verbatim in both.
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
  createAgyBrainSendAddressResolver,
  createSessionHostsRouter,
} from '@/modules/session-hosts/index.js';
import type { SessionHostManager, SessionHostStateReading } from '@/modules/session-hosts/index.js';
import type { LLMProvider, ProcessHost, SessionBinding } from '@/shared/types.js';

const APP_SESSION_ID = 'app-session-send-address';
const CONVERSATION_ID = 'abc';
const PEER_NAME = 'resident@agy-host';

type BindingWire = {
  appSessionId: string;
  providerSessionId: string | null;
  peerName: string | null;
  sendAddress: string | null;
};

type ListingWire = {
  data: { hosts: Array<{ bindings: BindingWire[] }> };
};

/** One session row, which is where the provider id survives a host that has not announced one. */
function makeReading(provider: LLMProvider, providerSessionId: string | null): SessionHostStateReading {
  return { appSessionId: APP_SESSION_ID, provider, mode: 'resident', providerSessionId };
}

/** One binding of the shape the manager keeps, with the two address facts filled. */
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
function makeHost(provider: LLMProvider, binding: SessionBinding): ProcessHost {
  return {
    hostId: 'host-send-address',
    provider,
    mode: 'resident',
    state: 'idle',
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

/**
 * Mounts the real router and reads the listing back over HTTP.
 *
 * The manager is a reading rather than a live process on purpose: the route is
 * a projection, and the subject here is what it publishes for a binding whose
 * provider id the disk does or does not recognise.
 */
async function readListing(
  host: ProcessHost,
  reading: SessionHostStateReading,
  options: { resolveSendAddress?: ReturnType<typeof createAgyBrainSendAddressResolver> } = {},
): Promise<BindingWire> {
  const app = express();
  app.use('/', createSessionHostsRouter({
    sessionHostManager: makeManager(host),
    listSessions: () => [reading],
    ...options,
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

test('agy: brain/<id>/ exists => the row conversation id is the send address', async () => {
  const home = mkdtempSync(path.join(os.tmpdir(), 'agy-send-address-'));
  const brainRoot = path.join(home, 'brain');
  mkdirSync(path.join(brainRoot, CONVERSATION_ID), { recursive: true });

  try {
    // The host has not announced a provider id yet — the state a freshly started
    // resident agy host is in — so the address comes from the session row.
    const binding = await readListing(
      makeHost('agy', makeBinding(null, PEER_NAME)),
      makeReading('agy', CONVERSATION_ID),
      { resolveSendAddress: createAgyBrainSendAddressResolver(brainRoot) },
    );

    assert.equal(binding.providerSessionId, null, "the binding's own field still reports only what the runtime announced");
    assert.equal(binding.sendAddress, CONVERSATION_ID, 'the row knows the conversation: publish its id as the address');
    assert.equal(binding.peerName, PEER_NAME, 'peerName is untouched by the new field');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('agy: brain/<id>/ missing => null, and peerName is still carried verbatim', async () => {
  const home = mkdtempSync(path.join(os.tmpdir(), 'agy-send-address-'));
  const brainRoot = path.join(home, 'brain');
  mkdirSync(brainRoot, { recursive: true });

  try {
    const binding = await readListing(
      makeHost('agy', makeBinding(null, PEER_NAME)),
      makeReading('agy', CONVERSATION_ID),
      { resolveSendAddress: createAgyBrainSendAddressResolver(brainRoot) },
    );

    assert.equal(binding.sendAddress, null, 'no directory means no address: do not publish a string that cannot be sent to');
    assert.equal(binding.peerName, PEER_NAME, 'the provider-native address being absent says nothing about peerName');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('the announced binding id wins over the row when the two differ', async () => {
  const home = mkdtempSync(path.join(os.tmpdir(), 'agy-send-address-'));
  const brainRoot = path.join(home, 'brain');
  mkdirSync(path.join(brainRoot, 'announced'), { recursive: true });

  try {
    const binding = await readListing(
      makeHost('agy', makeBinding('announced', PEER_NAME)),
      makeReading('agy', 'stale-row-id'),
      { resolveSendAddress: createAgyBrainSendAddressResolver(brainRoot) },
    );

    assert.equal(binding.sendAddress, 'announced', 'a runtime announcement is the stronger address fact');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('the agy resolver does not address another provider even with a matching directory', async () => {
  const home = mkdtempSync(path.join(os.tmpdir(), 'agy-send-address-'));
  const brainRoot = path.join(home, 'brain');
  mkdirSync(path.join(brainRoot, CONVERSATION_ID), { recursive: true });

  try {
    const binding = await readListing(
      makeHost('claude', makeBinding(null, PEER_NAME)),
      makeReading('claude', CONVERSATION_ID),
      { resolveSendAddress: createAgyBrainSendAddressResolver(brainRoot) },
    );

    assert.equal(binding.sendAddress, null, 'an agy brain dir must not become a Claude address');
    assert.equal(binding.peerName, PEER_NAME, "Claude's address is still the peer name it registered");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('no resolver mounted => sendAddress is null, never an invented string', async () => {
  const binding = await readListing(
    makeHost('agy', makeBinding(null, PEER_NAME)),
    makeReading('agy', CONVERSATION_ID),
  );
  assert.equal(binding.sendAddress, null);
  assert.equal(binding.peerName, PEER_NAME);
});
