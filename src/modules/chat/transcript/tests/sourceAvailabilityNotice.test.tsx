import assert from 'node:assert/strict';

import { cleanup, fireEvent, render } from '@testing-library/react';
import i18next from 'i18next';
import React from 'react';
import { initReactI18next } from 'react-i18next';
import { afterEach, describe, it } from 'vitest';

import type { NormalizedMessage } from '@/shared/types';
import {
  createTranscriptSourceAccessLedger,
  readTranscriptSourceAccess,
  selectOlderHistory,
} from '@/modules/chat-session';
import type { OlderHistoryInput } from '@/modules/chat-session';
import {
  OlderHistoryBar,
  SourceAvailabilityNotice,
  selectSourceAvailabilityNotice,
} from '@/modules/chat/transcript/history';
import enChat from '@/modules/i18n/locales/en/chat.json';

/**
 * The transcript-source status surface.
 *
 * The browser ledger (`sessionSourceAccess`) already refuses a superseded
 * response and preserves the rows on screen when a page's source is not
 * available. What was missing was a component that reads it: a missing /
 * unreadable / stale / partial source drew nothing, so a removed transcript
 * looked exactly like an empty conversation.
 *
 * This file pins the drawn half, against the REAL ledger the workspace wires:
 * - every non-available phase draws its own notice (distinct copy and marker),
 *   and `available` — including a genuinely empty transcript — draws nothing;
 * - Retry opens a NEW request chain, and a response from the old chain is
 *   refused without replacing the rows already on screen;
 * - the older-history bar publishes the reading on its own marker and renders
 *   the same notice, so the pane's control and the pane-level status agree.
 */

await i18next.use(initReactI18next).init({
  lng: 'en',
  fallbackLng: 'en',
  ns: ['chat'],
  defaultNS: 'chat',
  resources: { en: { chat: enChat } },
  interpolation: { escapeValue: false },
  react: { useSuspense: false },
});

type Availability = {
  state: string;
  emptyIsAuthoritative?: boolean;
  readErrors?: ReadonlyArray<{ category: string; code: string }>;
};

const availability = (state: string, overrides: Omit<Availability, 'state'> = {}) => ({
  state,
  identity: {
    provider: 'claude',
    providerSessionId: 'provider-session',
    transcriptPath: '/tmp/transcript.jsonl',
    fileBacked: true,
  },
  readErrors: overrides.readErrors ?? [],
  emptyIsAuthoritative: overrides.emptyIsAuthoritative ?? false,
});

const row = (id: string, content: string): NormalizedMessage => ({
  id,
  sessionId: 'session-1',
  provider: 'claude',
  kind: 'text',
  role: 'user',
  content,
  timestamp: '2026-12-21T00:00:00.000Z',
});

/** The source notice's portal root — not the bar marker, which publishes the same phase. */
const noticeOf = (): HTMLElement | null =>
  document
    .querySelector<HTMLElement>('[data-source-availability-copy]')
    ?.closest<HTMLElement>('[data-source-availability]') ?? null;

const retryOf = (): HTMLButtonElement | null =>
  document.querySelector<HTMLButtonElement>('[data-source-availability-retry]');

/** The `[data-older-history]` bar input every state shares. */
const barInput = (): OlderHistoryInput => ({
  isLoadingMoreMessages: false,
  isLoadingAllMessages: false,
  hasMoreMessages: true,
  allMessagesLoaded: false,
  heldMessageCount: 3,
  drawnMessageCount: 3,
  totalMessages: 9,
});

describe('the transcript-source notice draws one surface per source state', () => {
  afterEach(() => cleanup());

  it('(a) loading, partial, missing, unavailable and stale each draw their own notice', () => {
    const phases = ['loading', 'partial', 'missing', 'unavailable', 'stale'] as const;
    const copies = new Map<string, string>();

    for (const phase of phases) {
      cleanup();
      const reading = readTranscriptSourceAccess(availability(phase));
      const notice = selectSourceAvailabilityNotice(reading);
      assert.notEqual(notice, null, `${phase} must produce a notice`);
      render(<SourceAvailabilityNotice reading={notice} onRetry={() => undefined} />);

      const surface = noticeOf();
      assert.ok(surface, `${phase} must draw [data-source-availability]`);
      assert.equal(surface.getAttribute('data-source-availability'), phase);
      const copy = surface.querySelector('[data-source-availability-copy]')?.textContent ?? '';
      assert.ok(copy.trim().length > 0, `${phase} must draw copy`);
      copies.set(phase, copy);
    }

    // The copy is the state's own reading, not one sentence shared by every arm.
    assert.equal(new Set(copies.values()).size, phases.length, `copies must be distinct: ${JSON.stringify([...copies])}`);
  });

  it('(b) only the retryable phases offer Retry; loading and partial do not', () => {
    const retryable = new Set(['missing', 'unavailable', 'stale']);
    for (const phase of ['loading', 'partial', 'missing', 'unavailable', 'stale']) {
      cleanup();
      render(
        <SourceAvailabilityNotice
          reading={selectSourceAvailabilityNotice(readTranscriptSourceAccess(availability(phase)))}
          onRetry={() => undefined}
        />,
      );
      assert.equal(retryOf() !== null, retryable.has(phase), `${phase} Retry presence`);
    }
  });

  it('(c) available — including a genuinely empty transcript — draws no notice at all', () => {
    const empty = readTranscriptSourceAccess(availability('available', { emptyIsAuthoritative: true }));
    assert.equal(empty.isSuccessfulEmpty, true, 'the empty source really was read');
    assert.equal(selectSourceAvailabilityNotice(empty), null, 'an empty transcript is not an error');

    render(<SourceAvailabilityNotice reading={null} />);
    // Compare identity, never the DOM node itself: an assertion message that
    // inspects a jsdom element walks a huge circular graph.
    assert.ok(noticeOf() === null, 'no source notice is drawn');
    assert.ok(retryOf() === null, 'no Retry is offered');
  });

  it('(d) a legacy page (no contract) makes no claim and draws nothing', () => {
    const legacy = readTranscriptSourceAccess(null);
    assert.equal(legacy.legacy, true);
    assert.equal(selectSourceAvailabilityNotice(legacy), null);
  });
});

describe('Retry opens a new chain and a stale response keeps the rendered rows', () => {
  afterEach(() => cleanup());

  it('(e) Retry starts a new request chain; the superseded response is refused', async () => {
    const ledger = createTranscriptSourceAccessLedger();
    const first = ledger.begin('session-1');
    const applied = ledger.accept('session-1', first, {
      messages: [row('m1', 'one'), row('m2', 'two'), row('m3', 'three')],
      sourceAvailability: availability('available'),
    });
    assert.equal(applied.applied, true);
    assert.deepEqual(applied.rows.map((message) => message.id), ['m1', 'm2', 'm3']);

    // A second read finds the source gone: the ledger reports the phase, keeps the rows.
    const missing = ledger.accept('session-1', first, {
      messages: [],
      sourceAvailability: availability('missing', { readErrors: [{ category: 'transcript-missing', code: 'ENOENT' }] }),
    });
    assert.equal(missing.applied, false);
    assert.equal(missing.reason, 'not-available');
    assert.deepEqual(missing.rows.map((message) => message.id), ['m1', 'm2', 'm3']);
    assert.equal(missing.reading.phase, 'missing');
    assert.deepEqual(missing.reading.errorCategories, ['transcript-missing']);

    const notice = selectSourceAvailabilityNotice(missing.reading);
    assert.ok(notice);
    const retried: number[] = [];
    render(
      <SourceAvailabilityNotice
        reading={notice}
        onRetry={() => {
          retried.push(ledger.begin('session-1'));
        }}
      />,
    );
    fireEvent.click(retryOf() as HTMLButtonElement);
    assert.equal(retried.length, 1, 'Retry presses once');
    assert.notEqual(retried[0], first, 'Retry opens a NEW chain');
    assert.equal(ledger.currentChain('session-1'), retried[0]);

    // The old chain's late answer is stale: it cannot replace the rows on screen.
    const stale = ledger.accept('session-1', first, {
      messages: [row('other', 'elsewhere')],
      sourceAvailability: availability('available'),
    });
    assert.equal(stale.applied, false);
    assert.equal(stale.reason, 'stale-chain');
    assert.deepEqual(stale.rows.map((message) => message.id), ['m1', 'm2', 'm3']);

    // The new chain's restored page merges by id and never draws a duplicate.
    const restored = ledger.accept('session-1', retried[0], {
      messages: [row('m1', 'one'), row('m2', 'two'), row('m3', 'three')],
      sourceAvailability: availability('available'),
    });
    assert.equal(restored.applied, true);
    assert.equal(new Set(restored.rows.map((message) => message.id)).size, 3);
  });

  it('(f) the older-history bar publishes the reading and draws the same notice', () => {
    const missing = readTranscriptSourceAccess(availability('missing'));
    const view = render(
      <OlderHistoryBar
        olderHistory={selectOlderHistory(barInput())}
        isLoadingAllMessages={false}
        loadAllJustFinished={false}
        onLoadOlderPage={() => undefined}
        onLoadAllMessages={() => undefined}
        onShowEarlier={() => undefined}
        onShowAll={() => undefined}
        sourceAccess={missing}
        onRetrySource={() => undefined}
      />,
    );
    const bar = view.container.querySelector<HTMLElement>('[data-older-history]');
    assert.equal(bar?.getAttribute('data-source-availability'), 'missing');
    assert.equal(noticeOf()?.getAttribute('data-source-availability'), 'missing');
    assert.ok(retryOf(), 'the bar draws the source Retry');

    cleanup();
    const available = readTranscriptSourceAccess(availability('available'));
    const okView = render(
      <OlderHistoryBar
        olderHistory={selectOlderHistory(barInput())}
        isLoadingAllMessages={false}
        loadAllJustFinished={false}
        onLoadOlderPage={() => undefined}
        onLoadAllMessages={() => undefined}
        onShowEarlier={() => undefined}
        onShowAll={() => undefined}
        sourceAccess={available}
      />,
    );
    assert.equal(
      okView.container.querySelector('[data-older-history]')?.getAttribute('data-source-availability'),
      'available',
    );
    assert.ok(noticeOf() === null, 'an available source draws no status surface');
  });
});
