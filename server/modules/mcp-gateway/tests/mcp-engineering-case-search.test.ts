/**
 * GOAL-073 — `engineering_case_search` through the REAL `/mcp` mount.
 *
 * The mount is the production transport with an injected principal seam (the same
 * seam the annotation criteria use): the real audited wrapper, the real read-tool
 * registrar and the real shared-instance role gate are in the path, and the source
 * under the tool is a real `createEngineeringCaseIndex` over a temp data root — so
 * the query the tool runs is `queryEngineeringCases`, not a test copy.
 *
 * Legs, one reading each:
 *   (a) every declared filter (text exact/prefix/substring, kind, status, task,
 *       goal, commit prefix, sourceRevision, sourceKind, exact source address)
 *       narrows to the expected case;
 *   (b) each hit carries the stored source/evidence references and the CURRENT
 *       availability of every source, and a verified case whose source read failed
 *       is `unverified` with a reason — fail-closed, never a manufactured verified;
 *   (c) ordering is stable across calls, and a page reports its full total and
 *       whether `limit` truncated it;
 *   (d) a bad mode/kind/status/limit is the wire `INVALID_ARGUMENT` envelope;
 *   (e) a Reader and a Writer principal may run the same search, and the call
 *       mutates nothing — the case file is byte-identical afterwards and no hit
 *       carries transcript-shaped keys.
 */
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';

import express from 'express';
import type { RequestHandler } from 'express';

import type { EngineeringCaseDraft } from '@/modules/observation/index.js';

import type { McpReadToolDeps } from '../index.js';

process.env.JWT_SECRET = 'mcp-engineering-case-search-test';
delete process.env.VITE_IS_PLATFORM;
const dataDirectory = mkdtempSync(path.join(tmpdir(), 'mcp-engineering-case-'));
process.env.DATABASE_PATH = path.join(dataDirectory, 'audit.db');

const { closeConnection, initializeDatabase } = await import('@/modules/database/index.js');
await initializeDatabase();
const { createEngineeringCaseIndex } = await import('@/modules/observation/index.js');
// oxlint-disable-next-line boundaries/dependencies -- the auth barrel publishes no authorizer; driving the SHIPPED gate is the point.
const { createMcpToolAuthorizer } = await import('../../auth/shared-instance/mcp-gate.js');
const { MCP_GATEWAY_PATH, mountMcpGateway } = await import('../index.js');

const BASE = Date.parse('2026-12-01T00:00:00.000Z');
const MCP_ACCEPT = 'application/json, text/event-stream';

/** The three drafts plus the per-source read outcome the index records. */
type Draft = EngineeringCaseDraft & { readable: boolean };

/** Three cases whose filters and ordering are hand-derivable; C's source read fails. */
const DRAFTS: Draft[] = [
  {
    kind: 'verified_solution', title: 'Login race fix', state: 'verified',
    summary: { taskId: 'task-alpha', goalId: 'GOAL-073', note: 'stream ordering' },
    sourceRefs: [{ kind: 'quay-task', ref: 'task-alpha', revision: 'rev-a' }],
    evidenceRefs: [{ kind: 'commit', ref: 'abc1234' }],
    sourceRevision: 'rev-a', sourceFingerprint: 'fp-a', observedAt: BASE, readable: true,
  },
  {
    kind: 'failed_experiment', title: 'Cache experiment', state: 'candidate',
    summary: { goalId: 'GOAL-073', note: 'cache miss' },
    sourceRefs: [{ kind: 'commit', ref: 'def5678', revision: 'rev-b' }],
    evidenceRefs: [], sourceRevision: 'rev-b', sourceFingerprint: 'fp-b', observedAt: BASE, readable: true,
  },
  {
    kind: 'engineering_decision', title: 'Read surface decision', state: 'verified',
    summary: { goalId: 'GOAL-077', note: 'source unreadable' },
    sourceRefs: [{ kind: 'knowledge-fact', ref: 'inventory:op-1', revision: 'rev-c' }],
    evidenceRefs: [{ kind: 'test', ref: 'test-1' }],
    sourceRevision: 'rev-c', sourceFingerprint: 'fp-c', observedAt: BASE, readable: false,
  },
];

const index = createEngineeringCaseIndex({ directory: path.join(dataDirectory, 'cases'), now: () => BASE });
const key = DRAFTS.map(({ readable, ...draft }) => {
  const outcome = index.ingestDraft(draft, { readable });
  assert.equal(outcome.readError, null, `fixture ingest failed for ${draft.title}`);
  assert.ok(outcome.caseKey !== null);
  return outcome.caseKey;
});
const [KEY_A, KEY_B, KEY_C] = key;

const authorize: RequestHandler = (req, res, next) => {
  const userId = Number(req.headers['x-test-user'] ?? 1);
  res.locals.mcpPrincipal = { userId, tokenId: userId, clientId: null, scopes: ['cloudcli:read'] };
  next();
};

const app = express();
app.use(express.json());
mountMcpGateway(app, {
  env: { MCP_ENABLED: '1' },
  authorize,
  readTools: { engineeringCases: { cases: index } } as unknown as McpReadToolDeps,
  sharedInstance: createMcpToolAuthorizer({
    enabled: () => true,
    resolveRole: (userId) => (userId === '1' ? 'reader' : 'writer'),
  }),
});
const server = app.listen(0, '127.0.0.1');
await once(server, 'listening');
const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
after(() => {
  server.close();
  closeConnection();
  rmSync(dataDirectory, { recursive: true, force: true });
});

type Exchange = { status: number; json: Record<string, unknown> | null };

/** One real JSON-RPC exchange over node:http (undici can refuse the port `listen(0)` picks). */
function callTool(args: Record<string, unknown>, userId = 1): Promise<Exchange> {
  const payload = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'engineering_case_search', arguments: args } });
  const headers = {
    'content-type': 'application/json', 'content-length': String(Buffer.byteLength(payload)),
    accept: MCP_ACCEPT, 'x-test-user': String(userId),
  };
  return new Promise<Exchange>((resolve, reject) => {
    const req = http.request({ hostname: '127.0.0.1', port: new URL(baseUrl).port, path: MCP_GATEWAY_PATH, method: 'POST', headers }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk: string) => { body += chunk; });
      res.on('end', () => {
        const text = (res.headers['content-type'] ?? '').includes('text/event-stream')
          ? (body.split('\n').find((line) => line.startsWith('data:')) ?? '').slice('data:'.length).trim()
          : body;
        try { resolve({ status: res.statusCode ?? 0, json: JSON.parse(text) }); } catch { resolve({ status: res.statusCode ?? 0, json: null }); }
      });
    });
    req.on('error', reject);
    req.write(payload);
    req.end();
  });
}

type Payload = {
  total: number; returned: number; truncated: boolean;
  cases: Array<{ caseKey: string; state: string; verification: string; verificationReason: string | null; sourceRefs: unknown[]; evidenceRefs: unknown[]; sourceAvailability: Array<{ availability: string }> }>;
};

function structured(exchange: Exchange): Payload {
  const result = exchange.json?.result as { isError?: boolean; structuredContent?: Payload };
  assert.notEqual(result?.isError, true, `expected a success result, got ${JSON.stringify(exchange.json)}`);
  return result.structuredContent as Payload;
}

test('(a) every declared filter narrows to the expected case', async () => {
  const arms: Array<[Record<string, unknown>, string[]]> = [
    [{ text: 'Login race fix', mode: 'exact' }, [KEY_A]],
    [{ text: 'Login', mode: 'prefix' }, [KEY_A]],
    [{ text: 'race', mode: 'substring' }, [KEY_A]],
    [{ kind: 'failed_experiment' }, [KEY_B]],
    [{ status: 'candidate' }, [KEY_B]],
    [{ task: 'task-alpha' }, [KEY_A]],
    [{ goal: 'GOAL-073' }, [KEY_A, KEY_B]],
    [{ commit: 'def5' }, [KEY_B]],
    [{ sourceRevision: 'rev-a' }, [KEY_A]],
    [{ sourceKind: 'commit' }, [KEY_B]],
    [{ source: 'quay-task:task-alpha' }, [KEY_A]],
  ];
  for (const [args, expected] of arms) {
    const payload = structured(await callTool(args));
    assert.deepEqual(payload.cases.map((hit) => hit.caseKey), expected, JSON.stringify(args));
  }
});

test('(b) provenance and evidence read back; an unreadable source is never verified', async () => {
  const payload = structured(await callTool({ text: 'GOAL' }));
  assert.deepEqual(payload.cases.map((hit) => hit.caseKey), [KEY_A, KEY_C, KEY_B]);
  const [a, c] = payload.cases;
  assert.deepEqual(a.sourceRefs, [{ kind: 'quay-task', ref: 'task-alpha', revision: 'rev-a' }]);
  assert.deepEqual(a.evidenceRefs, [{ kind: 'commit', ref: 'abc1234' }]);
  assert.equal(a.sourceAvailability[0]?.availability, 'available');
  assert.equal(a.verification, 'verified');
  assert.equal(c.state, 'verified', 'the stored state says verified …');
  assert.notEqual(c.verification, 'verified', '… but its source read failed, so the reading must fail closed');
  assert.equal(c.sourceAvailability[0]?.availability, 'unknown');
  assert.match(String(c.verificationReason), /unknown/);
});

test('(c) ordering is stable and a page reports its total and truncation', async () => {
  const first = structured(await callTool({}));
  assert.deepEqual(first.cases.map((hit) => hit.caseKey), [KEY_A, KEY_C, KEY_B]);
  assert.deepEqual(structured(await callTool({})), first);
  assert.deepEqual({ total: first.total, returned: first.returned, truncated: first.truncated }, { total: 3, returned: 3, truncated: false });
  const page = structured(await callTool({ limit: 1 }));
  assert.deepEqual({ total: page.total, returned: page.returned, truncated: page.truncated }, { total: 3, returned: 1, truncated: true });
  assert.deepEqual(page.cases.map((hit) => hit.caseKey), [KEY_A]);
});

test('(d) a bad mode/kind/status/limit is the INVALID_ARGUMENT envelope', async () => {
  for (const args of [{ mode: 'fuzzy' }, { kind: 'nope' }, { status: 'nope' }, { limit: 0 }, { limit: 500 }]) {
    const result = (await callTool(args)).json?.result as { isError?: boolean; structuredContent?: { code?: string } };
    assert.equal(result?.isError, true, JSON.stringify(args));
    assert.equal(result?.structuredContent?.code, 'INVALID_ARGUMENT', JSON.stringify(args));
  }
});

test('(e) a Reader and a Writer may both search, and the call writes nothing', async () => {
  const caseFile = path.join(dataDirectory, 'cases', 'cases.jsonl');
  const before = readFileSync(caseFile);
  const asReader = structured(await callTool({ text: 'race' }, 1));
  const asWriter = structured(await callTool({ text: 'race' }, 2));
  assert.equal(asReader.total, 1);
  assert.deepEqual(asWriter.cases, asReader.cases);
  assert.deepEqual(readFileSync(caseFile), before, 'a read call must not rewrite the case store');
  for (const hit of structured(await callTool({})).cases) {
    assert.equal(Object.keys(hit).some((field) => ['messages', 'transcript', 'turns'].includes(field)), false);
  }
});
