/**
 * THSR-010 DoD probe — a real v2 settings flow over a temporary HOME.
 *
 * Everything below runs against a fresh `mkdtemp` home with an explicit
 * `INFERENCE_SETTINGS_PATH`; the only upstream is a local fake Anthropic endpoint,
 * so no real model is called and no private file is touched. The probe prints a
 * JSON summary of the readings it proved (never the token, never the home path).
 *
 * Run:
 *   npx tsx --tsconfig server/tsconfig.json docs/evidence/THSR-010/probe.ts
 */
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';

import express from 'express';

import {
  createInferenceSettingsRouter,
  createInferenceSettingsService,
  GatewayInferenceClient,
  InferenceSettingsReader,
} from '@/modules/llm-gateway/index.js';
import { TaskHistoryGenerationService } from '@/modules/quay/task-history-generation.service.js';
import { createReplySuggestionsSettingsSource } from '@/modules/reply-suggestions/reply-suggestions-settings.js';
import { AppError } from '@/shared/utils.js';

const REPO_ROOT = path.resolve(import.meta.dirname, '../../..');
const TOKEN = `probe-${randomUUID()}`;

function hashTree(root: string): string {
  const hash = createHash('sha256');
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir).sort()) {
      const full = path.join(dir, name);
      if (statSync(full).isDirectory()) {
        hash.update(`d:${path.relative(root, full)}\n`);
        walk(full);
      } else {
        hash.update(`f:${path.relative(root, full)}:${readFileSync(full, 'utf8')}\n`);
      }
    }
  };
  walk(root);
  return hash.digest('hex');
}

/** A fake Anthropic Messages endpoint: `OK` for the probe, valid report JSON otherwise. */
function startFakeUpstream(): Promise<{ url: string; calls: number; close: () => Promise<void> }> {
  const state = { calls: 0 };
  const server = http.createServer((req, res) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (chunk: string) => { body += chunk; });
    req.on('end', () => {
      state.calls += 1;
      let prompt: Record<string, unknown> | null = null;
      try {
        const parsed = JSON.parse(body) as { messages?: Array<{ content?: string }> };
        prompt = JSON.parse(parsed.messages?.[0]?.content ?? '') as Record<string, unknown>;
      } catch { prompt = null; }
      let text = 'OK';
      if (prompt !== null && prompt.pass === 'task-extraction') {
        const tasks = (prompt.tasks ?? []) as Array<{ taskId: string }>;
        text = JSON.stringify({
          schema: 'task-history-semantic-extraction/v1',
          batchId: prompt.batchId,
          tasks: tasks.map((task) => ({
            taskId: task.taskId,
            themeKeys: ['theme-a'],
            claimedStatus: null,
            development: { expectation: 'e', interpretation: 'i', currentBoundary: 'b', evidenceRefs: [] },
            claims: [],
            openItems: [],
          })),
        });
      } else if (prompt !== null && prompt.pass === 'theme-synthesis') {
        const taskIds = (prompt.extractions ?? [])
          .flatMap((extraction: { tasks: Array<{ taskId: string }> }) => extraction.tasks.map((task) => task.taskId))
          .sort();
        text = JSON.stringify({
          schema: 'task-history-theme-synthesis/v1',
          themes: [{
            key: 'theme-a', title: 'Theme A', summary: 'summary', taskIds,
            relationship: 'capability', domainCompletion: 'complete', domainCompletionReason: 'all tasks are done',
            mechanicalBasis: { kind: 'none', value: null }, evidenceRefs: [],
          }],
          timeline: taskIds.map((taskId) => ({
            taskId, themeKey: 'theme-a', expectation: 'e', interpretation: 'i', currentBoundary: 'b', evidenceRefs: [],
          })),
        });
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        content: [{ type: 'text', text }],
        usage: { input_tokens: 5, output_tokens: 2 },
        stop_reason: 'end_turn',
      }));
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address() as AddressInfo;
      resolve({
        url: `http://127.0.0.1:${address.port}`,
        get calls() { return state.calls; },
        close: () => new Promise<void>((done) => server.close(() => done())),
      });
    });
  });
}

async function main(): Promise<void> {
  const upstream = await startFakeUpstream();
  const home = mkdtempSync(path.join(os.tmpdir(), 'thsr-010-probe-'));
  const settingsPath = path.join(home, '.config', 'cloudpit', 'inference.settings.json');
  const tokenPath = path.join(home, '.config', 'cloudpit', 'inference.token');
  const env = { INFERENCE_SETTINGS_PATH: settingsPath };
  const service = createInferenceSettingsService({ env, homeDir: home });
  const app = express();
  app.use(express.json());
  app.use('/api/settings/inference', createInferenceSettingsRouter(service));
  // The production AppError translation (server/index.ts): a 409/400 is JSON, never HTML.
  app.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    if (error instanceof AppError) {
      return res.status(error.statusCode).json({
        success: false,
        error: { code: error.code, message: error.message, details: error.details },
      });
    }
    return res.status(500).json({ success: false, error: { code: 'INTERNAL_ERROR', message: 'Internal server error' } });
  });
  const httpServer = app.listen(0, '127.0.0.1');
  await once(httpServer, 'listening');
  const base = `http://127.0.0.1:${(httpServer.address() as AddressInfo).port}/api/settings/inference`;
  const call = async (method: string, route: string, body?: unknown): Promise<{ status: number; text: string; json: any }> => {
    const response = await fetch(`${base}${route}`, {
      method,
      headers: body === undefined ? {} : { 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    return { status: response.status, text, json: JSON.parse(text) as unknown };
  };
  const readings: Record<string, unknown> = {};

  try {
    const empty = await call('GET', '/');
    assert.equal(empty.status, 200);
    readings.emptyGet = {
      revision: empty.json.revision,
      tokenSet: empty.json.tokenSet,
      profileIds: Object.keys(empty.json.profiles).sort(),
      providerProtocol: empty.json.provider.protocol,
    };
    assert.equal(empty.json.revision, 'missing');
    assert.equal(empty.json.tokenSet, false);

    const saveBody = {
      expectedRevision: 'missing',
      token: TOKEN,
      provider: { protocol: 'anthropic', baseUrl: upstream.url },
      profiles: {
        default: {
          model: 'probe-default', timeoutMs: 5000, maxOutputTokens: 2000, temperature: 0.3,
          budget: { callsPerMinute: 30, callsPerDay: 3000 },
        },
        'task-history': {
          model: 'probe-report', timeoutMs: 300000, maxOutputTokens: 8000, temperature: 0.2,
          batchSize: 4, maxSectionChars: 4000,
          budget: { callsPerMinute: 20, callsPerDay: 1000, maxOutputTokensPerRun: 250000 },
        },
      },
    };
    const put = await call('PUT', '/', saveBody);
    assert.equal(put.status, 200, put.text);
    readings.put = { status: put.status, revision: put.json.revision, tokenSet: put.json.tokenSet };
    assert.equal(put.json.tokenSet, true);
    assert.equal(put.text.includes(TOKEN), false, 'the save response never echoes the token');

    const read = await call('GET', '/');
    readings.get = {
      tokenSet: read.json.tokenSet,
      profileIds: Object.keys(read.json.profiles).sort(),
      reportBatchSize: read.json.profiles['task-history'].batchSize,
      hasTokenInBody: read.text.includes(TOKEN),
      hasTokenPathInBody: read.text.includes('inference.token'),
      hasKeyFileField: read.text.includes('apiKeyFile') || read.text.includes('apiKeyVar'),
      hasLegacySource: read.text.includes('legacy') || read.text.includes('"source"'),
    };
    assert.equal(read.json.tokenSet, true);
    assert.equal(read.text.includes(TOKEN), false);
    assert.equal(read.text.includes('inference.token'), false);

    const beforeTestCalls = upstream.calls;
    const probe = await call('POST', '/test', { profileId: 'default' });
    assert.equal(probe.status, 200, probe.text);
    assert.equal(probe.json.ok, true);
    readings.test = {
      ok: probe.json.ok,
      profileId: probe.json.profileId,
      protocol: probe.json.protocol,
      model: probe.json.model,
      stopReason: probe.json.stopReason,
      usage: probe.json.usage,
      upstreamCalls: upstream.calls - beforeTestCalls,
      hasTokenInBody: probe.text.includes(TOKEN),
    };
    assert.equal(probe.json.model, 'probe-default');
    assert.equal(upstream.calls - beforeTestCalls, 1, 'exactly one completion');

    const stale = await call('PUT', '/', { ...saveBody, expectedRevision: 'missing', token: 'stale-token' });
    assert.equal(stale.status, 409, stale.text);
    readings.staleSave = { status: stale.status, code: stale.json.error.code };
    assert.equal(readFileSync(tokenPath, 'utf8'), TOKEN, 'a stale save does not touch the token');

    const invalid = await call('PUT', '/', {
      ...saveBody,
      expectedRevision: put.json.revision,
      profiles: { ...saveBody.profiles, third: saveBody.profiles.default },
    });
    assert.equal(invalid.status, 400, invalid.text);
    readings.invalidProfile = { status: invalid.status, code: invalid.json.error.code };

    // reply-suggestions: the shared provider + `profiles.default`; a leftover flat gateway
    // field in its own file is ignored (it points at an unreachable host on purpose).
    const replyPath = path.join(home, 'reply-suggestions.settings.json');
    writeFileSync(replyPath, JSON.stringify({
      enabled: true, protocol: 'openai', baseUrl: 'http://legacy.invalid', model: 'legacy-model',
      apiKeyFile: path.join(home, 'legacy.key'), maxOutputTokens: 321, temperature: 0.4,
    }));
    const reply = createReplySuggestionsSettingsSource({ settingsPath: replyPath, homeDir: home, env }).read();
    readings.replySuggestions = {
      enabled: reply.enabled,
      protocol: reply.upstream.protocol,
      model: reply.upstream.model,
      baseUrlIsShared: reply.upstream.baseUrl === upstream.url,
      timeoutMs: reply.upstream.timeoutMs,
      maxOutputTokens: reply.generation.maxOutputTokens,
    };
    assert.equal(reply.enabled, true);
    assert.equal(reply.upstream.model, 'probe-default');
    assert.equal(reply.upstream.baseUrl, upstream.url);
    assert.equal(reply.upstream.protocol, 'anthropic');

    // task-history: a real in-process run through the shared `task-history` profile.
    const project = path.join(home, 'project');
    mkdirSync(path.join(project, '.quay'), { recursive: true });
    cpSync(path.join(REPO_ROOT, 'scripts/__fixtures__/task-history/frozen-10/tasks'), path.join(project, 'tasks'), { recursive: true });
    cpSync(path.join(REPO_ROOT, 'scripts/__fixtures__/task-history/frozen-10/events.jsonl'), path.join(project, '.quay', 'task-status-events.jsonl'));
    const tasksBefore = hashTree(path.join(project, 'tasks'));
    const runsRoot = path.join(home, 'runs');
    const reader = new InferenceSettingsReader({ env, homeDir: home });
    const generation = new TaskHistoryGenerationService({ client: new GatewayInferenceClient({ reader }) });
    const run = await generation.run({
      projectId: 'probe-project',
      projectPath: project,
      runId: 'probe-run',
      startedAt: '2026-12-14T12:00:00.000Z',
      since: '2026-12-12T04:00:00.000Z',
      until: '2026-12-12T14:00:00.000Z',
      runsRoot,
    });
    assert.equal(run.ok, true, run.message ?? '');
    const manifest = JSON.parse(readFileSync(path.join(runsRoot, 'probe-run', 'run.json'), 'utf8')) as Record<string, unknown>;
    readings.taskHistory = {
      ok: run.ok,
      status: manifest.status,
      profile: (manifest.provider as Record<string, unknown>).profile,
      model: (manifest.provider as Record<string, unknown>).model,
      protocol: (manifest.provider as Record<string, unknown>).protocol,
      taskStoreByteIdentical: hashTree(path.join(project, 'tasks')) === tasksBefore,
    };
    assert.equal((manifest.provider as Record<string, unknown>).profile, 'task-history');
    assert.equal((manifest.provider as Record<string, unknown>).model, 'probe-report');
    assert.equal(hashTree(path.join(project, 'tasks')), tasksBefore);

    const tokenMode = (statSync(tokenPath).mode & 0o777).toString(8);
    readings.tokenFile = {
      mode: tokenMode,
      documentMode: (statSync(settingsPath).mode & 0o777).toString(8),
      directoryMode: (statSync(path.dirname(settingsPath)).mode & 0o777).toString(8),
      tokenInDocument: readFileSync(settingsPath, 'utf8').includes(TOKEN),
    };
    assert.equal(tokenMode, '600');
    assert.equal(readFileSync(settingsPath, 'utf8').includes(TOKEN), false);

    const summary = JSON.stringify({ readings });
    assert.equal(summary.includes(TOKEN), false, 'the printed summary carries no secret');
    assert.equal(summary.includes(home), false, 'the printed summary carries no home path');
    console.log(JSON.stringify({ readings }, null, 2));
  } finally {
    await new Promise<void>((done) => httpServer.close(() => done()));
    await upstream.close();
    rmSync(home, { recursive: true, force: true });
  }
}

await main();
