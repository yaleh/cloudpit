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
import type { SessionHostsSnapshot } from '@/shared/types';

/**
 * The address field on an agy resident session.
 *
 * `peerName` was the field the panel read, and it is a name a process registers
 * inside itself — Claude's CLI registry has one, agy has none, so an agy
 * session's address field stayed empty and its copy button copied the empty
 * string. agy's own `send_message` takes the conversation id, which the server
 * now publishes as `sendAddress` when `brain/<id>/` exists.
 *
 * So this file holds the panel's half: the address shown is `sendAddress` when
 * the listing has one, the copy control puts exactly that string on the
 * clipboard, and its visible copy names agy's `send_message` verb. The last
 * case is the non-regression arm — with no native address the field falls back
 * to `peerName` and the old wording, which is what Claude still reads.
 */

const SESSION_ID = 'session-agy-address';
const CONVERSATION_ID = '9bf49b76-4a1c-4f3e-9d20-7c7b9f2f4a11';
const PEER_NAME = 'resident@claude-host';
const LOCALES_DIR = resolve(process.cwd(), 'src', 'modules', 'i18n', 'locales');

type BindingFixture = {
  appSessionId: string;
  providerSessionId: string | null;
  state: string;
  leases: Array<Record<string, unknown>>;
  lastActivityAt: number;
  peerName: string | null;
  sendAddress?: string | null;
};

/** Mutable so one case can re-render against the other provider's address shape. */
const harness = vi.hoisted(() => ({
  provider: 'agy' as 'agy' | 'claude',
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
          hostId: 'host-agy-address',
          provider: harness.provider,
          mode: 'resident',
          state: 'idle',
          pid: 4242,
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
const t = ((key: string) => {
  const template = readKey(enChat, key);
  return typeof template === 'string' ? template : key;
}) as unknown as TFunction;

const ResidentPanel = (await import('@/modules/chat/transcript/ResidentStatusBar')).default;

function renderPanel(): ReturnType<typeof render> {
  return render(createElement(ResidentPanel, { sessionId: SESSION_ID, t }));
}

/** The lowercased visible text of a control, so wording is read as rendered. */
function visibleText(node: Element | null): string {
  return (node?.textContent ?? '').trim();
}

beforeEach(() => {
  harness.provider = 'agy';
  harness.binding = {
    appSessionId: SESSION_ID,
    providerSessionId: CONVERSATION_ID,
    state: 'idle',
    leases: [],
    lastActivityAt: 0,
    peerName: PEER_NAME,
    sendAddress: CONVERSATION_ID,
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

describe('an agy resident session has an address that names its own send verb', () => {
  it('shows the conversation id, not the (absent) Claude peer name', () => {
    const view = renderPanel();
    const address = view.container.querySelector('[data-resident-address]');
    assert.ok(address, 'the panel must draw the address field');
    assert.equal(visibleText(address), CONVERSATION_ID, 'the address is the provider session id the listing published');
  });

  it('copies exactly that id and names agy send_message in the visible copy', async () => {
    const view = renderPanel();
    const copy = view.container.querySelector<HTMLButtonElement>('[data-resident-copy]');
    assert.ok(copy, 'the panel must draw the copy control');
    assert.equal(copy.disabled, false, 'a non-empty address must be copyable');

    await act(async () => {
      fireEvent.click(copy);
    });

    assert.deepEqual(harness.clipboard, [CONVERSATION_ID], 'the clipboard must receive the address, byte for byte');
    const text = visibleText(view.container.querySelector('[data-resident-copy]'));
    assert.match(text, /send_message/, `the copied notice must name agy's send verb; it reads ${JSON.stringify(text)}`);
  });
});

describe('the Claude path is unchanged', () => {
  it('falls back to peerName and keeps the old copy wording when there is no native address', async () => {
    harness.provider = 'claude';
    harness.binding = {
      appSessionId: SESSION_ID,
      providerSessionId: 'claude-session-id',
      state: 'idle',
      leases: [],
      lastActivityAt: 0,
      peerName: PEER_NAME,
      sendAddress: null,
    };

    const view = renderPanel();
    const address = view.container.querySelector('[data-resident-address]');
    assert.equal(visibleText(address), PEER_NAME, 'with no sendAddress the panel reads the registered peer name');

    const copy = view.container.querySelector<HTMLElement>('[data-resident-copy]');
    assert.ok(copy, 'the copy control is still there');
    await act(async () => {
      fireEvent.click(copy);
    });

    assert.deepEqual(harness.clipboard, [PEER_NAME]);
    const text = visibleText(view.container.querySelector('[data-resident-copy]'));
    assert.doesNotMatch(text, /send_message/, `the Claude path must keep its old wording; it reads ${JSON.stringify(text)}`);
  });
});
