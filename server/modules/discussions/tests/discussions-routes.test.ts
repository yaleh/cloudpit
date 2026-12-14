/**
 * Discussion routes criterion (AC-480, route half).
 *
 * Everything below drives the REAL `/api/discussions` router over the REAL
 * shipped modules: AC-474's lane service (with only the provider fork doubled,
 * because forking a provider session is not what this criterion is about),
 * AC-475's record store and lifecycle writers, and AC-477's containment query.
 * No slice is re-implemented here — a route that copied one would pass its own
 * test and fail nothing, which is exactly the failure this file exists to stop.
 *
 * Covered, in the order the routes are declared:
 *
 *   · create      — forks at the anchor, writes a read-only record, 201;
 *   · list        — one collapsed collection for the source, ordinary stream
 *                   untouched, no opened discussion initially;
 *   · open        — visibility flips true; the record stays read-only and active;
 *   · return      — visibility flips false; the record (and its history) stays;
 *   · end         — active → ended; read-only and visibility are untouched;
 *   · continue    — ended → active on the SAME record;
 *   · refusals    — unknown discussion 404, missing source 400, bad anchor 409.
 *
 * Run directly:
 *   npx tsx --tsconfig server/tsconfig.json --test \
 *     server/modules/discussions/tests/discussions-routes.test.ts
 */
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import express, { type Express, type NextFunction, type Request, type Response as ExpressResponse } from 'express';

import { AppError } from '@/shared/utils.js';
import type { IProviderFork } from '@/shared/interfaces.js';

import {
  createDiscussionLaneService,
  createFileDiscussionStore,
  type DiscussionSourceSession,
} from '../discussion-lane.service.js';
import { createFileDiscussionRecordStore } from '../discussion-records.js';
import { createDiscussionsRouter, createDiscussionsModule, resolveDiscussionSessionIdentity } from '../discussion.routes.js';

/** The anchor row the lane validates against, and the answer row after it. */
const USER_ANCHOR = 'u-anchor';
const ASSISTANT_ANCHOR = 'a-anchor';

const SOURCE_SESSION_ID = 'source-session-1';
const SOURCE_PROVIDER_SESSION_ID = 'provider-session-1';
const PROJECT_PATH = '/repo/project';
const PROJECT_ID = 'project-row-1';

const FORK_PROVIDER_SESSION_ID = 'forked-provider-session-1';

type ForkCall = {
  providerSessionId: string;
  jsonlPath: string;
  projectPath: string;
  upToAnchorId?: string;
  title?: string;
};

/** The forks the fake performed, so the create leg can prove the anchor was handed over. */
const forkCalls: ForkCall[] = [];

let temporaryDirectory = '';
let source: DiscussionSourceSession;

/** A fork that records its input and answers a fixed forked identity. */
const fakeFork: IProviderFork = {
  async forkSession(input) {
    forkCalls.push({ ...input });
    return {
      providerSessionId: FORK_PROVIDER_SESSION_ID,
      jsonlPath: path.join(temporaryDirectory, `${FORK_PROVIDER_SESSION_ID}.jsonl`),
    };
  },
};

/** The record store for one case, over a fresh subdirectory of the temp root. */
function recordsStore(name: string) {
  return createFileDiscussionRecordStore({ directory: path.join(temporaryDirectory, name) });
}

/** The service for one case: real lane module, fake fork, fixture source row. */
function laneService() {
  return createDiscussionLaneService({
    fork: fakeFork,
    resolveSourceSession: async (sessionId) => (sessionId === SOURCE_SESSION_ID ? source : null),
    store: {
      // The route criterion only needs the lane's own record to survive a call;
      // the persisted identity the routes address is AC-475's store.
      async get() {
        return null;
      },
      async put() {
        // no-op
      },
      async list() {
        return [];
      },
    },
  });
}

/** The process error middleware, reduced to what this router's `AppError`s need. */
function errorHandler(error: unknown, _request: Request, response: ExpressResponse, _next: NextFunction): void {
  const status = error instanceof AppError ? error.statusCode : 500;
  const code = error instanceof AppError ? error.code : 'INTERNAL_ERROR';
  response.status(status).json({ error: error instanceof Error ? error.message : 'error', code });
}

/** One express app around the real router. */
function createApp(records: ReturnType<typeof recordsStore>): Express {
  const app = express();
  app.use(express.json());
  app.use('/api/discussions', createDiscussionsRouter({ lane: laneService(), records }));
  app.use(errorHandler);
  return app;
}

/**
 * One app whose lane store, record store and app-id resolver all point at the
 * SAME directory — the only shape in which "first navigation by the application
 * id" can be read end to end.
 */
function createResolvableApp(name: string): {
  app: Express;
  directory: string;
  records: ReturnType<typeof recordsStore>;
  lane: ReturnType<typeof createDiscussionLaneService>;
} {
  const directory = path.join(temporaryDirectory, name);
  const records = createFileDiscussionRecordStore({ directory });
  let counter = 0;
  const lane = createDiscussionLaneService({
    fork: fakeFork,
    resolveSourceSession: async (sessionId) => (sessionId === SOURCE_SESSION_ID ? source : null),
    store: createFileDiscussionStore(path.join(directory, 'lane.json')),
    newId: () => `app-session-${++counter}`,
  });
  const app = express();
  app.use(express.json());
  app.use('/api/discussions', createDiscussionsRouter({
    lane,
    records,
    resolveSession: (sessionId) => resolveDiscussionSessionIdentity(sessionId, { directory }),
  }));
  app.use(errorHandler);
  return { app, directory, records, lane };
}

async function listen(app: Express): Promise<{ baseUrl: string; stop: () => Promise<void> }> {
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    stop: async () => {
      server.close();
      await once(server, 'close');
    },
  };
}

async function postJson(baseUrl: string, pathName: string, body?: unknown): Promise<Response> {
  return fetch(`${baseUrl}${pathName}`, {
    method: 'POST',
    headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

test.before(async () => {
  temporaryDirectory = await mkdtemp(path.join(os.tmpdir(), 'discussion-routes-'));
  const jsonlPath = path.join(temporaryDirectory, `${SOURCE_PROVIDER_SESSION_ID}.jsonl`);
  const rows = [
    { uuid: USER_ANCHOR, type: 'user', message: { role: 'user', content: 'question' } },
    { uuid: ASSISTANT_ANCHOR, type: 'assistant', message: { role: 'assistant', content: 'answer' } },
  ];
  await writeFile(jsonlPath, rows.map((row) => JSON.stringify(row)).join('\n'), 'utf8');

  source = {
    sessionId: SOURCE_SESSION_ID,
    provider: 'claude',
    providerSessionId: SOURCE_PROVIDER_SESSION_ID,
    jsonlPath,
    projectPath: PROJECT_PATH,
    projectId: PROJECT_ID,
    model: 'claude-sonnet-4-5',
    effort: 'medium',
    modelProviderId: null,
  };
});

test.after(async () => {
  await rm(temporaryDirectory, { recursive: true, force: true });
});

test('create → 201 with a read-only record, forked at the anchor', async () => {
  forkCalls.length = 0;
  const records = recordsStore('create');
  const app = await listen(createApp(records));
  try {
    const response = await postJson(app.baseUrl, '/api/discussions', {
      sourceSessionId: SOURCE_SESSION_ID,
      anchorId: ASSISTANT_ANCHOR,
      title: 'Discuss the answer',
    });
    assert.equal(response.status, 201);
    const payload = (await response.json()) as {
      discussion: Record<string, unknown>;
      launch: { sessionId: string; mountedToolNames: readonly string[] };
    };

    assert.equal(payload.discussion.sourceSessionId, SOURCE_SESSION_ID);
    assert.equal(payload.discussion.anchorId, ASSISTANT_ANCHOR);
    assert.equal(payload.discussion.readOnly, true, 'a discussion record is read-only by identity');
    assert.equal(payload.discussion.lifecycle, 'active');
    assert.equal(payload.discussion.sidebarVisible, false, 'a new discussion is not open in the main view');
    assert.equal(typeof payload.discussion.sessionId, 'string');
    assert.equal(payload.launch.sessionId, payload.discussion.sessionId);

    assert.equal(forkCalls.length, 1);
    assert.equal(forkCalls[0]?.upToAnchorId, ASSISTANT_ANCHOR);
    assert.equal(forkCalls[0]?.providerSessionId, SOURCE_PROVIDER_SESSION_ID);

    // The store the OTHER routes address is the same discussion.
    const stored = records.get(String(payload.discussion.id));
    assert.ok(stored, 'the created discussion must be addressable by the lifecycle routes');
    assert.equal(stored.readOnly, true);
  } finally {
    await app.stop();
  }
});

test('list → one collapsed collection, no opened rows until open is called', async () => {
  const records = recordsStore('list');
  const app = await listen(createApp(records));
  try {
    const created = await postJson(app.baseUrl, '/api/discussions', {
      sourceSessionId: SOURCE_SESSION_ID,
      anchorId: USER_ANCHOR,
    });
    assert.equal(created.status, 201);
    const { discussion } = (await created.json()) as { discussion: { id: string; sessionId: string } };

    const listed = await fetch(
      `${app.baseUrl}/api/discussions?sourceSessionId=${encodeURIComponent(SOURCE_SESSION_ID)}`,
    );
    assert.equal(listed.status, 200);
    const view = (await listed.json()) as {
      collection: { sourceSessionId: string; collapsed: true; anchors: string[]; discussions: unknown[] };
      discussions: Array<{ discussionId: string; readOnly: boolean }>;
      opened: unknown[];
      counts: { discussions: number; opened: number };
    };

    assert.equal(view.collection.sourceSessionId, SOURCE_SESSION_ID);
    assert.equal(view.collection.collapsed, true, 'the collection starts folded');
    assert.deepEqual(view.collection.anchors, [USER_ANCHOR]);
    assert.equal(view.discussions.length, 1);
    assert.equal(view.discussions[0]?.discussionId, discussion.id);
    assert.equal(view.discussions[0]?.readOnly, true);
    assert.equal(view.opened.length, 0);
    assert.deepEqual(view.counts, { discussions: 1, opened: 0 });

    // Another mainline's listing carries no discussion.
    const other = await fetch(`${app.baseUrl}/api/discussions?sourceSessionId=another-session`);
    const otherView = (await other.json()) as { collection: unknown; counts: { discussions: number } };
    assert.equal(otherView.collection, null);
    assert.equal(otherView.counts.discussions, 0);
  } finally {
    await app.stop();
  }
});

test('open / return flip visibility only — read-only and lifecycle are untouched', async () => {
  const records = recordsStore('visibility');
  const app = await listen(createApp(records));
  try {
    const created = await postJson(app.baseUrl, '/api/discussions', {
      sourceSessionId: SOURCE_SESSION_ID,
      anchorId: ASSISTANT_ANCHOR,
    });
    const { discussion } = (await created.json()) as { discussion: { id: string } };

    const opened = await postJson(app.baseUrl, `/api/discussions/${discussion.id}/open`);
    assert.equal(opened.status, 200);
    const openedBody = (await opened.json()) as { discussion: Record<string, unknown> };
    assert.equal(openedBody.discussion.sidebarVisible, true);
    assert.equal(openedBody.discussion.readOnly, true, 'opening never makes a discussion writable');
    assert.equal(openedBody.discussion.lifecycle, 'active');

    const listedWhenOpen = await fetch(
      `${app.baseUrl}/api/discussions?sourceSessionId=${encodeURIComponent(SOURCE_SESSION_ID)}`,
    );
    const openView = (await listedWhenOpen.json()) as {
      opened: Array<{ discussionId: string; readOnly: boolean }>;
      counts: { opened: number };
    };
    assert.deepEqual(openView.opened.map((item) => item.discussionId), [discussion.id]);
    assert.equal(openView.opened[0]?.readOnly, true);
    assert.equal(openView.counts.opened, 1);

    const returned = await postJson(app.baseUrl, `/api/discussions/${discussion.id}/return`);
    assert.equal(returned.status, 200);
    const returnedBody = (await returned.json()) as { discussion: Record<string, unknown> };
    assert.equal(returnedBody.discussion.sidebarVisible, false);
    assert.equal(returnedBody.discussion.readOnly, true);
    assert.equal(returnedBody.discussion.lifecycle, 'active');

    // Returning retains the record: it is still listed, just not opened.
    const stored = records.get(discussion.id);
    assert.ok(stored, 'returnToLane must not delete the discussion');
    assert.equal(stored.sidebarVisible, false);

    const listedWhenReturned = await fetch(
      `${app.baseUrl}/api/discussions?sourceSessionId=${encodeURIComponent(SOURCE_SESSION_ID)}`,
    );
    const returnedView = (await listedWhenReturned.json()) as { opened: unknown[]; discussions: unknown[] };
    assert.deepEqual(returnedView.opened, []);
    assert.equal(returnedView.discussions.length, 1, 'return hides the row from "opened", never from history');
  } finally {
    await app.stop();
  }
});

test('end / continue move the lifecycle on the same record, leaving visibility alone', async () => {
  const records = recordsStore('lifecycle');
  const app = await listen(createApp(records));
  try {
    const created = await postJson(app.baseUrl, '/api/discussions', {
      sourceSessionId: SOURCE_SESSION_ID,
      anchorId: ASSISTANT_ANCHOR,
    });
    const { discussion } = (await created.json()) as { discussion: { id: string } };

    await postJson(app.baseUrl, `/api/discussions/${discussion.id}/open`);
    const ended = await postJson(app.baseUrl, `/api/discussions/${discussion.id}/end`);
    assert.equal(ended.status, 200);
    const endedBody = (await ended.json()) as { discussion: Record<string, unknown> };
    assert.equal(endedBody.discussion.lifecycle, 'ended');
    assert.equal(endedBody.discussion.readOnly, true);
    assert.equal(endedBody.discussion.sidebarVisible, true, 'ending must not change where it is shown');

    const continued = await postJson(app.baseUrl, `/api/discussions/${discussion.id}/continue`);
    assert.equal(continued.status, 200);
    const continuedBody = (await continued.json()) as { discussion: Record<string, unknown> };
    assert.equal(continuedBody.discussion.lifecycle, 'active');
    assert.equal(continuedBody.discussion.id, discussion.id, 'continue resumes the same record');
    assert.equal(continuedBody.discussion.sidebarVisible, true);

    const stored = records.get(discussion.id);
    assert.equal(stored?.lifecycle, 'active');
    assert.equal(stored?.endedAt, null);
  } finally {
    await app.stop();
  }
});

test('first navigation by the application session id resolves the record and the provider fork', async () => {
  const { app, records, lane } = createResolvableApp('by-session');
  const server = await listen(app);
  try {
    const created = await postJson(server.baseUrl, '/api/discussions', {
      sourceSessionId: SOURCE_SESSION_ID,
      anchorId: ASSISTANT_ANCHOR,
    });
    assert.equal(created.status, 201);
    const { discussion } = (await created.json()) as { discussion: { id: string; sessionId: string; sourceSessionId: string; anchorId: string } };

    // The application discussion session id and the provider fork id are two
    // different identities, and the first navigation keeps the application one.
    const laneRecord = await lane.getDiscussionBySessionId(discussion.sessionId);
    assert.ok(laneRecord, 'the app session id must resolve to the persisted lane record');
    assert.notEqual(laneRecord.forkedProviderSessionId, discussion.sessionId);
    assert.equal(laneRecord.forkedProviderSessionId, FORK_PROVIDER_SESSION_ID);
    assert.notEqual(laneRecord.discussionSessionId, laneRecord.forkedProviderSessionId);

    // GET by application id: the same record, the correct fork, read-only.
    const bySession = await fetch(
      `${server.baseUrl}/api/discussions/by-session/${encodeURIComponent(discussion.sessionId)}`,
    );
    assert.equal(bySession.status, 200);
    const resolved = (await bySession.json()) as {
      discussion: { id: string; anchorId: string; sourceSessionId: string; sessionId: string; readOnly: boolean };
      session: { discussionId: string; sessionId: string; providerSessionId: string; projectId: string | null; readOnly: boolean };
    };
    assert.equal(resolved.discussion.id, discussion.id);
    assert.equal(resolved.discussion.anchorId, ASSISTANT_ANCHOR);
    assert.equal(resolved.discussion.sourceSessionId, SOURCE_SESSION_ID);
    assert.equal(resolved.discussion.readOnly, true);
    assert.equal(resolved.session.discussionId, discussion.id);
    assert.equal(resolved.session.sessionId, discussion.sessionId);
    assert.equal(resolved.session.providerSessionId, FORK_PROVIDER_SESSION_ID);
    assert.equal(resolved.session.projectId, PROJECT_ID, 'the direct-load answer carries the owning project id');
    assert.equal(resolved.session.readOnly, true);
    assert.notEqual(resolved.session.sessionId, resolved.session.providerSessionId);

    // Start / resume under the app id launches the provider fork, and the first
    // call is not a resume while the second is. The app id itself never changes.
    const first = await lane.startOrResume(discussion.id);
    assert.equal(first.resumed, false);
    assert.equal(first.launch.sessionId, discussion.sessionId);
    assert.equal(first.launch.providerSessionId, FORK_PROVIDER_SESSION_ID);
    const second = await lane.startOrResume(discussion.id);
    assert.equal(second.resumed, true);
    assert.equal(second.launch.sessionId, discussion.sessionId);
    assert.equal(second.launch.providerSessionId, FORK_PROVIDER_SESSION_ID);

    // Exactly ONE discussion record exists for this creation.
    assert.equal(records.listAll().length, 1);

    // A provider fork id is not an application session id: it resolves to nothing.
    const notAnAppId = await fetch(
      `${server.baseUrl}/api/discussions/by-session/${encodeURIComponent(FORK_PROVIDER_SESSION_ID)}`,
    );
    assert.equal(notAnAppId.status, 404);
    assert.equal(((await notAnAppId.json()) as { code: string }).code, 'DISCUSSION_SESSION_NOT_FOUND');
  } finally {
    await server.stop();
  }
});

test('refusals: unknown discussion 404, missing source 400, unknown anchor 409, unknown source 409', async () => {
  const app = await listen(createApp(recordsStore('refusals')));
  try {
    const unknown = await postJson(app.baseUrl, '/api/discussions/missing/end');
    assert.equal(unknown.status, 404);
    assert.equal(((await unknown.json()) as { code: string }).code, 'DISCUSSION_NOT_FOUND');

    const noSource = await fetch(`${app.baseUrl}/api/discussions`);
    assert.equal(noSource.status, 400);

    const badAnchor = await postJson(app.baseUrl, '/api/discussions', {
      sourceSessionId: SOURCE_SESSION_ID,
      anchorId: 'not-in-the-transcript',
    });
    assert.equal(badAnchor.status, 409);
    assert.equal(((await badAnchor.json()) as { code: string }).code, 'DISCUSSION_ANCHOR_NOT_FOUND');

    const unknownSession = await postJson(app.baseUrl, '/api/discussions', {
      sourceSessionId: 'does-not-exist',
      anchorId: ASSISTANT_ANCHOR,
    });
    assert.equal(unknownSession.status, 404);
    assert.equal(((await unknownSession.json()) as { code: string }).code, 'DISCUSSION_SOURCE_NOT_FOUND');
  } finally {
    await app.stop();
  }
});

test('module composition: fork rows are suppressed at creation and on every turn, and the app id stays the only route', async () => {
  const directory = path.join(temporaryDirectory, 'module-composition');
  const sourceRow = {
    session_id: SOURCE_SESSION_ID,
    provider: 'claude',
    provider_session_id: SOURCE_PROVIDER_SESSION_ID,
    project_path: PROJECT_PATH,
    jsonl_path: source.jsonlPath,
    model: null,
    effort: null,
    model_provider_id: null,
  };
  const suppressed: Array<{ provider: string; providerSessionId: string }> = [];
  const module = createDiscussionsModule({
    directory,
    getSessionById: (sessionId) => (sessionId === SOURCE_SESSION_ID ? sourceRow : null),
    getSessionByProviderSessionId: (providerSessionId) => (
      providerSessionId === SOURCE_PROVIDER_SESSION_ID ? sourceRow : null
    ),
    forkFor: () => fakeFork,
    getProjectIdByPath: (projectPath) => (projectPath === PROJECT_PATH ? PROJECT_ID : null),
    suppressForkSession: (provider, providerSessionId) => {
      suppressed.push({ provider, providerSessionId });
    },
  });

  const app = express();
  app.use(express.json());
  app.use('/api/discussions', module.router);
  app.use(errorHandler);
  const server = await listen(app);
  try {
    const created = await postJson(server.baseUrl, '/api/discussions', {
      sourceSessionId: SOURCE_SESSION_ID,
      anchorId: ASSISTANT_ANCHOR,
    });
    assert.equal(created.status, 201);
    const { discussion } = (await created.json()) as { discussion: { id: string; sessionId: string } };

    // The fork's ordinary session row is suppressed the moment the discussion
    // exists: the sidebar must never offer it as an editable mainline session.
    assert.deepEqual(suppressed, [{ provider: 'claude', providerSessionId: FORK_PROVIDER_SESSION_ID }]);

    // A later scan reads this index and skips the fork transcript.
    assert.deepEqual([...(await module.forkSessionIds())], [FORK_PROVIDER_SESSION_ID]);

    // A send runs startOrResume; the transcript changes then, and a scan after
    // it may create the row again, so that entry point suppresses too.
    const start = await module.startOrResume(discussion.id);
    assert.equal(start.launch.providerSessionId, FORK_PROVIDER_SESSION_ID);
    assert.deepEqual(suppressed, [
      { provider: 'claude', providerSessionId: FORK_PROVIDER_SESSION_ID },
      { provider: 'claude', providerSessionId: FORK_PROVIDER_SESSION_ID },
    ]);

    // The APPLICATION id remains the only route to the discussion; the fork id
    // never becomes a route identity.
    const direct = await fetch(
      `${server.baseUrl}/api/discussions/by-session/${encodeURIComponent(discussion.sessionId)}`,
    );
    assert.equal(direct.status, 200);
    const payload = (await direct.json()) as { session: { sessionId: string; providerSessionId: string; projectId: string | null } };
    assert.equal(payload.session.sessionId, discussion.sessionId);
    assert.equal(payload.session.providerSessionId, FORK_PROVIDER_SESSION_ID);
    // The deep-link answer names the owning project, so the workspace can select
    // it instead of falling back to the fleet overview.
    assert.equal(payload.session.projectId, PROJECT_ID);
    const byFork = await fetch(
      `${server.baseUrl}/api/discussions/by-session/${encodeURIComponent(FORK_PROVIDER_SESSION_ID)}`,
    );
    assert.equal(byFork.status, 404);
  } finally {
    await server.stop();
  }
});
