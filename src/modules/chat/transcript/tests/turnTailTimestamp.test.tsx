/**
 * A turn's assistant rows show their timestamp once, at the turn's tail.
 *
 * THE CLAIM, IN ONE SENTENCE. Within one turn the assistant rows (thought,
 * `tool_use`, prose) carry no timestamp except the last row of the turn, and a
 * turn still being written shows none at all — its tail timestamp appears only
 * after the turn ends. User rows are unchanged: every one of them keeps its
 * timestamp.
 *
 * WHY THE POSITION RULE, NOT AN ANCHOR. `forkAnchorId` is stamped by only one
 * provider on one assistant text row per turn, so it cannot answer "is this row
 * the turn's tail?" for every provider or for a turn still in flight. The turn
 * boundary is the same one `ChatMessagesPane`'s in-flight walk already uses
 * (`type === 'user'` or `type === 'unattended'` opens a turn), so "the next
 * visible row is absent or opens a turn" is the tail.
 *
 * WHAT IS COMPOSED HERE. The real `ChatMessagesPane` and `MessageComponent` are
 * rendered — the timestamp slot, its action-bar gate and the `nextMessage`
 * wiring are the shipped ones — and the export path renders the real
 * `TranscriptExportDocument`, so the static document cannot silently lose the
 * tail timestamp when the live pane gains the prop.
 *
 * Run: npx vitest run src/modules/chat/transcript/tests/turnTailTimestamp.test.tsx
 */

import assert from 'node:assert/strict';

import { render } from '@testing-library/react';
import i18next from 'i18next';
import React from 'react';
import { initReactI18next } from 'react-i18next';
import { test, vi } from 'vitest';

import ChatMessagesPane from '@/modules/chat/transcript/ChatMessagesPane';
import { TranscriptExportDocument } from '@/modules/chat/export/TranscriptExportDocument';
import enChat from '@/modules/i18n/locales/en/chat.json';
import type { ChatMessage, LLMProvider, Project } from '@/shared/types';

// The action bar beside the timestamp mounts the speak control, which asks for
// the voice preference provider this render has no host for. The reading is
// about the timestamp slot, not voice; a stand-in for the capability keeps the
// absence of a timestamp an assertion about the timestamp.
vi.mock('@/modules/chat-support/hooks/useVoiceAvailable', () => ({ useVoiceAvailable: () => false }));
vi.mock('@/shared/voice/voiceDebug', () => ({
  isVoiceDebugEnabled: () => false,
  isVoiceTrimEnabled: () => false,
  isVoiceVadEnabled: () => true,
  resolveVoiceVadMode: () => 'vad',
  voiceDebugFlushSilenceSec: () => undefined,
}));

const SESSION_ID = 'session-turn-tail';

const PROJECT: Project = {
  projectId: 'project-turn-tail',
  path: '/repo',
  fullPath: '/repo',
  displayName: 'Repo',
  isStarred: false,
};

/* ─── Transcript rows, told apart by their text ──────────────────────────── */

/** A person's prompt: the row that opens a turn. Every one keeps its timestamp. */
const promptRow = (content: string, timestamp: string): ChatMessage =>
  ({ type: 'user', content, timestamp, transcriptAnchorId: `${content}-uuid` } as unknown as ChatMessage);

/** A thought: work, not something said. */
const thinkingRow = (content: string, timestamp: string): ChatMessage =>
  ({ type: 'assistant', content, timestamp, isThinking: true } as unknown as ChatMessage);

/** Ordinary assistant prose. */
const textRow = (content: string, timestamp: string): ChatMessage =>
  ({ type: 'assistant', content, timestamp } as unknown as ChatMessage);

/** A tool call. `displayText` is the card's own readable line. */
const toolRow = (
  displayText: string,
  timestamp: string,
  toolName = 'Read',
): ChatMessage =>
  ({ type: 'assistant', content: '', displayText, timestamp, isToolUse: true, toolName } as unknown as ChatMessage);

/* ─── Readings off the mounted tree ──────────────────────────────────────── */

type PaneProps = React.ComponentProps<typeof ChatMessagesPane>;

const paneProps = (messages: ChatMessage[], isProcessing = false): PaneProps => ({
  scrollContainerRef: { current: null },
  scrollContentRef: null,
  onWheel: () => undefined,
  onTouchMove: () => undefined,
  isLoadingSessionMessages: false,
  isProcessing,
  chatMessages: messages,
  selectedSession: null,
  currentSessionId: SESSION_ID,
  provider: 'claude',
  setProvider: () => undefined,
  textareaRef: { current: null },
  providerModels: { claude: 'claude-sonnet-4-5' } as Record<LLMProvider, string>,
  setProviderModel: () => undefined,
  providerModelCatalog: {},
  providerModelActions: {
    create: async () => undefined,
    duplicate: async () => undefined,
    update: async () => undefined,
    remove: async () => undefined,
  },
  providerModelsLoading: false,
  tasksEnabled: false,
  isTaskMasterInstalled: null,
  setInput: () => undefined,
  isLoadingMoreMessages: false,
  hasMoreMessages: false,
  totalMessages: messages.length,
  sessionMessagesCount: messages.length,
  visibleMessages: messages,
  loadAllMessages: () => undefined,
  allMessagesLoaded: true,
  isLoadingAllMessages: false,
  loadAllJustFinished: false,
  createDiff: () => [],
  onGrantToolPermission: () => ({ success: true }),
  showRawParameters: false,
  showThinking: true,
  selectedProject: PROJECT,
});

/**
 * The row published for a timestamp.
 *
 * Rows are addressed by the timestamp the transcript itself puts on them, not
 * by their prose: a thought's body is inside a closed disclosure and is not in
 * the DOM, while its row is — and every reading below is about a row's slot.
 */
const rowForTime = (container: HTMLElement, timestamp: string): HTMLElement | null =>
  container.querySelector<HTMLElement>(
    `.chat-message[data-message-timestamp="${timestamp}"]`,
  );

/** The timestamp span this row renders, if any. */
const timeSpanFor = (row: HTMLElement | null, timestamp: string): HTMLElement | null => {
  if (!row) return null;
  const formatted = new Date(timestamp).toLocaleTimeString();
  return [...row.querySelectorAll('span')].find(
    (span) => span.childElementCount === 0 && (span.textContent ?? '') === formatted,
  ) ?? null;
};

await i18next.use(initReactI18next).init({
  lng: 'en',
  fallbackLng: 'en',
  ns: ['chat'],
  defaultNS: 'chat',
  resources: { en: { chat: enChat } },
  interpolation: { escapeValue: false },
  react: { useSuspense: false },
});

/** A real ISO timestamp whose local time is unique per `second`. */
const T = (second: number): string => new Date(Date.UTC(2026, 9, 10, 9, 0, second)).toISOString();

/* ─── AC2 / AC5 — one timestamp per turn, in the existing action bar ─────── */

test('assistant rows carry a timestamp only on the turn tail, and user rows keep theirs', () => {
  const promptTime = T(0);
  const thinkingTime = T(1);
  const middleTime = T(2);
  const toolTime = T(3);
  const tailTime = T(4);
  const closingTime = T(5);
  const messages = [
    promptRow('turn prompt', promptTime),
    thinkingRow('thinking middle', thinkingTime),
    textRow('assistant middle', middleTime),
    toolRow('card-marker', toolTime),
    textRow('assistant tail', tailTime),
    promptRow('closing prompt', closingTime),
  ];
  const view = render(<ChatMessagesPane {...paneProps(messages)} />);

  const promptRowEl = rowForTime(view.container, promptTime);
  const thinkingRowEl = rowForTime(view.container, thinkingTime);
  const middleRowEl = rowForTime(view.container, middleTime);
  const toolRowEl = rowForTime(view.container, toolTime);
  const tailRowEl = rowForTime(view.container, tailTime);
  const closingRowEl = rowForTime(view.container, closingTime);

  // Premise: every row really rendered, or an absent timestamp below would read
  // the same against a row that never drew.
  for (const [name, row] of [
    ['prompt', promptRowEl],
    ['thinking', thinkingRowEl],
    ['middle prose', middleRowEl],
    ['tool card', toolRowEl],
    ['tail prose', tailRowEl],
    ['closing prompt', closingRowEl],
  ] as const) {
    assert.ok(row, `premise: the ${name} row must be drawn; DOM: ${view.container.innerHTML.slice(0, 800)}`);
  }

  // The user's prompts are unchanged: each row carries its own timestamp.
  assert.ok(timeSpanFor(promptRowEl, promptTime), 'the opening prompt must keep its timestamp');
  assert.ok(timeSpanFor(closingRowEl, closingTime), 'the closing prompt must keep its timestamp');

  // The turn's middle rows carry none — thought, `tool_use` and prose alike.
  assert.ok(
    timeSpanFor(thinkingRowEl, thinkingTime) === null,
    `a mid-turn thought must not draw a timestamp; row DOM: ${thinkingRowEl?.innerHTML.slice(0, 500)}`,
  );
  assert.ok(
    timeSpanFor(middleRowEl, middleTime) === null,
    `mid-turn prose must not draw a timestamp; row DOM: ${middleRowEl?.innerHTML.slice(0, 500)}`,
  );
  assert.ok(
    timeSpanFor(toolRowEl, toolTime) === null,
    `a mid-turn tool card must not draw a timestamp; row DOM: ${toolRowEl?.innerHTML.slice(0, 500)}`,
  );

  // The turn's tail carries it — the control arm that keeps the absences above
  // from passing against rows that can never draw one.
  const tailTimeSpan = timeSpanFor(tailRowEl, tailTime);
  assert.ok(
    tailTimeSpan,
    `the turn tail must draw its timestamp; row DOM: ${tailRowEl?.innerHTML.slice(0, 800)}`,
  );

  // AC5: it lives inside the existing copy/speak/fork action bar, not in a row
  // of its own — the bar also holds the copy control for this text row.
  const bar = tailTimeSpan?.parentElement;
  assert.ok(bar, 'premise: the timestamp must sit in a container');
  assert.ok(
    bar?.querySelector('button[aria-label="Copy message"]'),
    `the tail timestamp must stay inside the existing action bar (shared with copy); bar DOM: ${bar?.outerHTML.slice(0, 600)}`,
  );

  view.unmount();
});

/* ─── AC3 — a turn in flight draws no tail timestamp ─────────────────────── */

test('a turn still being written draws no tail timestamp until it ends', () => {
  const promptTime = T(10);
  const tailTime = T(11);
  const messages = [
    promptRow('running prompt', promptTime),
    textRow('running tail', tailTime),
  ];
  const view = render(<ChatMessagesPane {...paneProps(messages, true)} />);

  const runningRow = rowForTime(view.container, tailTime);
  assert.ok(runningRow, `premise: the in-flight tail must be drawn; DOM: ${view.container.innerHTML.slice(0, 800)}`);
  assert.ok(
    timeSpanFor(runningRow, tailTime) === null,
    `a turn in flight must not draw its tail timestamp; row DOM: ${runningRow?.innerHTML.slice(0, 500)}`,
  );

  // The control arm: the same row once the turn has ended draws the timestamp,
  // so the absence above was the running state, not a row that cannot draw it.
  view.rerender(<ChatMessagesPane {...paneProps(messages, false)} />);
  const settledRow = rowForTime(view.container, tailTime);
  assert.ok(
    timeSpanFor(settledRow, tailTime),
    `once the turn ends its tail must draw the timestamp; row DOM: ${settledRow?.innerHTML.slice(0, 500)}`,
  );

  view.unmount();
});

/* ─── AC4 — a `tool_use` tail gets the timestamp below the card ──────────── */

test('a tool_use turn tail draws its timestamp below the tool card, through the widened bar gate', () => {
  const promptTime = T(20);
  const textTime = T(21);
  const toolTime = T(22);
  // `Edit` is a copy-hidden tool, so the bar's old `shouldShowAssistantCopyControl
  // || !isGrouped` gate is false for this grouped tail. The timestamp can only
  // appear if the gate was widened to admit the turn tail itself.
  const messages = [
    promptRow('tool prompt', promptTime),
    textRow('before tool', textTime),
    toolRow('card-marker', toolTime, 'Edit'),
  ];
  const view = render(<ChatMessagesPane {...paneProps(messages)} />);

  const tailRow = rowForTime(view.container, toolTime);
  assert.ok(tailRow, `premise: the tool tail must be drawn; DOM: ${view.container.innerHTML.slice(0, 800)}`);

  const timeSpan = timeSpanFor(tailRow, toolTime);
  assert.ok(
    timeSpan,
    `the tool card ending a turn must draw the timestamp; row DOM: ${tailRow?.innerHTML.slice(0, 800)}`,
  );

  // It is below the card: the card's own display text precedes the timestamp.
  const card = [...tailRow!.querySelectorAll<HTMLElement>('*')]
    .filter((element) => element.childElementCount === 0 && (element.textContent ?? '').includes('card-marker'))
    .pop();
  assert.ok(card, 'premise: the tool card’s display text must be in the row');
  assert.ok(
    (card!.compareDocumentPosition(timeSpan!) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0,
    `the timestamp must be rendered after the tool card, not above it; row DOM: ${tailRow?.innerHTML.slice(0, 800)}`,
  );

  // The bar is drawn solely because this row is the turn tail: the copy-hidden
  // tool has no other control to justify it.
  const bar = timeSpan!.parentElement;
  assert.ok(bar, 'premise: the timestamp must sit in a container');
  assert.ok(
    bar!.querySelectorAll('button').length === 0,
    `the grouped tool tail’s bar holds no copy control, so its presence is the widened gate; bar DOM: ${bar!.outerHTML.slice(0, 600)}`,
  );

  view.unmount();
});

/* ─── AC6 — the static export keeps the tail timestamp ───────────────────── */

test('the static export draws the turn-tail timestamp (and no mid-turn ones)', () => {
  const promptTime = T(30);
  const middleTime = T(31);
  const tailTime = T(32);
  const view = render(
    <TranscriptExportDocument
      messages={[
        promptRow('export prompt', promptTime),
        textRow('export middle', middleTime),
        textRow('export tail', tailTime),
      ]}
      createDiff={() => []}
      provider="claude"
      selectedProject={PROJECT}
    />,
  );

  const middleRow = rowForTime(view.container, middleTime);
  const tailRow = rowForTime(view.container, tailTime);
  assert.ok(middleRow, `premise: the export's middle row must be drawn; DOM: ${view.container.innerHTML.slice(0, 800)}`);
  assert.ok(tailRow, `premise: the export's tail row must be drawn; DOM: ${view.container.innerHTML.slice(0, 800)}`);

  assert.ok(
    timeSpanFor(middleRow, middleTime) === null,
    `the export must not draw a mid-turn timestamp; row DOM: ${middleRow?.innerHTML.slice(0, 500)}`,
  );
  assert.ok(
    timeSpanFor(tailRow, tailTime),
    `the export's turn tail must keep its timestamp; row DOM: ${tailRow?.innerHTML.slice(0, 500)}`,
  );

  view.unmount();
});
