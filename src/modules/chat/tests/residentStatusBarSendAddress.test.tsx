import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { act, cleanup, fireEvent, render } from '@testing-library/react';
import type { TFunction } from 'i18next';
import { createElement } from 'react';
import { afterEach, beforeEach, describe, it, vi } from 'vitest';

// Type-only module aliases, so the mock's `importOriginal` can name the module's type without an
// `import()` annotation (which this repo's lint forbids) and without a runtime import (the factory
// is hoisted above every statement in this file). Erased before that hoisting runs.
import type * as SessionHostsModule from '@/shared/hooks/useSessionHosts';
import type { SessionAddress, SessionHostsSnapshot } from '@/shared/types';

/**
 * The Resident popup's half of the unified session-address contract.
 *
 * The panel used to choose between `sendAddress` and `peerName` and word its
 * copy control per provider. It now reads ONE server object (`address`) and
 * shares the sidebar's `useSessionAddressCopy` controller: the visible copy is
 * always "Copy address", the clipboard receives `address.value` byte for byte,
 * and an unavailable address leaves the control disabled instead of falling back
 * to a provider id.
 *
 * The second half of this file is the diagnostic disclosure: app session id,
 * provider session id, address value/kind/lifetime and host id/pid, each read by
 * its own row. A missing provider id says `Unavailable` rather than showing the
 * app session id in its place.
 */

const SESSION_ID = 'session-unified-address';
const PROVIDER_SESSION_ID = 'thread-9bf49b76';
const PEER_NAME = 'resident@claude-host';
const HOST_ID = 'host-unified-address';
const HOST_PID = 4242;
const LOCALES_DIR = resolve(process.cwd(), 'src', 'modules', 'i18n', 'locales');

type BindingFixture = {
  appSessionId: string;
  providerSessionId: string | null;
  state: string;
  leases: Array<Record<string, unknown>>;
  lastActivityAt: number;
  peerName: string | null;
  address?: SessionAddress;
};

/** Mutable so each case can render against a different provider/address reading. */
const harness = vi.hoisted(() => ({
  provider: 'agy' as 'agy' | 'claude' | 'codex',
  binding: null as unknown as BindingFixture,
  clipboard: [] as string[],
}));

// The store is a module-scope poller with no test seam, so the snapshot is supplied through the
// hook; the original module's readings (`findSessionHostState`, `findBinding`, …) are kept, because
// this file exercises the panel's own DOM shape rather than a reimplementation of them.
vi.mock('@/shared/hooks/useSessionHosts', async (importOriginal) => {
  const actual = await importOriginal<typeof SessionHostsModule>();
  const snapshot = (): SessionHostsSnapshot =>
    ({
      hosts: [
        {
          hostId: HOST_ID,
          provider: harness.provider,
          mode: 'resident',
          state: 'idle',
          pid: HOST_PID,
          startedAt: 0,
          closeReason: null,
          closeDetail: null,
          bindings: [harness.binding],
        },
      ],
      sessions: [
        {
          appSessionId: SESSION_ID,
          provider: harness.provider,
          lifecycleMode: 'resident',
          running: true,
          reason: null,
        },
      ],
    }) as unknown as SessionHostsSnapshot;

  return {
    ...actual,
    useSessionHosts: () => ({
      refresh: async () => {},
      start: async () => {},
      close: async () => {},
      forceClose: async () => {},
      snapshot: snapshot(),
      error: null,
      loading: false,
    }),
  };
});

const enChat = JSON.parse(readFileSync(join(LOCALES_DIR, 'en', 'chat.json'), 'utf8')) as unknown;

function readKey(node: unknown, keyPath: string): unknown {
  let cursor: unknown = node;
  for (const segment of keyPath.split('.')) {
    if (typeof cursor !== 'object' || cursor === null) return undefined;
    cursor = (cursor as Record<string, unknown>)[segment];
  }
  return cursor;
}

/** The shipped English copy, interpolated — the sentence a user reads, not a key name. */
const t = ((key: string, options?: { defaultValue?: string }) => {
  const template = readKey(enChat, key);
  return typeof template === 'string' ? template : (options?.defaultValue ?? key);
}) as unknown as TFunction;

const ResidentPanel = (await import('@/modules/chat/transcript/ResidentStatusBar')).default;

function renderPanel(): ReturnType<typeof render> {
  return render(createElement(ResidentPanel, { sessionId: SESSION_ID, t }));
}

/** The visible text of one node, so wording is read as rendered. */
function visibleText(node: Element | null): string {
  return (node?.textContent ?? '').trim();
}

function availableAddress(value: string, kind: SessionAddress['kind'], lifetime: SessionAddress['lifetime']): SessionAddress {
  return { value, available: true, reason: null, kind, lifetime };
}

beforeEach(() => {
  harness.provider = 'agy';
  harness.binding = {
    appSessionId: SESSION_ID,
    providerSessionId: PROVIDER_SESSION_ID,
    state: 'idle',
    leases: [],
    lastActivityAt: 0,
    peerName: PEER_NAME,
    address: availableAddress(PROVIDER_SESSION_ID, 'conversation-id', 'conversation'),
  };
  harness.clipboard = [];
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: async (text: string) => { harness.clipboard.push(text); } },
  });
});

afterEach(() => {
  cleanup();
});

describe('the unified address is the only copy source', () => {
  it('copies address.value for an agy conversation address and says "Copy address"', async () => {
    const view = renderPanel();
    const address = view.container.querySelector('[data-resident-address]');
    assert.ok(address, 'the panel must draw the address field');
    assert.equal(visibleText(address), PROVIDER_SESSION_ID);

    const copy = view.container.querySelector<HTMLButtonElement>('[data-resident-copy]');
    assert.ok(copy, 'the panel must draw the copy control');
    assert.equal(copy.disabled, false);
    assert.equal(visibleText(copy), t('resident.statusBar.copyAddress'));

    await act(async () => {
      fireEvent.click(copy);
    });

    assert.deepEqual(harness.clipboard, [PROVIDER_SESSION_ID], 'the clipboard must receive the address value, byte for byte');
    assert.equal(visibleText(view.container.querySelector('[data-resident-copy]')), t('resident.statusBar.addressCopied'));
  });

  it('copies the peer name for a Claude process address, with the same unified wording', async () => {
    harness.provider = 'claude';
    harness.binding.address = availableAddress(PEER_NAME, 'process-peer-name', 'process');

    const view = renderPanel();
    assert.equal(visibleText(view.container.querySelector('[data-resident-address]')), PEER_NAME);

    const copy = view.container.querySelector<HTMLButtonElement>('[data-resident-copy]');
    assert.ok(copy);
    assert.equal(visibleText(copy), t('resident.statusBar.copyAddress'));

    await act(async () => {
      fireEvent.click(copy);
    });
    assert.deepEqual(harness.clipboard, [PEER_NAME]);
  });

  it('copies a Codex thread address and never substitutes a non-address field', async () => {
    harness.provider = 'codex';
    harness.binding.peerName = null;
    harness.binding.address = availableAddress(PROVIDER_SESSION_ID, 'queue-thread', 'thread');

    const view = renderPanel();
    assert.equal(visibleText(view.container.querySelector('[data-resident-address]')), PROVIDER_SESSION_ID);
    const copy = view.container.querySelector<HTMLButtonElement>('[data-resident-copy]');
    assert.ok(copy);
    await act(async () => {
      fireEvent.click(copy);
    });
    assert.deepEqual(harness.clipboard, [PROVIDER_SESSION_ID]);
  });

  it('leaves the control disabled and says the same unavailable reason when the address is unavailable', async () => {
    harness.binding.address = {
      value: null,
      available: false,
      reason: 'thread-not-deliverable',
      kind: 'queue-thread',
      lifetime: 'thread',
    };

    const view = renderPanel();
    const copy = view.container.querySelector<HTMLButtonElement>('[data-resident-copy]');
    assert.ok(copy);
    assert.equal(copy.disabled, true, 'an unavailable address must not be copyable');
    assert.equal(visibleText(copy), t('resident.statusBar.addressReason.threadNotDeliverable'));

    await act(async () => {
      fireEvent.click(copy);
    });
    assert.deepEqual(harness.clipboard, [], 'clicking a disabled control must copy nothing');
  });
});

describe('the diagnostic identifiers are complete and isolated from the main action', () => {
  it('expands to every technical row, including address kind/lifetime and host id/pid', () => {
    const view = renderPanel();
    const details = view.container.querySelector<HTMLDetailsElement>('[data-resident-diagnostics]');
    assert.ok(details, 'the panel must draw a diagnostics disclosure');
    assert.equal(details.open, false, 'technical identifiers are collapsed by default');
    assert.equal(visibleText(details.querySelector('summary')), t('resident.diagnostics.title'));
    assert.equal(
      view.container.querySelector('[data-diagnostic-value="app-session-id"]'),
      null,
      'a closed fold must not keep the technical rows in the document',
    );

    // jsdom does not toggle a native `<details>` on a summary click, so drive the
    // same `toggle` event the browser fires.
    details.open = true;
    fireEvent(details, new Event('toggle'));
    assert.notEqual(view.container.querySelector('[data-diagnostic-value="app-session-id"]'), null);

    const read = (key: string): string =>
      visibleText(view.container.querySelector(`[data-diagnostic-value="${key}"]`));

    assert.equal(read('app-session-id'), SESSION_ID);
    assert.equal(read('provider-session-id'), PROVIDER_SESSION_ID);
    assert.equal(read('address-value'), PROVIDER_SESSION_ID);
    assert.equal(read('address-kind'), 'conversation-id');
    assert.equal(read('address-lifetime'), 'conversation');
    assert.equal(read('host-id'), HOST_ID);
    assert.equal(read('host-pid'), String(HOST_PID));
  });

  it('shows Unavailable for a missing provider id rather than impersonating the app id', () => {
    harness.binding.providerSessionId = null;
    harness.binding.address = {
      value: null,
      available: false,
      reason: 'no-provider-session',
      kind: 'queue-thread',
      lifetime: 'thread',
    };

    const view = renderPanel();
    const details = view.container.querySelector<HTMLDetailsElement>('[data-resident-diagnostics]');
    assert.ok(details);
    details.open = true;
    fireEvent(details, new Event('toggle'));
    const providerRow = view.container.querySelector('[data-diagnostic-value="provider-session-id"]');
    assert.equal(visibleText(providerRow), t('resident.diagnostics.unavailable'));
    assert.notEqual(visibleText(providerRow), SESSION_ID, 'the app id must never stand in for the provider id');
  });

  it('keeps the copy action reading only address.value while diagnostics are expanded', async () => {
    const view = renderPanel();
    const details = view.container.querySelector<HTMLDetailsElement>('[data-resident-diagnostics]');
    assert.ok(details);
    details.open = true;
    fireEvent(details, new Event('toggle'));

    const copy = view.container.querySelector<HTMLButtonElement>('[data-resident-copy]');
    assert.ok(copy);
    await act(async () => {
      fireEvent.click(copy);
    });
    assert.deepEqual(harness.clipboard, [PROVIDER_SESSION_ID]);
  });
});
