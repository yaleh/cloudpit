/**
 * AC (MU-09, GOAL-067): REST, WebSocket and MCP approval decisions all reach
 * ONE shared ledger, attributed to a Principal, with no bypass.
 *
 * Each surface is driven through its REAL adapter:
 *
 *   · REST — the provider router's `POST /:provider/approvals/:requestId/decision`;
 *   · WebSocket — `handleChatConnection` with a `chat.permission-response` frame;
 *   · MCP — `approval_answer`'s `buildApprovalAnswer` over a control seam.
 *
 * A Writer's decision lands as a row on each surface; a Reader is refused
 * before the business layer is reached and the row records `denied`; the export
 * carries no request payload or secret.
 */

import assert from 'node:assert/strict';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { EventEmitter } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';

import express, { type NextFunction, type Request, type Response } from 'express';

const tempDirectory = await mkdtemp(path.join(os.tmpdir(), 'shared-instance-audit-'));
process.env.DATABASE_PATH = path.join(tempDirectory, 'auth.db');
process.env.SHARED_INSTANCE = '1';

const { closeConnection, initializeDatabase, userDb } = await import('@/modules/database/index.js');
await initializeDatabase();

const { approvalLedger } = await import('@/modules/auth/shared-instance/approval-ledger.js');
const providerRouter = (await import('@/modules/providers/provider.routes.js')).default;
const { handleChatConnection } = await import('@/modules/websocket/services/dispatch/chat-websocket.service.js');
const { buildApprovalAnswer } = await import('@/modules/mcp-gateway/tools/approvals/mcp-approvals.js');
const { installProviderRegistryPort } = await import('@/shared/ports/provider-registry.port.js');
const { connectedClients } = await import('@/modules/websocket/services/websocket-state.service.js');
const { AppError } = await import('@/shared/utils.js');

const writer = userDb.createAccount({ username: 'writer', passwordHash: 'hash', role: 'writer' });
const reader = userDb.createAccount({ username: 'reader', passwordHash: 'hash', role: 'reader' });

const restDecisions = new Map<string, unknown>();
const restResolveCalls: string[] = [];
const fakeProvider = {
  id: 'claude',
  runtime: {
    permissions: {
      resolve(requestId: string, decision: unknown, decidedBy: string | null) {
        restResolveCalls.push(requestId);
        restDecisions.set(requestId, { decision, decidedBy });
      },
      readApprovalDecision(requestId: string) {
        return restDecisions.get(requestId) ?? null;
      },
      listPending() {
        return [];
      },
      classifyMissingApproval() {
        return 'never_issued';
      },
    },
  },
};
installProviderRegistryPort({
  listProviders: () => [fakeProvider as never],
  resolveProvider: () => fakeProvider as never,
});

const wsDecisions = new Map<string, unknown>();
const wsResolveCalls: string[] = [];

function createFakeSocket() {
  const socket = new EventEmitter() as EventEmitter & {
    readyState: number;
    frames: Array<Record<string, unknown>>;
    send: (data: string) => void;
  };
  socket.readyState = 1;
  socket.frames = [];
  socket.send = (data: string) => socket.frames.push(JSON.parse(data) as Record<string, unknown>);
  return socket;
}

async function withRestServer(actorId: number, run: (baseUrl: string) => Promise<void>): Promise<void> {
  const app = express();
  app.use(express.json());
  app.use((req: Request, _res: Response, next: NextFunction) => {
    (req as Request & { user?: { id: number } }).user = { id: actorId };
    next();
  });
  app.use('/api/providers', providerRouter);
  app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (error instanceof AppError) {
      res.status(error.statusCode).json({ code: error.code });
      return;
    }
    res.status(500).json({ code: 'INTERNAL_ERROR' });
  });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    await run(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
}

async function withWebSocket(actorId: number, run: (socket: ReturnType<typeof createFakeSocket>) => Promise<void>): Promise<void> {
  const runtime = {
    hasRuntime: () => true,
    readApprovalDecision: (requestId: string) => wsDecisions.get(requestId) ?? null,
    resolveToolApproval: (requestId: string, decision: unknown) => {
      wsResolveCalls.push(requestId);
      wsDecisions.set(requestId, decision);
    },
  };
  const socket = createFakeSocket();
  handleChatConnection(socket as never, { user: { id: actorId } } as never, { runtime: runtime as never });
  try {
    await run(socket);
  } finally {
    connectedClients.clear();
  }
}

const settle = () => new Promise((resolve) => { setTimeout(resolve, 30); });

after(async () => {
  connectedClients.clear();
  closeConnection();
  delete process.env.SHARED_INSTANCE;
  await rm(tempDirectory, { recursive: true, force: true });
});

test('a Writer approval over REST lands in the ledger with its Principal', async () => {
  await withRestServer(writer.id, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/providers/claude/approvals/req-rest/decision`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ allow: true }),
    });
    assert.equal(response.status, 200);
    assert.equal((await response.json() as { data: { status: string } }).data.status, 'applied');
  });

  assert.deepEqual(restResolveCalls, ['req-rest']);
  const [entry] = approvalLedger.query({ target: 'req-rest' });
  assert.ok(entry);
  assert.equal(entry.surface, 'rest');
  assert.equal(entry.actorUserId, String(writer.id));
  assert.equal(entry.actorRole, 'writer');
  assert.equal(entry.decision, 'allow');
  assert.equal(entry.result, 'applied');
});

test('a Writer approval over WebSocket lands in the same ledger', async () => {
  await withWebSocket(writer.id, async (socket) => {
    socket.emit('message', JSON.stringify({ type: 'chat.permission-response', requestId: 'req-ws', allow: true }));
    await settle();
  });

  assert.deepEqual(wsResolveCalls, ['req-ws']);
  const [entry] = approvalLedger.query({ target: 'req-ws' });
  assert.ok(entry);
  assert.equal(entry.surface, 'ws');
  assert.equal(entry.actorRole, 'writer');
  assert.equal(entry.operation, 'approvals.decide.ws');
});

test('a Writer approval over MCP lands in the same ledger', async () => {
  const controlCalls: string[] = [];
  const control = {
    answerApproval: async (_caller: unknown, input: { requestId: string }) => {
      controlCalls.push(input.requestId);
      return { ok: true, requestId: input.requestId };
    },
  };

  const result = await buildApprovalAnswer(
    { requestId: 'req-mcp', allow: true },
    { principal: { userId: writer.id, tokenId: 1, clientId: null, scopes: [] } as never },
    { control: control as never, now: () => Date.now() },
  );

  assert.equal(result.ok, true);
  assert.deepEqual(controlCalls, ['req-mcp']);
  const [entry] = approvalLedger.query({ target: 'req-mcp' });
  assert.ok(entry);
  assert.equal(entry.surface, 'mcp');
  assert.equal(entry.actorRole, 'writer');
  assert.equal(entry.operation, 'approvals.decide.mcp');
});

test('a Reader is refused on every surface before the business layer runs', async () => {
  await withRestServer(reader.id, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/providers/claude/approvals/req-rest-reader/decision`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ allow: true }),
    });
    assert.equal(response.status, 403);
  });
  await withWebSocket(reader.id, async (socket) => {
    socket.emit('message', JSON.stringify({ type: 'chat.permission-response', requestId: 'req-ws-reader', allow: true }));
    await settle();
  });
  await assert.rejects(
    () => buildApprovalAnswer(
      { requestId: 'req-mcp-reader', allow: true },
      { principal: { userId: reader.id, tokenId: 2, clientId: null, scopes: [] } as never },
      { control: { answerApproval: async () => ({ ok: true, requestId: 'req-mcp-reader' }) } as never, now: () => Date.now() },
    ),
    /not allowed/,
  );

  assert.equal(restResolveCalls.includes('req-rest-reader'), false);
  assert.equal(wsResolveCalls.includes('req-ws-reader'), false);
  for (const target of ['req-rest-reader', 'req-ws-reader', 'req-mcp-reader']) {
    const [entry] = approvalLedger.query({ target });
    assert.ok(entry, `${target}: a refused decision must still be recorded`);
    assert.equal(entry.actorRole, 'reader');
    assert.equal(entry.result, 'denied');
    assert.equal(entry.reason, 'reader-not-whitelisted');
  }
});

test('the ledger export names no payload or secret', () => {
  const exported = JSON.stringify(approvalLedger.exportLedger());
  assert.equal(exported.includes('approval-input-secret'), false);
  assert.equal(exported.includes('req-'), true, 'the target id is the auditable trace');
  assert.equal(exported.includes('"entries"'), true);
});
