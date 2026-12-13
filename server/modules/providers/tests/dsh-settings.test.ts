import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { createServer as createHttpServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import express from 'express';
import { parse as parseYaml } from 'yaml';

import { DshProviderModels } from '@/modules/providers/list/dsh/models.js';
import { createDshSettingsOperations } from '@/modules/providers/list/dsh/dsh-settings-operations.js';
import { prepareDshAcpLaunch, DSH_COMPRESSION_PATCH_TEXT } from '@/modules/providers/list/dsh/acp/host.js';
import { createDshSettingsRouter, createDshUserSettingsRouter } from '@/modules/providers/list/dsh/dsh-settings-routes.js';
import {
  createDshSettingsSource,
  verifyDshLiteLlmEndpoint,
  type DshEndpointVerifier,
  type DshSettingsSource,
} from '@/modules/providers/list/dsh/dsh-settings-service.js';

type Sandbox = { root: string; source: DshSettingsSource; close(): Promise<void> };

async function createSandbox(options: { verifyEndpoint?: DshEndpointVerifier | null } = {}): Promise<Sandbox> {
  const root = await mkdtemp(path.join(os.tmpdir(), 'cloudpit-dsh-settings-'));
  const source = createDshSettingsSource({
    settingsPath: path.join(root, 'cloudpit', 'dsh.settings.json'),
    secretsDir: path.join(root, 'cloudpit', 'dsh.secrets'),
    dshHome: path.join(root, 'dsh-home'),
    ...(options.verifyEndpoint === undefined ? {} : { verifyEndpoint: options.verifyEndpoint }),
  });
  return { root, source, close: () => rm(root, { recursive: true, force: true }) };
}

/**
 * A local stand-in for a LiteLLM gateway's `GET /v1/models`.
 *
 * `expectedAuthorization` is the header the probe must send; anything else is
 * answered 401, so the positive arm also proves the key travelled as a header
 * (never the URL). Every request is recorded for the assertions.
 */
async function startModelsGateway(
  offered: readonly string[],
  expectedAuthorization: string | null,
): Promise<{ baseURL: string; requests: Array<{ url?: string; authorization?: string }>; close(): Promise<void> }> {
  const requests: Array<{ url?: string; authorization?: string }> = [];
  let closed = false;
  const server = createHttpServer((req, res) => {
    requests.push({ url: req.url, authorization: req.headers.authorization });
    if (expectedAuthorization !== null && req.headers.authorization !== expectedAuthorization) {
      res.writeHead(401, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'unauthorized' }));
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ object: 'list', data: offered.map((id) => ({ id, object: 'model' })) }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  return {
    baseURL: `http://127.0.0.1:${address.port}/v1`,
    requests,
    close: () => {
      // Closing twice is a no-op: the unreachable arm closes the positive
      // gateway explicitly and its `t.after` hook then sees it already gone.
      if (closed) return Promise.resolve();
      closed = true;
      return new Promise<void>((resolve, reject) => {
        // fetch keeps an idle keep-alive socket; close() alone would wait on it.
        server.closeAllConnections();
        server.close((error) => (error ? reject(error) : resolve()));
      });
    },
  };
}

test('official profile defaults to the pinned DeepSeek Messages route and has no stored secret', async (t) => {
  const box = await createSandbox();
  t.after(box.close);
  const reading = await box.source.read();
  assert.equal(reading.profile.endpoint.kind, 'official');
  assert.equal(reading.profile.endpoint.baseURL, 'https://api.deepseek.com/anthropic');
  assert.equal(reading.profile.endpoint.model, 'deepseek-v4-flash');
  assert.deepEqual(reading.credential, { set: false, masked: '••••••' });
  // The applied patch names the env REF (`DEEPSEEK_API_KEY`) but never a secret
  // value: an assignment or a key-shaped token in the reading would be the leak.
  assert.equal(JSON.stringify(reading).includes('DEEPSEEK_API_KEY='), false);
  assert.equal(JSON.stringify(reading).includes('sk-'), false);
  assert.deepEqual(reading.appliedPatch, {
    llmDeepseek: {
      baseURL: 'https://api.deepseek.com/anthropic',
      apiKeyEnv: 'DEEPSEEK_API_KEY',
      models: [{ id: 'deepseek-v4-flash', name: 'deepseek-v4-flash' }],
    },
    acp: { provider: 'deepseek-official', model: 'deepseek-v4-flash' },
  });
});

test('authenticated user ids resolve disjoint DSH profiles, secrets and DSH_HOME paths', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'cloudpit-dsh-user-settings-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const userA = createDshSettingsSource({ homeDir: root, userId: 17 });
  const userB = createDshSettingsSource({ homeDir: root, userId: 29 });
  const readingA = userA.read();
  const readingB = userB.read();
  assert.notEqual(readingA.path, readingB.path);
  const savedA = await userA.write({
    expectedRevision: readingA.revision,
    profile: readingA.profile,
    apiKey: 'sk-only-user-17',
  });
  const hostA = userA.readForHost();
  assert.equal(hostA.apiKey, 'sk-only-user-17');
  assert.throws(() => userB.readForHost(), { code: 'DSH_CREDENTIAL_MISSING' });
  const savedB = await userB.write({
    expectedRevision: readingB.revision,
    profile: readingB.profile,
    apiKey: 'sk-only-user-29',
  });
  const hostB = userB.readForHost();
  assert.notEqual(hostA.dshHome, hostB.dshHome);
  assert.notEqual(savedA.credential.filePath, savedB.credential.filePath);
  assert.equal(JSON.stringify(savedA).includes('sk-only-user-17'), false);
  assert.equal(hostB.apiKey, 'sk-only-user-29');
});

test('LiteLLM profile accepts a Messages-compatible URL and rejects unsafe URL shapes', async (t) => {
  const box = await createSandbox();
  t.after(box.close);
  const current = await box.source.read();
  const saved = await box.source.write({
    expectedRevision: current.revision,
    profile: { endpoint: { kind: 'litellm', baseURL: 'https://llm.example/v1', model: 'deepseek-v4' } },
  });
  assert.deepEqual(saved.profile.endpoint, {
    kind: 'litellm', baseURL: 'https://llm.example/v1', model: 'deepseek-v4',
  });
  for (const baseURL of [
    'http://llm.example/v1',
    'https://user:password@llm.example/v1',
    'https://llm.example/v1?api_key=leak',
    'file:///tmp/models',
  ]) {
    await assert.rejects(
      box.source.write({
        expectedRevision: saved.revision,
        profile: { endpoint: { kind: 'litellm', baseURL, model: 'deepseek-v4' } },
      }),
      { code: 'DSH_PROFILE_URL_INVALID' },
    );
  }
  const loopback = await box.source.write({
    expectedRevision: saved.revision,
    profile: { endpoint: { kind: 'litellm', baseURL: 'http://127.0.0.1:4000/v1', model: 'local-model' } },
  });
  assert.equal(loopback.profile.endpoint.model, 'local-model');
});

test('API keys are write-only, owner-only, and a key-only rotation advances revision', async (t) => {
  const box = await createSandbox();
  t.after(box.close);
  const before = await box.source.read();
  const first = await box.source.write({
    expectedRevision: before.revision,
    profile: before.profile,
    apiKey: 'sk-first-credential-sentinel',
  });
  assert.notEqual(first.revision, before.revision);
  assert.deepEqual(first.credential, { set: true, masked: '••••••' });
  assert.equal(JSON.stringify(first).includes('sk-first-credential-sentinel'), false);
  const firstPath = first.credential.filePath;
  assert.ok(firstPath);
  assert.equal((await stat(firstPath)).mode & 0o777, 0o600);
  assert.equal((await stat(path.dirname(firstPath))).mode & 0o777, 0o700);
  assert.equal((await readFile(firstPath, 'utf8')), 'sk-first-credential-sentinel');

  const rotated = await box.source.write({ expectedRevision: first.revision, profile: first.profile, apiKey: 'sk-second-credential-sentinel' });
  assert.notEqual(rotated.revision, first.revision);
  assert.deepEqual(rotated.credential, { set: true, masked: '••••••' });
  assert.equal(JSON.stringify(rotated).includes('sk-second-credential-sentinel'), false);
  assert.equal(await readFile(rotated.credential.filePath!, 'utf8'), 'sk-second-credential-sentinel');
  await assert.rejects(readFile(firstPath, 'utf8'), { code: 'ENOENT' });
});

test('host launch captures one profile and writes private DSH refs without exposing the key to argv or env', async (t) => {
  const box = await createSandbox();
  t.after(box.close);
  const initial = box.source.read();
  const saved = await box.source.write({
    expectedRevision: initial.revision,
    profile: { endpoint: { kind: 'litellm', baseURL: 'https://llm.example/anthropic', model: 'team-deepseek' } },
    apiKey: 'sk-host-launch-secret',
  });
  const snapshot = box.source.readForHost();
  assert.equal(snapshot.apiKey, 'sk-host-launch-secret');
  assert.equal(snapshot.revision, saved.revision);
  const facts = await prepareDshAcpLaunch({ dshHome: path.join(box.root, 'dsh-home'), profile: snapshot });
  assert.ok(facts.hostCredentialDirectory);
  t.after(async () => rm(facts.hostCredentialDirectory!, { recursive: true, force: true }));
  assert.equal(facts.env.DEEPSEEK_API_KEY, undefined);
  assert.equal(facts.env.DEEPSEEK_BASE_URL, undefined);
  assert.equal(facts.args.join(' ').includes('sk-host-launch-secret'), false);
  assert.equal(JSON.stringify(facts.env).includes('sk-host-launch-secret'), false);
  assert.match(facts.patchText, /compression: none/);
  assert.match(facts.patchText, /root: !!js dshHomePath\('sessions'\)/);
  assert.match(facts.patchText, /baseURL: https:\/\/llm\.example\/anthropic/);
  assert.match(facts.patchText, /model: team-deepseek/);
  const overlay = parseYaml(facts.patchText.slice(DSH_COMPRESSION_PATCH_TEXT.length)) as Array<Record<string, unknown>>;
  const credentialPath = ((overlay[0]?.config as Record<string, unknown>)?.path) as string;
  const credentialDocument = parseYaml(await readFile(credentialPath, 'utf8')) as Record<string, unknown>;
  assert.deepEqual(credentialDocument.refs, { DEEPSEEK_API_KEY: 'sk-host-launch-secret' });
  assert.equal((await stat(credentialPath)).mode & 0o777, 0o600);
  assert.equal((await stat(facts.hostCredentialDirectory)).mode & 0o777, 0o700);
});

test('blank key keeps the existing key; explicit removal clears the profile pointer first', async (t) => {
  const box = await createSandbox();
  t.after(box.close);
  const initial = await box.source.read();
  const saved = await box.source.write({
    expectedRevision: initial.revision,
    profile: initial.profile,
    apiKey: 'sk-retained-key',
  });
  const kept = await box.source.write({ expectedRevision: saved.revision, profile: saved.profile, apiKey: '' });
  assert.equal(kept.credential.set, true);
  assert.equal(kept.credential.filePath, saved.credential.filePath);
  const removed = await box.source.write({ expectedRevision: kept.revision, profile: kept.profile, removeCredential: true });
  assert.equal(removed.credential.set, false);
  assert.equal(removed.profile.credentialRef, null);
  await assert.rejects(readFile(saved.credential.filePath!, 'utf8'), { code: 'ENOENT' });
});

test('stale revisions refuse before changing profile or secret files', async (t) => {
  const box = await createSandbox();
  t.after(box.close);
  const first = await box.source.read();
  const current = await box.source.write({
    expectedRevision: first.revision,
    profile: first.profile,
    apiKey: 'sk-current-key',
  });
  await assert.rejects(
    box.source.write({ expectedRevision: first.revision, profile: first.profile, apiKey: 'sk-stale-key' }),
    { code: 'REVISION_CONFLICT' },
  );
  const readback = await box.source.read();
  assert.equal(readback.revision, current.revision);
  assert.equal(await readFile(current.credential.filePath!, 'utf8'), 'sk-current-key');
  assert.equal((await box.source.listCredentialFiles()).length, 1);
});

test('concurrent saves from one revision allow exactly one profile and key update', async (t) => {
  const box = await createSandbox();
  t.after(box.close);
  const initial = box.source.read();
  const outcomes = await Promise.allSettled([
    box.source.write({ expectedRevision: initial.revision, profile: initial.profile, apiKey: 'sk-concurrent-one' }),
    box.source.write({ expectedRevision: initial.revision, profile: initial.profile, apiKey: 'sk-concurrent-two' }),
  ]);
  assert.equal(outcomes.filter((outcome) => outcome.status === 'fulfilled').length, 1);
  const rejected = outcomes.find((outcome) => outcome.status === 'rejected');
  assert.equal(rejected?.status, 'rejected');
  if (rejected?.status === 'rejected') assert.equal((rejected.reason as { code?: string }).code, 'REVISION_CONFLICT');
  assert.equal((await box.source.listCredentialFiles()).length, 1);
});

test('production user router derives profile identity from authenticated context', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'cloudpit-dsh-user-route-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const app = express();
  app.use(express.json());
  app.use('/api/settings/dsh', (req, res, next) => {
    const userId = req.get('authorization') === 'Bearer user-a' ? 17
      : req.get('authorization') === 'Bearer user-b' ? 29 : null;
    if (userId === null) return res.sendStatus(401);
    (req as express.Request & { user?: { id: number } }).user = { id: userId };
    next();
  }, createDshUserSettingsRouter({ homeDir: root }));
  app.use((error: { statusCode?: number; code?: string }, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    res.status(error.statusCode ?? 500).json({ code: error.code ?? 'INTERNAL_ERROR' });
  });
  const server = app.listen(0, '127.0.0.1');
  t.after(() => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const url = `http://127.0.0.1:${address.port}/api/settings/dsh/profile`;
  const readAs = async (token: string) => fetch(url, { headers: { authorization: `Bearer ${token}` } });
  const a = await readAs('user-a');
  const b = await readAs('user-b');
  const aReading = await a.json() as { revision: string; path: string; profile: { endpoint: { kind: string; baseURL: string; model: string } } };
  const bReading = await b.json() as typeof aReading;
  assert.notEqual(aReading.path, bReading.path);
  const saved = await fetch(url, {
    method: 'PUT',
    headers: { authorization: 'Bearer user-a', 'content-type': 'application/json' },
    body: JSON.stringify({ expectedRevision: aReading.revision, profile: aReading.profile, apiKey: 'sk-user-a-only' }),
  });
  assert.equal(saved.status, 200);
  const aAfter = await readAs('user-a');
  const bAfter = await readAs('user-b');
  assert.equal(((await aAfter.json()) as { credential: { set: boolean } }).credential.set, true);
  assert.equal(((await bAfter.json()) as { credential: { set: boolean } }).credential.set, false);
  assert.equal((await fetch(url)).status, 401);
});

test('profile router requires its enclosing auth gate, uses ETag CAS, and never returns the key', async (t) => {
  const box = await createSandbox();
  t.after(box.close);
  const app = express();
  app.use(express.json());
  app.use('/api/settings/dsh', (req, res, next) => {
    if (req.get('authorization') !== 'Bearer test-operator') return res.sendStatus(401);
    next();
  }, createDshSettingsRouter(createDshSettingsOperations(box.source)));
  app.use((error: { statusCode?: number; code?: string }, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    res.status(error.statusCode ?? 500).json({ code: error.code ?? 'INTERNAL_ERROR' });
  });
  const server = app.listen(0, '127.0.0.1');
  t.after(() => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const url = `http://127.0.0.1:${address.port}/api/settings/dsh/profile`;
  const anonymous = await fetch(url);
  assert.equal(anonymous.status, 401);
  const headers = { authorization: 'Bearer test-operator' };
  const initial = await fetch(url, { headers });
  assert.equal(initial.status, 200);
  const etag = initial.headers.get('etag');
  assert.ok(etag);
  const saved = await fetch(url, {
    method: 'PUT',
    headers: { ...headers, 'content-type': 'application/json', 'if-match': etag },
    body: JSON.stringify({
      profile: { endpoint: { kind: 'official', baseURL: 'https://api.deepseek.com/anthropic', model: 'deepseek-v4-flash' } },
      apiKey: 'sk-route-secret-sentinel',
    }),
  });
  assert.equal(saved.status, 200);
  const payload = await saved.text();
  assert.equal(payload.includes('sk-route-secret-sentinel'), false);
  assert.ok(saved.headers.get('etag'));
  const stale = await fetch(url, {
    method: 'PUT',
    headers: { ...headers, 'content-type': 'application/json', 'if-match': etag },
    body: JSON.stringify({ profile: { endpoint: { kind: 'official', baseURL: 'https://api.deepseek.com/anthropic', model: 'deepseek-v4-flash' } } }),
  });
  assert.equal(stale.status, 409);
  const unknownField = await fetch(url, {
    method: 'PUT',
    headers: { ...headers, 'content-type': 'application/json' },
    body: JSON.stringify({ expectedRevision: saved.headers.get('etag')?.replaceAll('"', ''), profile: {}, surprise: true }),
  });
  assert.equal(unknownField.status, 400);
});

test('saving a LiteLLM profile probes /models first, reads the applied patch rows back, and refuses a bad endpoint', async (t) => {
  const box = await createSandbox({ verifyEndpoint: verifyDshLiteLlmEndpoint });
  t.after(box.close);
  const initial = box.source.read();
  const gateway = await startModelsGateway(['v4.1flash', 'deepseek-v4-flash'], 'Bearer sk-gateway-sentinel');
  t.after(gateway.close);

  const saved = await box.source.write({
    expectedRevision: initial.revision,
    profile: { endpoint: { kind: 'litellm', baseURL: gateway.baseURL, model: 'v4.1flash' } },
    apiKey: 'sk-gateway-sentinel',
  });

  // AC1: the save reached the gateway's model list before the document existed.
  assert.equal(gateway.requests.length, 1);
  assert.equal(gateway.requests[0].url, '/v1/models');
  assert.equal(gateway.requests[0].authorization, 'Bearer sk-gateway-sentinel');
  assert.equal(saved.profile.endpoint.baseURL, gateway.baseURL);
  assert.equal(saved.profile.endpoint.model, 'v4.1flash');

  // AC4: the key is header-only and never appears in the reading or its JSON.
  assert.equal(JSON.stringify(saved).includes('sk-gateway-sentinel'), false);
  assert.equal(saved.credential.set, true);
  assert.equal((await stat(saved.credential.filePath!)).mode & 0o777, 0o600);

  // AC2: profile.json re-read from disk and the launch patch rows agree.
  const persisted = JSON.parse(await readFile(saved.path, 'utf8')) as { endpoint: Record<string, unknown> };
  assert.deepEqual(persisted.endpoint, { kind: 'litellm', baseURL: gateway.baseURL, model: 'v4.1flash' });
  assert.deepEqual(saved.appliedPatch, {
    llmDeepseek: {
      baseURL: gateway.baseURL,
      apiKeyEnv: 'DEEPSEEK_API_KEY',
      models: [{ id: 'v4.1flash', name: 'v4.1flash' }],
    },
    acp: { provider: 'deepseek-official', model: 'v4.1flash' },
  });
  const facts = await prepareDshAcpLaunch({
    dshHome: path.join(box.root, 'dsh-home'),
    profile: box.source.readForHost(),
  });
  assert.ok(facts.hostCredentialDirectory);
  t.after(async () => rm(facts.hostCredentialDirectory!, { recursive: true, force: true }));
  const overlay = parseYaml(facts.patchText.slice(DSH_COMPRESSION_PATCH_TEXT.length)) as Array<{
    id: string;
    config: Record<string, unknown>;
  }>;
  const llm = overlay.find((row) => row.id === 'llm-deepseek');
  const acp = overlay.find((row) => row.id === 'acp');
  assert.ok(llm && acp);
  assert.equal(llm.config.baseURL, saved.appliedPatch.llmDeepseek.baseURL);
  assert.equal(llm.config.apiKeyEnv, saved.appliedPatch.llmDeepseek.apiKeyEnv);
  assert.deepEqual(llm.config.models, saved.appliedPatch.llmDeepseek.models);
  assert.deepEqual(acp.config, {
    provider: saved.appliedPatch.acp.provider,
    model: saved.appliedPatch.acp.model,
  });

  // AC1 negative arm: a reachable gateway that does not advertise the model is
  // refused with the offered list, and the stored profile is untouched.
  const other = await startModelsGateway(['some-other-model'], null);
  t.after(other.close);
  await assert.rejects(
    box.source.write({
      expectedRevision: saved.revision,
      profile: { endpoint: { kind: 'litellm', baseURL: other.baseURL, model: 'v4.1flash' } },
    }),
    (failure: unknown) => (failure as { code?: string }).code === 'DSH_MODEL_NOT_OFFERED',
  );
  // The probe reused the stored credential (no apiKey in this write) and sent it
  // as a header, not as a URL/query parameter.
  assert.equal(other.requests[0]?.authorization, 'Bearer sk-gateway-sentinel');
  assert.equal((box.source.read()).revision, saved.revision);

  // AC5 negative control: an unreachable baseURL cannot be saved. Closing the
  // listener makes the loopback port refuse; the save is red, visibly, and
  // nothing was persisted.
  const unreachableBaseURL = gateway.baseURL;
  await gateway.close();
  const refused = await box.source.write({
    expectedRevision: saved.revision,
    profile: { endpoint: { kind: 'litellm', baseURL: unreachableBaseURL, model: 'v4.1flash' } },
    apiKey: 'sk-gateway-sentinel',
  }).then(() => null, (failure: unknown) => failure as { code?: string; message?: string; details?: unknown });
  assert.equal(refused?.code, 'DSH_ENDPOINT_UNREACHABLE');
  assert.match(refused?.message ?? '', /could not be reached|did not answer/i);
  assert.equal(JSON.stringify(refused).includes('sk-gateway-sentinel'), false);
  const afterFailure = box.source.read();
  assert.equal(afterFailure.revision, saved.revision);
  assert.equal(afterFailure.profile.endpoint.baseURL, gateway.baseURL);
});

test('the production user router wires the endpoint probe before it persists a LiteLLM profile', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'cloudpit-dsh-route-verify-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const gateway = await startModelsGateway(['team-model'], 'Bearer sk-route-gateway');
  t.after(gateway.close);

  const app = express();
  app.use(express.json());
  app.use('/api/settings/dsh', (req, res, next) => {
    if (req.get('authorization') !== 'Bearer user-a') return res.sendStatus(401);
    (req as express.Request & { user?: { id: number } }).user = { id: 17 };
    next();
  }, createDshUserSettingsRouter({ homeDir: root }));
  app.use((error: { statusCode?: number; code?: string }, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    res.status(error.statusCode ?? 500).json({ code: error.code ?? 'INTERNAL_ERROR' });
  });
  const server = app.listen(0, '127.0.0.1');
  t.after(() => new Promise<void>((resolve, reject) => {
    server.closeAllConnections();
    server.close((error) => (error ? reject(error) : resolve()));
  }));
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const url = `http://127.0.0.1:${address.port}/api/settings/dsh/profile`;
  const headers = { authorization: 'Bearer user-a' };

  const initial = await fetch(url, { headers });
  assert.equal(initial.status, 200);
  const initialReading = await initial.json() as { revision: string; profile: unknown };
  const saved = await fetch(url, {
    method: 'PUT',
    headers: { ...headers, 'content-type': 'application/json', 'if-match': `"${initialReading.revision}"` },
    body: JSON.stringify({
      profile: { endpoint: { kind: 'litellm', baseURL: gateway.baseURL, model: 'team-model' } },
      apiKey: 'sk-route-gateway',
    }),
  });
  assert.equal(saved.status, 200);
  const savedReading = await saved.json() as {
    profile: { endpoint: { baseURL: string; model: string } };
    appliedPatch: { acp: { model: string } };
  };
  assert.equal(savedReading.profile.endpoint.baseURL, gateway.baseURL);
  assert.equal(savedReading.appliedPatch.acp.model, 'team-model');
  assert.equal(gateway.requests.length, 1);

  // The negative control at the production boundary: a closed port answers 502
  // with a readable reason, and the stored profile still names the good gateway.
  await gateway.close();
  const refused = await fetch(url, {
    method: 'PUT',
    headers: { ...headers, 'content-type': 'application/json', 'if-match': `"${saved.headers.get('etag')?.replaceAll('"', '')}"` },
    body: JSON.stringify({
      profile: { endpoint: { kind: 'litellm', baseURL: 'http://127.0.0.1:1/v1', model: 'team-model' } },
    }),
  });
  assert.equal(refused.status, 502);
  assert.equal(((await refused.json()) as { code?: string }).code, 'DSH_ENDPOINT_UNREACHABLE');
  const readback = await (await fetch(url, { headers })).json() as { profile: { endpoint: { baseURL: string } } };
  assert.equal(readback.profile.endpoint.baseURL, gateway.baseURL);
});

test('before live configOptions the model catalog offers the profile model, then live wins', async (t) => {
  const box = await createSandbox();
  t.after(box.close);
  const initial = box.source.read();
  await box.source.write({
    expectedRevision: initial.revision,
    profile: { endpoint: { kind: 'litellm', baseURL: 'https://gateway.example/v1', model: 'team-v4.1flash' } },
  });

  // This is the production wiring shape: provider.ts hands DshProviderModels a
  // reader over the persisted profile, and the models route passes the
  // authenticated owner id (provider.routes.ts), so the composer's catalog shows
  // the configured model before any session/configOptions exists.
  const models = new DshProviderModels((ownerUserId) => (
    ownerUserId === 17 ? box.source.read().profile.endpoint.model : null
  ));
  const prelive = await models.getSupportedModels(17);
  assert.equal(prelive.DEFAULT, 'team-v4.1flash');
  assert.deepEqual(prelive.OPTIONS.map((option) => option.value), ['team-v4.1flash']);
  assert.equal(prelive.OPTIONS.some((option) => option.value === 'deepseek-v4-flash'), false);
  assert.deepEqual(await models.getCurrentActiveModel(undefined, 17), { model: 'team-v4.1flash' });

  models.recordConfigOptions([{
    id: 'model',
    name: 'Model',
    category: 'model',
    type: 'select',
    currentValue: JSON.stringify(['deepseek-official', 'live-v4.1flash']),
    options: [{ value: JSON.stringify(['deepseek-official', 'live-v4.1flash']), name: 'live-v4.1flash' }],
  }], 17);
  const live = await models.getSupportedModels(17);
  assert.equal(live.DEFAULT, 'live-v4.1flash');
  assert.deepEqual(live.OPTIONS.map((option) => option.value), ['live-v4.1flash']);
});
