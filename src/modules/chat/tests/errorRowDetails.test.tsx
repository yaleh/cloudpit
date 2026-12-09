/**
 * The machine-readable half of a provider error row reaches the page.
 *
 * WHAT IS READ. The server already publishes `code`/`statusCode`/`details` on a
 * `kind: 'error'` frame (an ACP timeout carries `mode`, elapsed time, time since
 * the last frame and the tool calls still in flight). The client used to keep
 * only `content`, so all three ACP timeout instruments (fixed / idle / ceiling)
 * looked identical and "is it still working?" had no answer on the page. This
 * file reads the two halves of the fix:
 *
 *   - AC1 — the normalizer carries the frame's fields onto the `ChatMessage`
 *     (`errorCode`, `errorStatusCode`, `errorDetails`);
 *   - AC2 — the shipped `MessageComponent` draws them in a disclosure;
 *   - AC3 — a plain error that carried nothing still draws one line, with no
 *     empty shell and no `undefined` tail.
 *
 * The render readings are taken off the DOM of the shipped component, fed by
 * the shipped normalizer — not by a hand-built fixture — so "it is on the page"
 * is the rendered fact AC2 asks for.
 *
 * Run: npx vitest run src/modules/chat/tests/errorRowDetails.test.tsx
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { act, fireEvent, render } from '@testing-library/react';
import i18next from 'i18next';
import { initReactI18next } from 'react-i18next';
import { test } from 'vitest';

import { normalizedToChatMessages } from '@/modules/chat-session';
import MessageComponent from '@/modules/chat/transcript/MessageComponent';
import { UiPreferencesProvider } from '@/shared/context/UiPreferencesContext';
import type { ChatMessage, DiffLine, NormalizedMessage } from '@/shared/types';

/** The shipped English chat bundle, read as data so the component's copy resolves. */
const EN_CHAT = JSON.parse(
  readFileSync(resolve(process.cwd(), 'src', 'modules', 'i18n', 'locales', 'en', 'chat.json'), 'utf8'),
) as Record<string, unknown>;

await i18next.use(initReactI18next).init({
  lng: 'en',
  // Off on purpose: a missing key must render as the key (a red) rather than be
  // masked by the English fallback.
  fallbackLng: false,
  ns: ['chat'],
  defaultNS: 'chat',
  resources: { en: { chat: EN_CHAT } },
  interpolation: { escapeValue: false },
});

const CEILING_FAILURE: NormalizedMessage = {
  id: 'ceiling-failure-row',
  sessionId: 'session-1',
  timestamp: '2026-12-09T00:00:00.000Z',
  provider: 'agy',
  kind: 'error',
  content: 'agy ACP did not answer session/prompt within the 7200000ms ceiling',
  code: 'AGY_ACP_REQUEST_TIMEOUT',
  statusCode: 504,
  details: {
    mode: 'ceiling',
    elapsedMs: 8_214_000,
    lastUpdateAgoMs: 5_800,
    inFlightToolCalls: 0,
    ceilingMs: 7_200_000,
  },
};

const createDiff = (): DiffLine[] => [];

const renderRow = (message: ChatMessage): HTMLElement => {
  const { container } = render(
    <UiPreferencesProvider>
      <MessageComponent message={message} prevMessage={null} createDiff={createDiff} provider="agy" />
    </UiPreferencesProvider>,
  );
  return container;
};

test('AC1 normalizer carries code/statusCode/details onto the ChatMessage', () => {
  const converted = normalizedToChatMessages([CEILING_FAILURE]);
  const row = converted.find(message => message.type === 'error');

  // The pre-change red run prints the row it actually produced (only
  // `type`/`content`/`timestamp`) beside the assertion that fails.
  console.log('AC1 produced row:', JSON.stringify(row));

  assert.ok(row, 'the error frame must produce one error row');
  assert.equal(row.errorCode, 'AGY_ACP_REQUEST_TIMEOUT');
  assert.equal(row.errorStatusCode, 504);
  assert.equal(row.errorDetails?.mode, 'ceiling');
  assert.equal(row.errorDetails?.elapsedMs, 8_214_000);
  // The sentence is still there — the machine-readable half is added, not swapped in.
  assert.equal(row.content, CEILING_FAILURE.content);
});

test('AC2 MessageComponent draws code and details as a disclosure', () => {
  const row = normalizedToChatMessages([CEILING_FAILURE]).find(message => message.type === 'error');
  assert.ok(row);

  const container = renderRow(row);
  const text = container.textContent ?? '';
  console.log('AC2 textContent:', text);

  // The always-visible summary line names the stable code and instrument…
  assert.match(text, /AGY_ACP_REQUEST_TIMEOUT/);
  assert.match(text, /ceiling/);
  // …and the closed fold does NOT keep the detail body in the document.
  assert.doesNotMatch(text, /elapsedMs/);
  assert.doesNotMatch(text, /inFlightToolCalls/);

  const details = container.querySelector('[data-error-details]') as HTMLDetailsElement | null;
  assert.ok(details, 'the row must offer a disclosure for the machine-readable half');
  assert.match(details.textContent ?? '', /code=AGY_ACP_REQUEST_TIMEOUT/, 'the summary names the stable code while closed');
  assert.doesNotMatch(details.textContent ?? '', /elapsedMs=8214000/, 'the closed fold must not carry the detail body');

  // Opened, the body is mounted with every machine-readable field.
  details.open = true;
  act(() => {
    fireEvent(details, new Event('toggle'));
  });
  assert.match(details.textContent ?? '', /elapsedMs=8214000/);
  assert.match(details.textContent ?? '', /inFlightToolCalls=0/);
});

test('AC3 a plain error draws one line and no empty shell', () => {
  const plain: NormalizedMessage = {
    id: 'plain-error-row',
    sessionId: 'session-1',
    timestamp: '2026-12-09T00:00:00.000Z',
    provider: 'agy',
    kind: 'error',
    content: 'boom',
  };

  const row = normalizedToChatMessages([plain]).find(message => message.type === 'error');
  assert.ok(row);

  const container = renderRow(row);
  const text = container.textContent ?? '';
  console.log('AC3 textContent:', text);

  assert.match(text, /boom/);
  assert.equal(container.querySelector('[data-error-details]'), null);
  assert.doesNotMatch(text, /errorCode/);
  assert.doesNotMatch(text, /details/);
  assert.doesNotMatch(text, /undefined/);
  assert.doesNotMatch(text, /code=/);
});
