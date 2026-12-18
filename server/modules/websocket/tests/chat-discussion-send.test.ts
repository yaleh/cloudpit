/**
 * Discussion lane over the WebSocket transport — the boundary criterion
 * (`gap-discussion-lane-send-path-wiring`).
 *
 * The transport-free criterion (`modules/discussions/tests/discussions-send-path.test.ts`)
 * proves the control service resolves a discussion's application session id.
 * This file closes the wire-level half: a real `chat.send` FRAME, handled by the
 * real gateway over the real control service, is accepted (no
 * `SESSION_NOT_FOUND` protocol_error), the run is keyed by the application id,
 * and the forked provider id never reaches a frame or the ordinary session list.
 *
 * The lane service, its durable store and the read-only policy are the shipped
 * ones. Only the fork seam is injected (the lane's own seam) and the provider
 * turn loop is a controlled executor that emits nothing — the reading is about
 * identity, not about a scripted model.
 */
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { closeConnection, initializeDatabase, sessionsDb, userDb } from '@/modules/database/index.js';
import {
  createDiscussionLaneService,
  createFileDiscussionRecordStore,
  createFileDiscussionStore,
  resolveDiscussionSessionIdentity,
  type DiscussionSourceSession,
} from '@/modules/discussions/index.js';
import { providerRegistry } from '@/modules/providers/index.js';
import { createChatControlService } from '@/modules/websocket/services/dispatch/chat-control.service.js';
import { chatRunRegistry } from '@/modules/websocket/services/dispatch/chat-run-registry.service.js';
import { handleChatConnection } from '@/modules/websocket/services/dispatch/chat-websocket.service.js';
import type { ProviderRuntimeGateway } from '@/modules/websocket/services/dispatch/chat-websocket.service.js';
import { connectedClients } from '@/modules/websocket/services/websocket-state.service.js';
import type { IProviderFork } from '@/shared/interfaces.js';
import type { AnyRecord, LLMProvider } from '@/shared/types.js';

const SOURCE_PROVIDER_SESSION_ID = '22222222-2222-4222-8222-222222222222';
const ROW_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ROW_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

type Fixture = {
  root: string;
  projectPath: string;
  sourceId: string;
  source: DiscussionSourceSession;
};

function claudeProjectDir(configDir: string, projectPath: string): string {
  return path.join(configDir, 'projects', projectPath.replace(/[^a-zA-Z0-9]/g, '-'));
}

function transcriptRow(uuid: string, parentUuid: string | null, type: 'user' | 'assistant', text: string): string {
  return JSON.stringify({
    type,
    uuid,
    parentUuid,
    sessionId: SOURCE_PROVIDER_SESSION_ID,
    timestamp: '2026-01-01T00:00:00.000Z',
    message: { role: type, content: text },
  });
}

function makeFixture(): Fixture {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-discussion-send-'));
  const configDir = path.join(root, 'claude-config');
  const projectPath = path.join(root, 'project');
  const projectDir = claudeProjectDir(configDir, projectPath);
  fs.mkdirSync(projectDir, { recursive: true });
  fs.mkdirSync(projectPath, { recursive: true });
  process.env.CLAUDE_CONFIG_DIR = configDir;
  const jsonlPath = path.join(projectDir, `${SOURCE_PROVIDER_SESSION_ID}.jsonl`);
  fs.writeFileSync(jsonlPath, [
    transcriptRow(ROW_A, null, 'user', 'question'),
    transcriptRow(ROW_B, ROW_A, 'assistant', 'answer'),
  ].join('\n') + '\n', 'utf8');
  return {
    root,
    projectPath,
    sourceId: 'ws-discussion-source',
    source: {
      sessionId: 'ws-discussion-source',
      provider: 'claude',
      providerSessionId: SOURCE_PROVIDER_SESSION_ID,
      jsonlPath,
      projectPath,
      model: 'default',
      effort: null,
      modelProviderId: null,
    },
  };
}

function resolveRealFork(): IProviderFork {
  const fork = (providerRegistry.resolveProvider('claude') as { fork?: IProviderFork }).fork;
  assert.ok(fork, 'the Claude provider must expose its fork capability');
  return fork;
}

type FakeSocket = EventEmitter & { readyState: number; frames: AnyRecord[]; send(data: string): void };

function createFakeSocket(): FakeSocket {
  const socket = new EventEmitter() as FakeSocket;
  socket.readyState = 1;
  socket.frames = [];
  socket.send = (data: string) => {
    socket.frames.push(JSON.parse(data) as AnyRecord);
  };
  return socket;
}

/** A runtime that completes immediately and emits nothing; this criterion reads identity. */
function createQuietRuntime(): ProviderRuntimeGateway {
  return {
    hasRuntime: () => true,
    run: async (_provider: LLMProvider, _command: string, _options: AnyRecord) => undefined,
    abort: async () => false,
    resolveToolApproval: () => undefined,
    getPendingApprovalsForSession: () => [],
  };
}

test('a chat.send frame addressed to a discussion app id is accepted and never leaks the fork id', async () => {
  const fixture = makeFixture();
  const previousDatabasePath = process.env.DATABASE_PATH;
  const directory = path.join(fixture.root, 'discussions');

  try {
    closeConnection();
    process.env.DATABASE_PATH = path.join(fixture.root, 'auth.db');
    await initializeDatabase();
    sessionsDb.createAppSession(fixture.sourceId, 'claude', fixture.projectPath, 'Source');
    const user = userDb.createUser('discussion-ws', 'hash');

    const lane = createDiscussionLaneService({
      fork: resolveRealFork(),
      resolveSourceSession: async (sessionId) => (sessionId === fixture.sourceId ? fixture.source : null),
      store: createFileDiscussionStore(path.join(directory, 'lane.json')),
      now: () => 1_800_000_000_000,
      newId: () => 'discussion-ws-id',
    });
    const created = await lane.createDiscussion({ sourceSessionId: fixture.sourceId, anchorId: ROW_B });
    createFileDiscussionRecordStore({ directory }).create({
      id: created.discussion.discussionId,
      sourceSessionId: created.discussion.sourceSessionId,
      anchorId: created.discussion.anchorMessageId,
      forkSessionId: created.discussion.discussionSessionId,
    });

    const control = createChatControlService({
      runtime: createQuietRuntime(),
      discussions: {
        resolve: (sessionId) => resolveDiscussionSessionIdentity(sessionId, { directory }),
        startOrResume: (discussionId) => lane.startOrResume(discussionId),
      },
    });

    const socket = createFakeSocket();
    handleChatConnection(
      socket as never,
      { user: { id: Number(user.id) } } as never,
      { runtime: createQuietRuntime(), control } as never,
    );
    const handleMessage = socket.listeners('message')[0] as unknown as (raw: unknown) => Promise<void>;

    await handleMessage(JSON.stringify({
      type: 'chat.send',
      sessionId: created.discussion.discussionSessionId,
      content: 'hello over the wire',
      // A discussion send may carry composer preferences; the server must not
      // forward them as the turn's tool policy.
      options: { permissionMode: 'bypassPermissions', toolsSettings: { allowedTools: ['Write'], disallowedTools: [], skipPermissions: true } },
    }));

    const protocolErrors = socket.frames.filter((frame) => frame.type === 'protocol_error');
    console.log(`discussion-ws frames=${JSON.stringify(socket.frames)}`);
    assert.deepEqual(protocolErrors, [], 'a discussion app id must not be answered with SESSION_NOT_FOUND');

    const run = chatRunRegistry.getRun(created.discussion.discussionSessionId);
    assert.equal(run?.appSessionId, created.discussion.discussionSessionId, 'the run is keyed by the app id');
    assert.equal(chatRunRegistry.getRun(created.discussion.forkedProviderSessionId), undefined, 'the fork is never a run identity');

    for (const frame of socket.frames) {
      assert.notEqual(
        (frame as { sessionId?: unknown }).sessionId,
        created.discussion.forkedProviderSessionId,
        'no frame may carry the forked provider id as its session identity',
      );
    }
    assert.equal(
      sessionsDb.getAllSessions().some((row) => row.session_id === created.discussion.forkedProviderSessionId),
      false,
      'the fork is not an ordinary session',
    );
  } finally {
    connectedClients.clear();
    chatRunRegistry.clearAll();
    closeConnection();
    if (previousDatabasePath === undefined) {
      delete process.env.DATABASE_PATH;
    } else {
      process.env.DATABASE_PATH = previousDatabasePath;
    }
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});
