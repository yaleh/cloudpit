/**
 * `/api/settings/codebuddy/models` criterion — the CodeBuddy user-level `models.json`.
 *
 * WHAT THIS FILE PINS, ARM BY ARM (task AC1–AC5):
 *
 *   (a) PATH/READ (`AC1`): under `CODEBUDDY_CONFIG_DIR=<tmp>` the GET reports
 *       `<tmp>/models.json`; a missing file answers `exists:false` and no rows; a
 *       malformed document is a readable 500 (`CODEBUDDY_MODELS_INVALID_JSON`), never
 *       a crash or a silently-empty file the next save could overwrite.
 *   (b) VERSION CONFLICT (`AC2`): a save must carry the content hash it read. A second
 *       PUT with the previous version is a 409 and leaves the file byte-identical.
 *   (c) VALIDATION (`AC3`): one arm per refused shape — non-loopback plain HTTP, a URL
 *       carrying credentials/query/fragment, the host root, a non-`/chat/completions`
 *       path, a blank or duplicate id, a non-positive token limit. Every refusal leaves
 *       the file unchanged.
 *   (d) ATOMIC 0600 (`AC4`): a successful save is mode 600, parseable, leaves no temp
 *       file; a write into a read-only directory fails and the old file survives.
 *   (e) SECRET MASK (`AC5`): GET never carries a literal key (only `apiKeySet`), an
 *       `${ENV}` reference comes back verbatim, a blank key keeps the stored one, and
 *       no operation writes the key to stdout.
 *   (f) PROBE: one real Chat Completions request against a local server — 200 is `ok`,
 *       401 is `unauthorized`, both `billable:true`; an unknown id is refused before
 *       any request.
 *
 * Everything runs through the production router + service + file layer over a temp
 * directory; only the unrelated Settings dependencies are stubs.
 */
import assert from 'node:assert/strict';
import { once } from 'node:events';
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import express, {
  type NextFunction,
  type Request as ExpressRequest,
  type Response as ExpressResponse,
} from 'express';

import { AppError } from '@/shared/utils.js';

import {
  createCodebuddyModelsSource,
  type CodebuddyModelsSource,
} from '@/modules/providers/list/codebuddy/settings/codebuddy-models.settings.js';
import { createCodebuddyModelsSurface } from '@/modules/providers/list/codebuddy/settings/codebuddy-models.routes.js';
import { createSettingsRouter } from '../settings.routes.js';
import { createSettingsService } from '../settings.service.js';

type Reply = { status: number; body: Record<string, unknown>; text: string; etag: string | null };

type Harness = {
  directory: string;
  filePath: string;
  source: CodebuddyModelsSource;
  get(): Promise<Reply>;
  put(body: unknown, headers?: Record<string, string>): Promise<Reply>;
  postTest(body: unknown): Promise<Reply>;
  writeDocument(document: unknown, mode?: number): void;
  fileText(): string;
  fileMode(): string;
  dirEntries(): string[];
};

const MODEL: Record<string, unknown> = {
  id: 'v41flash',
  name: 'v4.1 flash',
  vendor: 'local',
  url: 'http://127.0.0.1:26510/v1/chat/completions',
  apiKey: 'sk-literal-secret-value',
  maxInputTokens: 128000,
  maxOutputTokens: 4096,
  supportsToolCall: true,
};

async function withHarness(run: (harness: Harness) => Promise<void>): Promise<void> {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'codebuddy-models-'));
  const filePath = path.join(directory, 'models.json');
  const source = createCodebuddyModelsSource({
    env: { CODEBUDDY_CONFIG_DIR: directory },
    homeDir: directory,
  });

  const service = createSettingsService({
    credentials: { list: () => [], create: () => ({}), remove: () => false, toggle: () => false },
    notifications: {
      getPreferences: () => undefined,
      updatePreferences: () => ({}),
      createEnabledEvent: () => ({}),
      notifyUser: () => undefined,
    },
    pushSubscriptions: { save: () => undefined, remove: () => undefined },
    getVapidPublicKey: () => null,
    accessTokens: {
      list: () => [],
      findById: () => undefined,
      issue: () => ({ ok: false, reason: 'unused' }),
      revoke: () => false,
    },
  });

  const app = express();
  app.use(express.json());
  // The provider-owned surface is supplied explicitly, exactly as the provider
  // registry supplies it in production; the settings service no longer carries
  // a CodeBuddy dependency.
  app.use('/api/settings', createSettingsRouter(service, [createCodebuddyModelsSurface(source)]));
  app.use((error: unknown, _req: ExpressRequest, res: ExpressResponse, _next: NextFunction) => {
    if (error instanceof AppError) {
      res.status(error.statusCode).json({
        success: false,
        error: { code: error.code, message: error.message, details: error.details },
      });
      return;
    }
    res.status(500).json({ success: false, error: { code: 'INTERNAL_ERROR', message: 'Internal server error' } });
  });

  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const request = async (method: string, route: string, body?: unknown, headers: Record<string, string> = {}): Promise<Reply> => {
    const response = await fetch(`${baseUrl}/api/settings/codebuddy/models${route}`, {
      method,
      headers: {
        ...headers,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    let parsed: Record<string, unknown> = {};
    try { parsed = JSON.parse(text) as Record<string, unknown>; } catch { parsed = {}; }
    return { status: response.status, body: parsed, text, etag: response.headers.get('etag') };
  };

  const harness: Harness = {
    directory,
    filePath,
    source,
    get: () => request('GET', ''),
    put: (body, headers) => request('PUT', '', body, headers),
    postTest: (body) => request('POST', '/test', body),
    writeDocument: (document, mode) => {
      writeFileSync(filePath, `${JSON.stringify(document, null, 2)}\n`, 'utf8');
      if (mode !== undefined) chmodSync(filePath, mode);
    },
    fileText: () => readFileSync(filePath, 'utf8'),
    fileMode: () => (statSync(filePath).mode & 0o777).toString(8).padStart(3, '0'),
    dirEntries: () => readdirSync(directory),
  };

  try {
    await run(harness);
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
    rmSync(directory, { recursive: true, force: true });
  }
}

type ReadingBody = {
  path: string;
  exists: boolean;
  version: string;
  mode: string | null;
  models: Array<Record<string, unknown>>;
  warnings: string[];
};

function reading(reply: Reply): ReadingBody {
  assert.equal(reply.status, 200, reply.text);
  return reply.body as unknown as ReadingBody;
}

function errorCode(reply: Reply): string {
  const error = reply.body.error as Record<string, unknown> | undefined;
  return String(error?.code ?? '');
}

// ---------------------------- (a) PATH / READ ---------------------------------
test('(a) AC1: GET reports the CODEBUDDY_CONFIG_DIR path, the missing state and a readable bad-JSON error', async () => {
  await withHarness(async (harness) => {
    const missing = reading(await harness.get());
    assert.equal(missing.path, path.join(harness.directory, 'models.json'));
    assert.equal(missing.exists, false);
    assert.deepEqual(missing.models, []);
    assert.equal(missing.version, 'missing');
    assert.equal(missing.mode, null);
    assert.equal((await harness.get()).etag, '"missing"', 'the ETag is the content version');

    // A file the CLI could have written: a literal key, an ${ENV} reference, one
    // malformed row, one unknown per-model field and an unknown top-level key.
    harness.writeDocument({
      availableModels: ['v41flash'],
      models: [
        MODEL,
        { id: 'ref-model', name: 'Ref', url: 'https://api.example.com/v1/chat/completions', apiKey: '${MY_KEY}' },
        { id: 'unknown-fields', name: 'U', url: 'http://127.0.0.1:8080/v1/chat/completions', provider: 'tencent-aihub' },
        { name: 'no id at all' },
      ],
    });
    chmodSync(harness.filePath, 0o600);

    const present = reading(await harness.get());
    assert.equal(present.exists, true);
    assert.equal(present.mode, '600');
    assert.equal(present.models.length, 3, 'the row without an id is skipped, the rest are readable');
    assert.deepEqual(present.warnings, ['models[3] has no id; it is skipped']);
    const literal = present.models[0]!;
    assert.equal(literal.apiKeySet, true);
    assert.equal(literal.apiKeyRef, null, 'a literal secret is never echoed');
    assert.ok(!JSON.stringify(present).includes('sk-literal-secret-value'), 'GET never carries the key value');
    const reference = present.models[1]!;
    assert.equal(reference.apiKeyRef, '${MY_KEY}', 'an ${ENV} reference is returned verbatim');

    writeFileSync(harness.filePath, '{ not json', 'utf8');
    const broken = await harness.get();
    assert.equal(broken.status, 500);
    assert.equal(errorCode(broken), 'CODEBUDDY_MODELS_INVALID_JSON');
    assert.match(String((broken.body.error as Record<string, unknown>).message), /is not valid JSON/);
  });
});

// ---------------------------- (b) VERSION CONFLICT ----------------------------
test('(b) AC2: a stale expectedVersion is a 409 and leaves the file byte-identical', async () => {
  await withHarness(async (harness) => {
    harness.writeDocument({ models: [MODEL] }, 0o600);
    const first = reading(await harness.get());

    const saved = await harness.put({
      expectedVersion: first.version,
      models: [{ ...MODEL, name: 'renamed' }],
    });
    assert.equal(saved.status, 200, saved.text);
    const afterFirst = harness.fileText();
    const secondVersion = reading(saved).version;
    assert.notEqual(secondVersion, first.version);

    const stale = await harness.put({
      expectedVersion: first.version,
      models: [{ ...MODEL, name: 'stale overwrite' }],
    });
    assert.equal(stale.status, 409, stale.text);
    assert.equal(errorCode(stale), 'VERSION_CONFLICT');
    assert.equal(harness.fileText(), afterFirst, 'a refused save must not touch the bytes');
    assert.equal(reading(await harness.get()).version, secondVersion);

    const viaHeader = await harness.put(
      { models: [{ ...MODEL, name: 'header stale' }] },
      { 'if-match': `"${first.version}"` },
    );
    assert.equal(viaHeader.status, 409, 'If-Match carries the same proof');
    assert.equal(harness.fileText(), afterFirst);
  });
});

// ---------------------------- (c) VALIDATION ----------------------------------
test('(c) AC3: every invalid model shape is a readable refusal and the file does not move', async () => {
  await withHarness(async (harness) => {
    harness.writeDocument({ models: [MODEL] }, 0o600);
    const before = harness.fileText();
    const version = reading(await harness.get()).version;

    const cases: Array<{ name: string; models: unknown; code: string }> = [
      { name: 'non-loopback plain http', models: [{ ...MODEL, url: 'http://api.example.com/v1/chat/completions' }], code: 'CODEBUDDY_MODEL_URL_INVALID' },
      { name: 'missing url', models: [{ ...MODEL, url: undefined }], code: 'CODEBUDDY_MODEL_URL_REQUIRED' },
      { name: 'username', models: [{ ...MODEL, url: 'https://user@api.example.com/v1/chat/completions' }], code: 'CODEBUDDY_MODEL_URL_INVALID' },
      { name: 'password', models: [{ ...MODEL, url: 'https://user:pass@api.example.com/v1/chat/completions' }], code: 'CODEBUDDY_MODEL_URL_INVALID' },
      { name: 'query', models: [{ ...MODEL, url: 'https://api.example.com/v1/chat/completions?x=1' }], code: 'CODEBUDDY_MODEL_URL_INVALID' },
      { name: 'fragment', models: [{ ...MODEL, url: 'https://api.example.com/v1/chat/completions#x' }], code: 'CODEBUDDY_MODEL_URL_INVALID' },
      { name: 'host root', models: [{ ...MODEL, url: 'https://api.example.com/' }], code: 'CODEBUDDY_MODEL_URL_INVALID' },
      { name: 'not chat completions', models: [{ ...MODEL, url: 'https://api.example.com/v1/responses' }], code: 'CODEBUDDY_MODEL_URL_INVALID' },
      { name: 'blank id', models: [{ ...MODEL, id: '   ' }], code: 'CODEBUDDY_MODEL_ID_REQUIRED' },
      { name: 'duplicate id', models: [MODEL, { ...MODEL }], code: 'CODEBUDDY_MODEL_ID_DUPLICATE' },
      { name: 'zero maxInputTokens', models: [{ ...MODEL, maxInputTokens: 0 }], code: 'CODEBUDDY_MODEL_LIMIT_INVALID' },
      { name: 'negative maxOutputTokens', models: [{ ...MODEL, maxOutputTokens: -1 }], code: 'CODEBUDDY_MODEL_LIMIT_INVALID' },
      { name: 'fractional maxInputTokens', models: [{ ...MODEL, maxInputTokens: 1.5 }], code: 'CODEBUDDY_MODEL_LIMIT_INVALID' },
    ];

    for (const testCase of cases) {
      const reply = await harness.put({ expectedVersion: version, models: testCase.models });
      assert.ok(reply.status === 400 || reply.status === 409, `${testCase.name}: ${reply.status} ${reply.text}`);
      assert.equal(errorCode(reply), testCase.code, testCase.name);
      assert.equal(harness.fileText(), before, `${testCase.name} must not change the file`);
    }
  });
});

// ---------------------------- (d) ATOMIC 0600 ---------------------------------
test('(d) AC4: a save is mode 600, parseable, temp-file free, and a failed write keeps the old file', async () => {
  await withHarness(async (harness) => {
    // An existing WIDER file must be narrowed to 600 by the replace.
    harness.writeDocument({ models: [] }, 0o644);
    const version = reading(await harness.get()).version;

    const saved = await harness.put({
      expectedVersion: version,
      models: [MODEL, { id: 'second', name: 'Second', url: 'https://api.example.com/v1/chat/completions' }],
    });
    assert.equal(saved.status, 200, saved.text);
    assert.equal(harness.fileMode(), '600', 'the write widens-proofs the file to 600');
    const parsed = JSON.parse(harness.fileText()) as { models: Array<Record<string, unknown>> };
    assert.deepEqual(parsed.models.map((model) => model.id), ['v41flash', 'second']);
    assert.deepEqual(
      harness.dirEntries().filter((entry) => entry.startsWith('.')),
      [],
      'the atomic write leaves no temp file behind',
    );

    // The unknown fields survive an edit of the same id.
    harness.writeDocument({
      availableModels: ['v41flash'],
      models: [{ ...MODEL, provider: 'tencent-aihub', modelPluginOverlay: { plugins: {} } }],
    }, 0o600);
    const withUnknown = reading(await harness.get());
    const edited = await harness.put({
      expectedVersion: withUnknown.version,
      models: [{ ...MODEL, name: 'edited' }],
    });
    assert.equal(edited.status, 200, edited.text);
    const kept = JSON.parse(harness.fileText()) as Record<string, unknown>;
    assert.deepEqual(kept.availableModels, ['v41flash'], 'top-level unknown keys survive');
    const keptModel = (kept.models as Array<Record<string, unknown>>)[0]!;
    assert.equal(keptModel.provider, 'tencent-aihub', 'unknown per-model fields survive');
    assert.deepEqual(keptModel.modelPluginOverlay, { plugins: {} });
    assert.equal(keptModel.name, 'edited');

    // A read-only directory: the write fails, the old bytes stay.
    const before = harness.fileText();
    const beforeVersion = reading(await harness.get()).version;
    chmodSync(harness.directory, 0o500);
    let refused: Reply | null = null;
    try {
      refused = await harness.put({ expectedVersion: beforeVersion, models: [{ ...MODEL, name: 'nope' }] });
    } finally {
      chmodSync(harness.directory, 0o700);
    }
    assert.ok(refused !== null);
    assert.equal(refused.status, 500, refused.text);
    assert.equal(errorCode(refused), 'CODEBUDDY_MODELS_WRITE_FAILED');
    assert.equal(harness.fileText(), before, 'a failed write must keep the previous file');
  });
});

// ---------------------------- (e) SECRET MASK ---------------------------------
test('(e) AC5: the key is never returned, a blank save keeps it, and nothing logs it', async () => {
  await withHarness(async (harness) => {
    harness.writeDocument({ models: [MODEL] }, 0o600);
    const lines: string[] = [];
    const originalLog = console.log;
    const originalError = console.error;
    console.log = (...args: unknown[]) => { lines.push(args.map(String).join(' ')); };
    console.error = (...args: unknown[]) => { lines.push(args.map(String).join(' ')); };
    try {
      const before = reading(await harness.get());
      assert.ok(!JSON.stringify(before).includes('sk-literal-secret-value'));

      const saved = await harness.put({
        expectedVersion: before.version,
        models: [{ ...MODEL, name: 'kept key', apiKey: '' }],
      });
      assert.equal(saved.status, 200, saved.text);
      const after = reading(saved);
      assert.equal(after.models[0]!.apiKeySet, true, 'a blank key keeps the stored one');
      assert.ok(harness.fileText().includes('sk-literal-secret-value'), 'the literal key is still on disk');
      assert.ok(!JSON.stringify(after).includes('sk-literal-secret-value'));

      // The probe resolver reads the key in memory only; the panel never sees it.
      const target = harness.source.resolveForTest('v41flash');
      assert.equal(target.ok, true);
    } finally {
      console.log = originalLog;
      console.error = originalError;
    }
    assert.deepEqual(
      lines.filter((line) => line.includes('sk-literal-secret-value')),
      [],
      'no operation may write the key to stdout/stderr',
    );
  });
});

// ---------------------------- (f) PROBE ---------------------------------------
async function withProbeServer(
  answer: (res: ServerResponse) => void,
  run: (url: string, seen: string[]) => Promise<void>,
): Promise<void> {
  const seen: string[] = [];
  const server: Server = createServer((req, res) => {
    seen.push(`${req.method} ${req.url} ${String(req.headers.authorization ?? '')}`);
    answer(res);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const { port } = server.address() as AddressInfo;
    await run(`http://127.0.0.1:${port}/v1/chat/completions`, seen);
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  }
}

test('(f) the probe sends one real request to the SAVED model and reports the outcome', async () => {
  await withProbeServer((res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { content: 'OK' } }] }));
  }, async (url, seen) => {
    await withHarness(async (harness) => {
      harness.writeDocument({
        models: [{ ...MODEL, url, apiKey: '${PROBE_KEY}' }],
      }, 0o600);
      process.env.PROBE_KEY = 'sk-probe-secret';
      try {
        const ok = await harness.postTest({ id: 'v41flash' });
        assert.equal(ok.status, 200, ok.text);
        assert.equal(ok.body.ok, true);
        assert.equal(ok.body.billable, true, 'the probe is always reported as billable');
        assert.match(String(ok.body.billingNote), /may bill it/);
        assert.equal(seen.length, 1, 'exactly one real request');
        assert.match(seen[0]!, /Bearer sk-probe-secret/, 'the ${ENV} reference is resolved server-side');
        assert.ok(!ok.text.includes('sk-probe-secret'), 'the key is never returned');

        const unknown = await harness.postTest({ id: 'no-such-model' });
        assert.equal(unknown.status, 400, unknown.text);
        assert.equal(errorCode(unknown), 'CODEBUDDY_MODEL_TEST_UNRESOLVED');
      } finally {
        delete process.env.PROBE_KEY;
      }
    });
  });
});

test('(f2) a 401 from the upstream is an unauthorized reading, not an exception', async () => {
  await withProbeServer((res) => {
    res.writeHead(401, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: { message: 'bad key' } }));
  }, async (url) => {
    await withHarness(async (harness) => {
      harness.writeDocument({ models: [{ ...MODEL, url }] }, 0o600);
      const reply = await harness.postTest({ id: 'v41flash' });
      assert.equal(reply.status, 200, reply.text);
      assert.equal(reply.body.ok, false);
      assert.equal(reply.body.outcome, 'unauthorized');
      assert.equal(reply.body.status, 401);
    });
  });
});
