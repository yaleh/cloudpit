/**
 * `/api/settings/inference/task-history` criterion (THSR-009).
 *
 * The feature block is the one task-history file Settings edits, so the cases here prove the
 * four things the panel relies on: the runtime's own parser validates a save, a stale save is a
 * 409 that writes nothing, the precedence the generation run uses is reported rather than
 * guessed, and a project's `.quay` override is read and NAMED but never rewritten.
 *
 * Everything is driven through the production service and the production route factory over
 * temp directories; only the project-id → path table is injected.
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import express, { type NextFunction, type Request, type Response } from 'express';

import { AppError } from '@/shared/utils.js';

import {
  createTaskHistoryFeatureSettingsService,
  MISSING_TASK_HISTORY_REVISION,
} from '../task-history-feature-settings.service.js';
import { createTaskHistoryFeatureSettingsRouter } from '../task-history-feature-settings.routes.js';

const PROJECT_ID = 'project-task-history';
const SETTINGS = {
  schema: 'task-history-report-settings/v2',
  profile: 'task-history',
  batchSize: 4,
  maxSectionChars: 4000,
};

function workspace(t: { after: (fn: () => void) => void }): {
  homeDir: string;
  projectPath: string;
  serverPath: string;
  localPath: string;
} {
  const root = mkdtempSync(path.join(os.tmpdir(), 'thsr-feature-settings-'));
  const homeDir = path.join(root, 'home');
  const projectPath = path.join(root, 'project');
  fsMkdir(projectPath);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return {
    homeDir,
    projectPath,
    serverPath: path.join(homeDir, '.config', 'cloudpit', 'task-history-report.settings.json'),
    localPath: path.join(projectPath, '.quay', 'task-history-report.settings.json'),
  };
}

function fsMkdir(directory: string): void {
  mkdirSync(directory, { recursive: true });
}

function writeJson(filePath: string, value: unknown): void {
  fsMkdir(path.dirname(filePath));
  writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`);
}

function serviceFor(input: {
  homeDir: string;
  projectPath?: string;
  env?: NodeJS.ProcessEnv;
}) {
  return createTaskHistoryFeatureSettingsService({
    homeDir: input.homeDir,
    env: input.env ?? {},
    resolveProjectPath: (projectId) => (projectId === PROJECT_ID ? input.projectPath ?? null : null),
  });
}

test('an absent server file reads the shipped defaults and the first save creates it 0600', async (t) => {
  const place = workspace(t);
  const service = serviceFor({ homeDir: place.homeDir, projectPath: place.projectPath });

  const before = service.read({ projectId: PROJECT_ID });
  assert.equal(before.source, 'defaults');
  assert.equal(before.revision, MISSING_TASK_HISTORY_REVISION);
  assert.deepEqual(before.settings, {
    profileId: 'task-history', batchSize: 4, maxSectionChars: 4000, overrides: {},
  });
  assert.equal(before.project?.effectiveSource, 'defaults');

  const saved = await service.write({
    body: {
      expectedRevision: MISSING_TASK_HISTORY_REVISION,
      profile: 'default',
      batchSize: 7,
      maxSectionChars: 2000,
      budget: { callsPerMinute: 10, maxOutputTokensPerRun: 5000 },
    },
  });
  assert.equal(saved.source, 'server');
  assert.notEqual(saved.revision, MISSING_TASK_HISTORY_REVISION);
  assert.deepEqual(saved.settings, {
    profileId: 'default',
    batchSize: 7,
    maxSectionChars: 2000,
    overrides: { budget: { callsPerMinute: 10, maxOutputTokensPerRun: 5000 } },
  });
  const written = JSON.parse(readFileSync(place.serverPath, 'utf8')) as Record<string, unknown>;
  assert.equal(written.schema, 'task-history-report-settings/v2');
  assert.equal(written.profile, 'default');
  assert.equal(written.batchSize, 7);
  assert.equal(statSync(place.serverPath).mode & 0o777, 0o600, 'the settings file is private');
  console.log(`(save) revision=${saved.revision.slice(0, 12)} batchSize=${written.batchSize}`);
});

test('a stale save is a 409 that leaves the file byte-identical', async (t) => {
  const place = workspace(t);
  writeJson(place.serverPath, SETTINGS);
  const service = serviceFor({ homeDir: place.homeDir, projectPath: place.projectPath });

  const reading = service.read();
  const first = await service.write({
    body: { expectedRevision: reading.revision, batchSize: 6 },
  });
  assert.equal(first.settings.batchSize, 6);
  const bytesAfterFirst = readFileSync(place.serverPath, 'utf8');

  await assert.rejects(
    service.write({ body: { expectedRevision: reading.revision, batchSize: 9 } }),
    (failure: unknown) => {
      assert.ok(failure instanceof AppError);
      assert.equal(failure.code, 'REVISION_CONFLICT');
      assert.equal(failure.statusCode, 409);
      return true;
    },
  );
  assert.equal(readFileSync(place.serverPath, 'utf8'), bytesAfterFirst, 'a conflict writes nothing');
  console.log(`(conflict) stale=${reading.revision.slice(0, 12)} current=${first.revision.slice(0, 12)}`);
});

test('the runtime parser is the validator: invalid knobs are refused before any write', async (t) => {
  const place = workspace(t);
  const service = serviceFor({ homeDir: place.homeDir, projectPath: place.projectPath });

  const cases: Array<{ body: Record<string, unknown>; field: string }> = [
    { body: { batchSize: 0 }, field: 'batchSize' },
    { body: { maxSectionChars: -1 }, field: 'maxSectionChars' },
    { body: { budget: { callsPerMinute: 1.5 } }, field: 'budget.callsPerMinute' },
    { body: { temperature: 3 }, field: 'temperature' },
  ];
  for (const probe of cases) {
    await assert.rejects(
      service.write({ body: { expectedRevision: MISSING_TASK_HISTORY_REVISION, ...probe.body } }),
      (failure: unknown) => {
        assert.ok(failure instanceof AppError, `${probe.field} must be an AppError`);
        assert.equal(failure.statusCode, 400);
        assert.match(failure.message, new RegExp(probe.field.replace('.', '\\.')));
        return true;
      },
    );
  }
  assert.equal(existsSync(place.serverPath), false, 'nothing was written');

  await assert.rejects(
    service.write({ body: { expectedRevision: MISSING_TASK_HISTORY_REVISION, unknownKnob: 1 } }),
    (failure: unknown) => failure instanceof AppError && failure.code === 'profile-invalid',
  );
  console.log(`(validation) refused=${cases.map((probe) => probe.field).join(',')} file=absent`);
});

test('precedence is the run’s: env > project override > server file > defaults', async (t) => {
  const place = workspace(t);
  const envPath = path.join(path.dirname(place.homeDir), 'named.settings.json');
  writeJson(place.serverPath, { ...SETTINGS, batchSize: 5 });
  writeJson(place.localPath, { ...SETTINGS, batchSize: 6 });
  writeJson(envPath, { ...SETTINGS, batchSize: 7 });

  const plain = serviceFor({ homeDir: place.homeDir, projectPath: place.projectPath });
  assert.equal(plain.read({ projectId: PROJECT_ID }).project?.effectiveSource, 'project');
  assert.equal(plain.read({ projectId: PROJECT_ID }).project?.effective?.batchSize, 6);
  assert.equal(plain.read({ projectId: PROJECT_ID }).project?.overridePresent, true);

  const withEnv = serviceFor({
    homeDir: place.homeDir,
    projectPath: place.projectPath,
    env: { CLOUDPIT_TASK_HISTORY_REPORT_SETTINGS: envPath },
  });
  const envReading = withEnv.read({ projectId: PROJECT_ID });
  assert.equal(envReading.project?.effectiveSource, 'env');
  assert.equal(envReading.project?.effective?.batchSize, 7);
  assert.equal(envReading.envConfigured, true);

  rmSync(place.localPath);
  const serverOnly = plain.read({ projectId: PROJECT_ID });
  assert.equal(serverOnly.project?.effectiveSource, 'server');
  assert.equal(serverOnly.project?.effective?.batchSize, 5);
  assert.equal(serverOnly.project?.overridePresent, false);

  rmSync(place.serverPath);
  assert.equal(plain.read({ projectId: PROJECT_ID }).project?.effectiveSource, 'defaults');
  console.log('(precedence) project=6 env=7 server=5 defaults=4');
});

test('a save never rewrites the project-local override it reports', async (t) => {
  const place = workspace(t);
  writeJson(place.localPath, { ...SETTINGS, batchSize: 9 });
  const service = serviceFor({ homeDir: place.homeDir, projectPath: place.projectPath });
  const localBefore = readFileSync(place.localPath, 'utf8');

  const reading = service.read({ projectId: PROJECT_ID });
  assert.equal(reading.project?.overridePresent, true);
  const saved = await service.write({
    body: { expectedRevision: reading.revision, profile: 'default', batchSize: 2 },
    projectId: PROJECT_ID,
  });
  assert.equal(saved.project?.effectiveSource, 'project', 'the override still wins after the save');
  assert.equal(saved.project?.effective?.batchSize, 9);
  assert.equal(readFileSync(place.localPath, 'utf8'), localBefore, 'the project file is untouched');
  console.log(`(override) local=batchSize:9 server=batchSize:${String(saved.settings.batchSize)} untouched=true`);
});

test('the route answers with the revision as its ETag and maps a conflict to 409', async (t) => {
  const place = workspace(t);
  writeJson(place.serverPath, SETTINGS);
  const service = serviceFor({ homeDir: place.homeDir, projectPath: place.projectPath });
  const app = express();
  app.use(express.json());
  app.use('/api/settings/inference/task-history', createTaskHistoryFeatureSettingsRouter(service));
  app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const appError = error instanceof AppError ? error : new AppError('failed', { code: 'INTERNAL', statusCode: 500 });
    res.status(appError.statusCode).json({ success: false, error: { code: appError.code, message: appError.message } });
  });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    const get = await fetch(`${base}/api/settings/inference/task-history?projectId=${PROJECT_ID}`);
    assert.equal(get.status, 200);
    assert.equal(get.headers.get('etag'), `"${(await get.clone().json() as { revision: string }).revision}"`);
    const reading = (await get.json()) as { revision: string; settings: { batchSize: number } };
    assert.equal(reading.settings.batchSize, 4);

    const put = await fetch(`${base}/api/settings/inference/task-history`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', 'if-match': `"${reading.revision}"` },
      body: JSON.stringify({ batchSize: 3 }),
    });
    assert.equal(put.status, 200);
    const saved = (await put.json()) as { revision: string; settings: { batchSize: number } };
    assert.equal(saved.settings.batchSize, 3);
    assert.equal(put.headers.get('etag'), `"${saved.revision}"`);

    const stale = await fetch(`${base}/api/settings/inference/task-history`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ expectedRevision: reading.revision, batchSize: 1 }),
    });
    assert.equal(stale.status, 409);
    const conflict = (await stale.json()) as { error: { code: string } };
    assert.equal(conflict.error.code, 'REVISION_CONFLICT');
    console.log(`(route) get=200 put=200 stale=409 etag=true`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
