/**
 * MU-06 criterion (b): the proxy / file / terminal / port-forward / implicit-launch
 * surfaces reach the same shared-instance decision table as REST and MCP.
 *
 * Readings, one leg each:
 *   (a) the contract decisions: a Reader may browse files (`files.read`), and is
 *       REFUSED `files.write`, `proxy.request`, `terminal.create`,
 *       `port-forward.open` and `agents.launch`; Writer and Owner keep them;
 *   (b) the real file-tree router: Reader GET browses, Reader POST is 403 with the
 *       write service NOT called; Writer POST reaches the service exactly once;
 *   (c) the real remote-access router: Reader POST /connect is 403 and the tunnel
 *       service is not called; Writer's call reaches it;
 *   (d) the real browser-use router: Reader is refused before the runtime service;
 *   (e) terminal / port-forward / implicit launch through the SAME middleware over a
 *       spy handler: Reader 403 + zero side effects, Writer 200 + one;
 *   (f) an unclassified operation is 403 for Owner too (default deny);
 *   (g) every decision records actor/role/capability/target/result;
 *   (h) single-user mode (SHARED_INSTANCE off) is a pass-through.
 */

import assert from 'node:assert/strict';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import test from 'node:test';

import express, { type Request, type RequestHandler, type Response } from 'express';

import { createFileTreeRouter } from '@/modules/file-tree/index.js';
import { createRemoteAccessRouter } from '@/modules/cloud/index.js';
import type { RemoteAccessService } from '@/modules/cloud/index.js';
// oxlint-disable-next-line boundaries/dependencies -- the browser-use barrel may not export the router: evaluating it pulls the provider graph and the CLI's CJS fixture cannot load @openai/codex-sdk (mcp-server-names.ts documents the same constraint).
import browserUseRoutes from '@/modules/browser-use/browser-use.routes.js';
import type { FileTreeServices } from '@/shared/types.js';

import { authorize } from '../shared-instance/gate.js';
import type { Principal } from '../shared-instance/contract.js';
import type { EntryAuditRecord } from '../shared-instance/entry-gate.js';
import { createSurfaceGate } from '../shared-instance/entry-gate.js';

const READER: Principal = { userId: 'u-reader', role: 'reader', authMethod: 'token', tokenId: 't-reader' };
const WRITER: Principal = { userId: 'u-writer', role: 'writer', authMethod: 'token', tokenId: 't-writer' };
const OWNER: Principal = { userId: 'u-owner', role: 'owner', authMethod: 'token', tokenId: 't-owner' };

const FILE_READ = 'files.read';
const FILE_WRITE = 'files.write';
const PROXY = 'proxy.request';
const TERMINAL = 'terminal.create';
const PORT_FORWARD = 'port-forward.open';
const IMPLICIT_LAUNCH = 'agents.launch';

function principalForRole(role: string | undefined): Principal {
  if (role === 'reader') return READER;
  if (role === 'writer') return WRITER;
  if (role === 'owner') return OWNER;
  return { userId: 'u-anonymous', role: 'reader', authMethod: 'anonymous' };
}

/** Attaches the shared-instance principal MU-04's middleware would attach. */
const attachPrincipal: RequestHandler = (request: Request, _response: Response, next) => {
  const role = request.headers['x-test-role'];
  (request as Request & { sharedInstancePrincipal?: Principal }).sharedInstancePrincipal = principalForRole(
    typeof role === 'string' ? role : undefined,
  );
  next();
};

async function withServer(build: (app: express.Express) => void, run: (baseUrl: string) => Promise<void>): Promise<void> {
  const app = express();
  app.use(express.json());
  app.use(attachPrincipal);
  build(app);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const { port } = server.address() as AddressInfo;
    await run(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
}

function withSharedInstance<T>(run: () => Promise<T>): Promise<T> {
  const previous = process.env.SHARED_INSTANCE;
  process.env.SHARED_INSTANCE = '1';
  return run().finally(() => {
    if (previous === undefined) delete process.env.SHARED_INSTANCE;
    else process.env.SHARED_INSTANCE = previous;
  });
}

function createFakeServices(counters: { browse: number; create: number }): FileTreeServices {
  const unexpected = async (): Promise<never> => {
    throw new Error('Unexpected File Tree service call');
  };
  return {
    browseWorkspace: async () => {
      counters.browse += 1;
      return { path: '/workspace', suggestions: [] };
    },
    createWorkspaceFolder: async (path: string) => {
      counters.create += 1;
      return { success: true as const, path };
    },
    readTextFile: unexpected,
    openFile: unexpected,
    saveTextFile: unexpected,
    listProjectDirectory: unexpected,
    listProjectFileIndex: unexpected,
    listProjectSearchIndex: unexpected,
    createEntry: unexpected,
    renameEntry: unexpected,
    deleteEntry: unexpected,
    storeUploadedFiles: unexpected,
  };
}

test('the contract decisions deny every Reader write/exec and keep Writer/Owner', () => {
  const reader = (operation: string) => authorize(READER, { operation }).allowed;
  const writer = (operation: string) => authorize(WRITER, { operation }).allowed;
  const owner = (operation: string) => authorize(OWNER, { operation }).allowed;

  assert.equal(reader(FILE_READ), true, 'Reader may browse files');
  for (const operation of [FILE_WRITE, PROXY, TERMINAL, PORT_FORWARD, IMPLICIT_LAUNCH]) {
    assert.equal(reader(operation), false, `Reader must be denied ${operation}`);
    assert.equal(writer(operation), true, `Writer must keep ${operation}`);
    assert.equal(owner(operation), true, `Owner must keep ${operation}`);
  }

  const unclassified = authorize(OWNER, { operation: 'files.copy' });
  assert.equal(unclassified.allowed, false);
  assert.equal(unclassified.reason, 'unknown-operation');
});

test('file-tree: Reader browses, Reader writes are refused without side effects, Writer writes', async () => {
  await withSharedInstance(async () => {
    const counters = { browse: 0, create: 0 };
    await withServer(
      (app) =>
        app.use(
          '/api/file-tree',
          createFileTreeRouter(createFakeServices(counters), (_req, _res, next) => next(), { maximumFileSizeMegabytes: 1, maximumFileCount: 1 }, { error: () => undefined }),
        ),
      async (baseUrl) => {
        const read = await fetch(`${baseUrl}/api/file-tree/browse-filesystem`, { headers: { 'x-test-role': 'reader' } });
        assert.equal(read.status, 200);
        assert.equal(counters.browse, 1);

        const denied = await fetch(`${baseUrl}/api/file-tree/create-folder`, {
          method: 'POST',
          headers: { 'x-test-role': 'reader', 'content-type': 'application/json' },
          body: JSON.stringify({ path: '/workspace/new' }),
        });
        assert.equal(denied.status, 403);
        const body = (await denied.json()) as { error?: { code?: string } };
        assert.equal(body.error?.code, 'SHARED_INSTANCE_FORBIDDEN');
        assert.equal(counters.create, 0, 'a refused write must not reach the write service');

        const allowed = await fetch(`${baseUrl}/api/file-tree/create-folder`, {
          method: 'POST',
          headers: { 'x-test-role': 'writer', 'content-type': 'application/json' },
          body: JSON.stringify({ path: '/workspace/new' }),
        });
        assert.equal(allowed.status, 200);
        assert.equal(counters.create, 1);
      },
    );
  });
});

test('remote-access/proxy: Reader is refused before the tunnel service, Writer passes', async () => {
  await withSharedInstance(async () => {
    const counters = { connect: 0 };
    const service = {
      start: async () => undefined,
      status: async () => ({ status: 'disconnected' }),
      connect: async () => {
        counters.connect += 1;
        return { userCode: 'X', verificationUri: 'https://example.test' };
      },
      poll: async () => ({ status: 'disconnected' }),
      disconnect: async () => ({ status: 'disconnected' }),
      readCredentials: async () => null,
      config: async () => ({ hubUrl: 'https://hub.test', hubOrigin: 'https://hub.test', source: 'default', editable: true }),
      setHubUrl: async () => ({ hubUrl: 'https://hub.test', hubOrigin: 'https://hub.test', source: 'saved', editable: true }),
    } as unknown as RemoteAccessService;
    await withServer(
      (app) => app.use('/api/remote-access', createRemoteAccessRouter(service)),
      async (baseUrl) => {
        const denied = await fetch(`${baseUrl}/api/remote-access/connect`, {
          method: 'POST',
          headers: { 'x-test-role': 'reader' },
        });
        assert.equal(denied.status, 403);
        assert.equal(counters.connect, 0, 'a refused connect must not open a tunnel');

        const allowed = await fetch(`${baseUrl}/api/remote-access/connect`, {
          method: 'POST',
          headers: { 'x-test-role': 'writer' },
        });
        assert.equal(allowed.status, 200);
        assert.equal(counters.connect, 1);
      },
    );
  });
});

test('browser-use: Reader is refused before the runtime service', async () => {
  await withSharedInstance(async () => {
    await withServer(
      (app) => app.use('/api/browser-use', browserUseRoutes),
      async (baseUrl) => {
        const denied = await fetch(`${baseUrl}/api/browser-use/runtime/install`, {
          method: 'POST',
          headers: { 'x-test-role': 'reader' },
        });
        assert.equal(denied.status, 403);
        const writer = await fetch(`${baseUrl}/api/browser-use/status`, { headers: { 'x-test-role': 'writer' } });
        assert.notEqual(writer.status, 403, 'Writer must not be refused by the shared-instance gate');
      },
    );
  });
});

test('terminal, port-forward and implicit launch deny Reader before the spy handler runs', async () => {
  const operations = [TERMINAL, PORT_FORWARD, IMPLICIT_LAUNCH];
  const counters = new Map<string, number>(operations.map((operation) => [operation, 0]));
  const records: EntryAuditRecord[] = [];
  const classify = (request: Request): { operation: string; operationClass: 'write' } | null => {
    const operation = request.headers['x-test-op'];
    return typeof operation === 'string' && operation.length > 0 ? { operation, operationClass: 'write' } : null;
  };
  const gate = createSurfaceGate(classify, {
    enabled: () => true,
    resolvePrincipal: (request) => (request as Request & { sharedInstancePrincipal?: Principal }).sharedInstancePrincipal ?? null,
    audit: (record) => records.push(record),
  });

  await withServer(
    (app) => {
      app.use(gate);
      for (const operation of operations) {
        app.post(`/${operation}`, (_request, response) => {
          counters.set(operation, (counters.get(operation) ?? 0) + 1);
          response.json({ ok: true });
        });
      }
      // An unclassified entry: the classifier returns null, so the operation is unknown.
      app.post('/unclassified', (_request, response) => response.json({ ok: true }));
    },
    async (baseUrl) => {
      for (const operation of operations) {
        const denied = await fetch(`${baseUrl}/${operation}`, {
          method: 'POST',
          headers: { 'x-test-role': 'reader', 'x-test-op': operation },
        });
        assert.equal(denied.status, 403, `Reader must be denied ${operation}`);
        assert.equal(counters.get(operation), 0, `${operation} must not run for a Reader`);

        const allowed = await fetch(`${baseUrl}/${operation}`, {
          method: 'POST',
          headers: { 'x-test-role': 'writer', 'x-test-op': operation },
        });
        assert.equal(allowed.status, 200, `Writer must keep ${operation}`);
        assert.equal(counters.get(operation), 1);
      }

      const unclassified = await fetch(`${baseUrl}/unclassified`, {
        method: 'POST',
        headers: { 'x-test-role': 'owner' },
      });
      assert.equal(unclassified.status, 403, 'an unclassified entry is denied for Owner too');
    },
  );

  const readerRecord = records.find((record) => record.operation === TERMINAL && record.actor.userId === READER.userId);
  assert.ok(readerRecord, 'the Reader decision must be recorded');
  assert.deepEqual(
    {
      surface: readerRecord.surface,
      role: readerRecord.role,
      capability: readerRecord.capability,
      result: readerRecord.result,
      target: readerRecord.target,
    },
    { surface: 'terminal', role: 'reader', capability: 'session.write', result: 'deny', target: 'POST /terminal.create' },
  );
  assert.ok(records.some((record) => record.operation === null && record.result === 'deny' && record.role === 'owner'));
});

test('single-user mode leaves every surface untouched', async () => {
  const previous = process.env.SHARED_INSTANCE;
  // ADR-008: the UNSET default is multi-user, so the escape hatch is explicit.
  process.env.SHARED_INSTANCE = '0';
  let writes = 0;
  try {
    const gate = createSurfaceGate(() => ({ operation: FILE_WRITE }), {
      enabled: () => false,
      resolvePrincipal: () => null,
    });
    await withServer(
      (app) => {
        app.use(gate);
        app.post('/write', (_request, response) => {
          writes += 1;
          response.json({ ok: true });
        });
      },
      async (baseUrl) => {
        const response = await fetch(`${baseUrl}/write`, { method: 'POST', headers: { 'x-test-role': 'reader' } });
        assert.equal(response.status, 200);
        assert.equal(writes, 1);
      },
    );
  } finally {
    if (previous === undefined) delete process.env.SHARED_INSTANCE;
    else process.env.SHARED_INSTANCE = previous;
  }
});
