/**
 * Discussion lane entry on a REAL provider transcript (AC-478 gap).
 *
 * `discussionLaneWiring.test.tsx` mounts the shipped tree but hands it a
 * hand-written row: it used to put `transcriptAnchorId` on an *assistant*
 * message. The real providers never do — Claude stamps `transcriptAnchorId` on
 * user input rows only, and the turn-ending assistant reply carries
 * `forkAnchorId` — so that wiring test was green while the product rendered no
 * discussion entry at all (measured `laneEntryVisible: false` by
 * `scripts/verify-discussion-lane-acceptance.mjs`).
 *
 * This criterion closes that gap by taking the row from the provider itself:
 *
 *   1. a fixture Claude JSONL transcript (one prompt, one answer) is read by the
 *      SHIPPED `ClaudeSessionsProvider.fetchHistory` — run in a `tsx`
 *      subprocess, because the server program's `@/` alias maps to `server/`
 *      and cannot be loaded into the Vite/vitest module graph;
 *   2. the provider's `NormalizedMessage[]` is converted by the SHIPPED
 *      `normalizedToChatMessages` (no hand-written `ChatMessage`);
 *   3. the SHIPPED `MessageComponent` renders it under a discussion-lane
 *      context, and the entry must appear on the assistant answer, anchored at
 *      the reply row's uuid.
 *
 * Negative control: point `discussionAnchorId` back at the assistant row's
 * `transcriptAnchorId` and this file reds — the real row has none, so the entry
 * disappears (recorded in the task body).
 *
 * Run:
 *   npx vitest run src/modules/discussions/tests/discussionLaneEntryRealProvider.test.tsx
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { fireEvent, render } from '@testing-library/react';
import i18next from 'i18next';
import React from 'react';
import { initReactI18next } from 'react-i18next';
import { afterAll, beforeAll, test, vi } from 'vitest';

import enChat from '@/modules/i18n/locales/en/chat.json';
import enCommon from '@/modules/i18n/locales/en/common.json';
import { MessageComponent } from '@/modules/chat';
import { normalizedToChatMessages } from '@/modules/chat-session';
import { DiscussionLaneContext } from '@/shared/context/DiscussionLaneContext';
import type { DiscussionLaneContextValue } from '@/shared/context/DiscussionLaneContext';
import type { ChatMessage, NormalizedMessage } from '@/shared/types';

const REPO_ROOT = process.cwd();
const SESSION_ID = 'real-provider-session';
const PROMPT_TEXT = 'first question';
const ANSWER_TEXT = 'first answer';

/**
 * Voice availability is the one double: it reads UI preferences (and the
 * transcription settings) to decide whether to draw a speak control, which is
 * not what this criterion is about. The transcript itself is real.
 */
vi.mock('@/modules/chat-support/hooks/useVoiceAvailable', () => ({ useVoiceAvailable: () => false }));

type HarnessOutput = {
  rows: Array<{ type: string; uuid: string }>;
  messages: NormalizedMessage[];
};

/**
 * The provider harness. Kept as source (not a committed file) so the criterion
 * owns exactly one artifact and the subprocess cannot drift from it: it builds
 * a throwaway database + JSONL, calls the real `fetchHistory`, and prints one
 * JSON line.
 */
const HARNESS_SOURCE = `
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';

import { closeConnection, initializeDatabase, sessionsDb } from '@/modules/database/index.js';
import { ClaudeSessionsProvider } from '@/modules/providers/list/claude/claude-sessions.provider.js';

const root = mkdtempSync(path.join(os.tmpdir(), 'discussion-lane-real-provider-'));
try {
  process.env.DATABASE_PATH = path.join(root, 'auth.db');
  await initializeDatabase();
  const sessionId = ${JSON.stringify(SESSION_ID)};
  const projectDir = path.join(root, 'project');
  const transcriptPath = path.join(root, \`\${sessionId}.jsonl\`);
  const timestamp = new Date().toISOString();
  const rows = [
    {
      type: 'user',
      uuid: randomUUID(),
      sessionId,
      cwd: projectDir,
      timestamp,
      message: { role: 'user', content: [{ type: 'text', text: ${JSON.stringify(PROMPT_TEXT)} }] },
    },
    {
      type: 'assistant',
      uuid: randomUUID(),
      sessionId,
      cwd: projectDir,
      timestamp,
      message: {
        role: 'assistant',
        model: 'claude-sonnet-5-5',
        content: [{ type: 'text', text: ${JSON.stringify(ANSWER_TEXT)} }],
      },
    },
  ];
  writeFileSync(transcriptPath, \`\${rows.map((row) => JSON.stringify(row)).join('\\n')}\\n\`);
  sessionsDb.createSession(sessionId, 'claude', projectDir, 'fixture', timestamp, timestamp, transcriptPath);
  const history = await new ClaudeSessionsProvider().fetchHistory(sessionId, { providerSessionId: sessionId });
  process.stdout.write(\`\${JSON.stringify({ rows, messages: history.messages })}\\n\`);
} finally {
  await closeConnection();
  rmSync(root, { recursive: true, force: true });
}
`;

/** The last JSON line the harness printed (tsx may add nothing, but be strict about shape). */
function readHarnessOutput(stdout: string): HarnessOutput {
  const lines = stdout.split('\n').map((line) => line.trim()).filter((line) => line.startsWith('{'));
  assert.ok(lines.length > 0, `the provider harness printed no JSON; stdout: ${stdout.slice(-2000)}`);
  return JSON.parse(lines[lines.length - 1]) as HarnessOutput;
}

let harness: HarnessOutput;
let harnessDir: string;

beforeAll(() => {
  harnessDir = mkdtempSync(path.join(os.tmpdir(), 'discussion-lane-real-provider-run-'));
  const harnessPath = path.join(harnessDir, 'harness.mts');
  writeFileSync(harnessPath, HARNESS_SOURCE);

  const result = spawnSync(
    path.join(REPO_ROOT, 'node_modules', '.bin', 'tsx'),
    ['--tsconfig', path.join(REPO_ROOT, 'server', 'tsconfig.json'), harnessPath],
    { encoding: 'utf8', timeout: 300_000, maxBuffer: 64 * 1024 * 1024 },
  );
  if (result.error) throw result.error;
  assert.equal(
    result.status,
    0,
    `the provider harness exited ${String(result.status)}; stderr: ${String(result.stderr).slice(-4000)}`,
  );
  harness = readHarnessOutput(String(result.stdout));
}, 300_000);

afterAll(() => {
  rmSync(harnessDir, { recursive: true, force: true });
});

await i18next.use(initReactI18next).init({
  lng: 'en',
  fallbackLng: 'en',
  ns: ['common', 'chat'],
  defaultNS: 'common',
  resources: { en: { common: enCommon, chat: enChat } },
  interpolation: { escapeValue: false },
  react: { useSuspense: false },
});

if (typeof globalThis.ResizeObserver !== 'function') {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
}
Element.prototype.scrollIntoView = () => {};

/** The transcript row uuids the fixture rows were written under. */
function rowUuid(type: 'user' | 'assistant'): string {
  const row = harness.rows.find((entry) => entry.type === type);
  assert.ok(row, `the fixture transcript must contain a ${type} row`);
  return row.uuid;
}

test('the real provider stamps the assistant reply with forkAnchorId and no transcriptAnchorId', () => {
  assert.equal(harness.messages.length, 2, 'the fixture transcript normalizes into the prompt and the answer');

  const prompt = harness.messages.find((message) => message.role === 'user');
  const answer = harness.messages.find((message) => message.role === 'assistant');
  assert.ok(prompt && answer, 'both the prompt and the answer must normalize');

  // The user row is the only one carrying `transcriptAnchorId`; this is the
  // half of the contract the wiring test already used, kept non-vacuous here.
  assert.equal(prompt.transcriptAnchorId, rowUuid('user'), 'the user row carries its own transcript row id');
  assert.equal(prompt.forkAnchorId, undefined, 'a user row is not a reply and carries no fork anchor');

  // The assistant row carries the reply anchor and NOT the user-input one.
  assert.equal(answer.forkAnchorId, rowUuid('assistant'), 'the turn-ending reply carries its row id as the fork anchor');
  assert.equal(
    answer.transcriptAnchorId,
    undefined,
    'a real provider never stamps transcriptAnchorId on an assistant row — that field is the user input row\'s',
  );
});

test('the real MessageComponent renders the discussion entry on that reply, anchored at its uuid', async () => {
  const chatMessages: ChatMessage[] = normalizedToChatMessages(harness.messages);
  const assistantRow = chatMessages.find((message) => message.type === 'assistant');
  const userRow = chatMessages.find((message) => message.type === 'user') ?? null;
  assert.ok(assistantRow, 'the real conversion must produce an assistant row');

  // The conversion must not move the anchor to another field: the renderer reads
  // `forkAnchorId`, so that is what the ChatMessage has to carry.
  assert.equal(assistantRow.forkAnchorId, rowUuid('assistant'));
  assert.equal(assistantRow.transcriptAnchorId, undefined);

  const anchors: string[] = [];
  const lane: DiscussionLaneContextValue = {
    sourceSessionId: SESSION_ID,
    discussions: [],
    busy: false,
    currentDiscussion: null,
    workspaceReadOnly: false,
    startDiscussion: async (input) => {
      anchors.push(input.anchorId);
      return {
        id: 'discussion-real',
        sessionId: 'discussion-session-real',
        sourceSessionId: SESSION_ID,
        anchorId: input.anchorId,
        readOnly: true,
        lifecycle: 'active',
        sidebarVisible: false,
        createdAt: '2026-11-30T00:00:00.000Z',
      };
    },
    openDiscussion: async () => undefined,
    returnDiscussion: async () => undefined,
    refresh: async () => undefined,
  };

  const view = render(
    <DiscussionLaneContext.Provider value={lane}>
      <MessageComponent
        message={assistantRow}
        prevMessage={userRow}
        createDiff={() => []}
        provider="claude"
      />
    </DiscussionLaneContext.Provider>,
  );

  const entry = view.container.querySelector<HTMLButtonElement>('button[data-action="start-discussion"]');
  assert.ok(
    entry,
    `the assistant answer must offer the discussion entry; DOM: ${view.container.innerHTML.slice(0, 2000)}`,
  );

  fireEvent.click(entry);
  assert.deepEqual(
    anchors,
    [rowUuid('assistant')],
    'the entry must start the discussion at the reply row\'s own uuid',
  );
  assert.notEqual(anchors[0], rowUuid('user'), 'the entry must not anchor at the user input row');
});
